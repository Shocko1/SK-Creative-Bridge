"""Numerical and decoded-video evidence. No Adobe processes or user media."""
import unittest
import subprocess
import os
import tempfile
import sys
from pathlib import Path
import json
import numpy as np
import cv2
from scipy.spatial.transform import Rotation
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from motion_tracks import Shot,track,source,tool,HIDE
from stabilize_2d_affine import stabilize
from camera_track_solver import solve,ae_rotation_keys,choose_surface,calibration

SIZE=(640,360)
N=31

def sequence(n=N,wiggle=0,cut=False,distort=False):
    rng=np.random.default_rng(123)
    ref=cv2.GaussianBlur(rng.integers(0,256,SIZE[::-1],np.uint8),(3,3),0)
    for i in range(n):
        if i==n//2 and cut:
            ref=rng.integers(0,256,SIZE[::-1],np.uint8)
        dx=wiggle*np.cos(3.1*i)
        m=np.float32([[1,0,dx],[0,1,0.3*dx]])
        image=cv2.warpAffine(ref,m,SIZE,borderMode=cv2.BORDER_REFLECT)
        if distort:
            image[:120]=cv2.warpAffine(ref[:120],np.float32([[1,0,-dx],[0,1,-dx]]),(640,120),borderMode=cv2.BORDER_REFLECT)
        yield image

def recorded(**kw):
    return track(sequence(**kw),SIZE,np.arange(N)/30,30,1/30)


class Stability(unittest.TestCase):
    def test_blank_and_cut(self):
        with self.assertRaisesRegex(ValueError,"TEXTURE"):
            track([np.zeros(SIZE[::-1],np.uint8)]*3,SIZE,np.arange(3)/30,30,1/30)
        with self.assertRaisesRegex(ValueError,"CUT_OR_TRACK_LOSS"):
            recorded(cut=True)

    def test_steady_and_shake(self):
        steady=stabilize(recorded())
        self.assertEqual(steady['mode'],'steady')
        self.assertAlmostEqual(steady['quality']['zoom'],1,places=4)
        shot=recorded(wiggle=2.7)
        fixed=stabilize(shot)
        self.assertEqual(fixed['mode'],'similarity')
        self.assertGreater(fixed['quality']['pathDeviationP95Px'],1.5)
        self.assertLess(fixed['quality']['correctedBackgroundStepP95Px'],1.0)
        self.assertLess(fixed['quality']['frameCropFraction'],0.045)
        with self.assertRaisesRegex(ValueError,"EXCESSIVE_CROP"):
            stabilize(shot,max_crop=0.0001)
        with self.assertRaisesRegex(ValueError,"NONRIGID|BACKGROUND|EDGE"):
            stabilize(recorded(wiggle=2.8,distort=True))

    def test_actual_vfr_decode_source_and_timestamps(self):
        root=Path(os.environ.get("SK_TEST_BOX",Path(__file__).resolve().parents[3]))
        with tempfile.TemporaryDirectory(prefix='sk-vfr-') as tmp:
            path=Path(tmp)/'اختبار & vfr.mkv'
            cmd=[tool("ffmpeg",root),'-v','error','-nostdin','-f','rawvideo','-pix_fmt','gray','-s','640x360',
                 '-r','30','-i','pipe:0','-vf','setpts=PTS+floor(N/5)','-fps_mode','vfr','-c:v','ffv1','-threads','1',str(path)]
            subprocess.run(cmd,check=True,input=b''.join(x.tobytes() for x in sequence(23,1.7)),creationflags=HIDE,timeout=45)
            shot,digest=source(path,2,18,root)
            self.assertEqual(len(digest),64)
            self.assertEqual(len(shot.frames),18)
            self.assertGreater(np.max(np.diff(shot.times)),0.06)
            self.assertGreater(shot.times[0],0.06)
            self.assertEqual(stabilize(shot)['frameCount'],18)

def projected(kind='depth',n=23,noise=0.0,holdout_shift=False):
    rng=np.random.default_rng(743)
    screen=rng.uniform([50,35],[585,330],(200,2))
    center=np.array([320,180])
    z=rng.uniform(4,13,(len(screen),1))
    if kind=='plane':
        z[:]=7
    if kind=='surfaces':
        z[:60]=6
    pts=np.column_stack([(screen-center)/600,np.ones(len(screen))])*z
    frames=[]
    held=set(range(0,len(pts),5))
    for i,v in enumerate(np.linspace(0,1,n)):
        r=Rotation.from_euler('xyz',[0.044*v,-.13*v,.035*np.sin(v*3)]).as_matrix()
        c=np.array([.68*v,.08*np.sin(3*v),.1*v])
        if kind in ('tripod','zoom'):
            c*=0
        if kind=='zoom':
            r=np.eye(3)
        camera=(pts-c)@r.T
        f=600*(1+v*.2) if kind=='zoom' else 600.
        pixel=camera[:,:2]/camera[:,2:]*f+center
        if noise:
            pixel+=rng.normal(0,noise,pixel.shape)
        if holdout_shift and i==n//2:
            pixel[list(held),0]+=15
        frames.append(dict(enumerate(pixel)))
    return Shot(SIZE,np.arange(n)/30,n/30,30.,frames,held)


