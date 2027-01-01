"""Owner-free, deterministic spot correspondence and refusal checks."""
from pathlib import Path
import json
import sys
import tempfile
import unittest
import cv2 as cv
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(Path(__file__).resolve().parent))
from camera_fixture import images,image_tracks
from camera_track_solver import solve
from camera_overlay import detect,extract


class Markers(unittest.TestCase):
    def test_rendered_markers_and_independent_reprojection(self):
        shot=image_tracks()
        raw=solve(shot,600)
        samples=[0,3,8,14,19,24,29,31]
        with tempfile.TemporaryDirectory() as tmp:
            paths=[[],[]]
            seq=list(images())
            for t in samples:
                plain=cv.cvtColor(seq[t],cv.COLOR_GRAY2BGR)
                overlay=plain.copy()
                for i in range(20):
                    u,v=145+21*i-t*(1+i%3),24+120*(i%3)+i*3
                    cv.drawMarker(overlay,(u,v),(0,0,255),cv.MARKER_TILTED_CROSS,7,1)
                for j,img in enumerate([plain,overlay]):
                    file=Path(tmp)/('frame-%d-%02d.png'%(j,t))
                    paths[j].append(file)
                    file.write_bytes(cv.imencode('.png',img)[1].tobytes())
            proof=extract(raw,np.float64(samples)/30,paths[0]+paths[1],shot=shot)
            self.assertGreaterEqual(proof['pointCount'],18)
            self.assertFalse(proof['exportedNativeCoordinates'])
            self.assertGreater(proof['sourceCheck']['firstFrameCorrelation'],.99)
            self.assertEqual(len(proof['sourceCheck']['motion']),len(samples)-1)
            for row in proof['points']:
                self.assertLess(row['maxPx'],.15)
                self.assertEqual(row['validationFrames'],6)
                self.assertGreater(row['worldAE'][2],-600)
                self.assertGreater(row['referenceXYZ'][2],0)
            json.dumps(proof,allow_nan=False)
            for p,q in zip(*paths):
                q.write_bytes(p.read_bytes())
            proof=extract(raw,np.float64(samples)/30,paths[0]+paths[1],shot=shot)
            self.assertEqual(proof['pointCount'],0)
            self.assertEqual(proof['reason'],'OVERLAY_NOT_RENDERED')
            with self.assertRaisesRegex(ValueError,'OVERLAY_FRAME_RANGE_REQUIRED'):
                extract(raw,np.arange(8)/30,paths[0]+paths[1],shot=shot)
            with self.assertRaisesRegex(ValueError,'VERIFIED_TRANSLATED_CAMERA_REQUIRED'):
                extract(dict(raw,mode='tripod'),np.float64(samples)/30,paths[0]+paths[1],shot=shot)

    def test_clean_renders_must_match_source_and_timing(self):
        from camera_overlay import check_plate
        shot=image_tracks()
        indices=[0,3,8,14,19,24,29,31]
        seq=list(images())
        frames=[seq[i] for i in indices]
        with self.assertRaisesRegex(ValueError,'OVERLAY_SOURCE_MISMATCH'):
            check_plate(shot,indices,[np.flipud(frames[0]),*frames[1:]])
        with self.assertRaisesRegex(ValueError,'OVERLAY_SOURCE_TRACK_MISMATCH'):
            check_plate(shot,indices,[frames[0]]*len(indices))

    def test_reject_unrelated_frames(self):
        a=np.zeros((160,300,3),np.uint8)
        with self.assertRaisesRegex(ValueError,'OVERLAY_SOURCE_MISMATCH'):
            detect(a,a+150)


if __name__=='__main__':
    unittest.main()