class Camera(unittest.TestCase):
    def test_tripod_holds_center_and_independent_drift(self):
        shot=projected('tripod')
        a=solve(shot,600)
        self.assertEqual(a['mode'],'tripod')
        self.assertEqual(a['surfaces'],[])
        self.assertEqual(len({tuple(k['value']) for k in a['layer']['animation']['position']}),1)
        self.assertLess(a['quality']['maxPx'],1.e-4)
        with self.assertRaisesRegex(ValueError,'HOLDOUT_DRIFT'):
            solve(projected('tripod',holdout_shift=True),600)
        inferred=solve(shot)
        self.assertAlmostEqual(inferred['focalPx'],600,delta=1)

    def test_ambiguous_plane_and_zoom_have_no_depth(self):
        for shot in (projected('plane'),projected('zoom')):
            a=solve(shot,600)
            self.assertEqual(a['mode'],'cornerPin')
            self.assertNotIn('layer',a)
            self.assertFalse(a['depthVerified'])

    def test_two_overlapping_windows(self):
        a=solve(projected(n=91),600)
        self.assertTrue(a['depthVerified'])
        self.assertEqual(a['frameCount'],91)
        self.assertLess(a['quality']['p95Px'],0.1)
        self.assertEqual(len(a['layer']['animation']['position']),91)
        json.dumps(a,allow_nan=False)

    def test_plane_hulls_do_not_infer_the_floor(self):
        a=solve(projected('surfaces',noise=.03),600)
        self.assertGreater(len(a['surfaces']),0)
        self.assertTrue(all(row['label'] is None for row in a['surfaces']))
        self.assertLess(a['quality']['p95Px'],1.)

    def test_camera_point_recovery_from_generated_media(self):
        sys.path.insert(0,str(Path(__file__).resolve().parent))
        from camera_fixture import record,HINT
        box=Path(os.environ.get("SK_TEST_BOX",Path(__file__).resolve().parents[3]))
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/"scene.mp4"
            record(path,box)
            shot,_=source(path,root=box)
            estimate=solve(shot,600,ground_hint=HINT)
            self.assertEqual(estimate['mode'],'translated')
            self.assertGreater(len(estimate['pointCloud']),90)
            self.assertGreaterEqual(len(estimate['surfaces']),2)
            self.assertFalse({row['trackId'] for row in estimate['pointCloud']} & shot.holdout)
            selection=estimate['selectedSurface']
            self.assertLess(np.linalg.norm(np.array(selection['pixel'])-np.array(HINT)),.02)
            self.assertIsNone(selection['semanticLabel'])
            loc=selection['settings']['origin']
            for i,pose in enumerate(estimate['layer']['animation']['position']):
                relative=np.array(loc)-np.array(pose['value'])
                p=np.array([320.,180.])+relative[:2]/relative[2]*600
                self.assertLess(np.linalg.norm(p-[HINT[0]-3*i,HINT[1]]),.7)
            with self.assertRaisesRegex(ValueError,'AMBIGUOUS_GROUND_HINT'):
                choose_surface(estimate['surfaces']*2,calibration(SIZE,600),HINT)
            with self.assertRaisesRegex(ValueError,'OUTSIDE_CANDIDATES'):
                choose_surface(estimate['surfaces'],calibration(SIZE,600),[0,0])
            selected=choose_surface(estimate['surfaces'],calibration(SIZE,600),surface_index=selection['index'])
            self.assertEqual(selected['index'],selection['index'])
            self.assertEqual(selected['selection'],'reviewedIndex')
            self.assertEqual(estimate['scale'],'arbitrary')

    def test_ground_requires_measurable_depth(self):
        for kind in ['tripod','plane']:
            with self.assertRaisesRegex(ValueError,'PARALLAX_REQUIRED_FOR_GROUND'):
                solve(projected(kind),600,ground_hint=[300,300])

    def test_shutter_continuity_near_vertical(self):
        times=np.arange(55)/60
        raw=np.stack([np.linspace(72,109,55),1.5*np.sin(3*times),3*np.cos(4*times)],axis=1)
        r=Rotation.from_euler('xyz',raw,degrees=True)
        keys,evidence=ae_rotation_keys(r.as_matrix(),times)
        self.assertGreater(evidence['samples'],200)
        self.assertLess(evidence['maxDegrees'],0.04)
        self.assertFalse(evidence['hostVerified'])
        self.assertLess(np.max(abs(np.diff([k['value'] for k in keys['xRotation']]))),2)
        self.assertTrue(keys['xRotation'][-1]['value']>90)


if __name__=='__main__':
    unittest.main()
