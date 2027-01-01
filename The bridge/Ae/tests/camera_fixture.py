"""Generated calibration scene for repeatable offline and live AE checks. No external clips."""
import argparse, json, subprocess, sys
from pathlib import Path
import cv2 as cv
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from motion_tracks import HIDE,tool,track

WIDTH=640
HEIGHT=360
N=32
HINT=(315,294)


def images(planar=False):
    # A virtual camera translates horizontally. Fixed strips are at depths
    # 12, 6 and 4 world units. The focal length is 600 px.
    rng=np.random.default_rng(4892)
    plates=[]
    for i in range(3):
        raw=rng.integers(0,256,(120,WIDTH+4*N),np.uint8)
        image=cv.GaussianBlur(raw,(3,3),.9)
        image[:10]=image[-10:]=30
        for _ in range(125):
            u,v=rng.integers([4,16],[image.shape[1]-4,104])
            cv.circle(image,(int(u),int(v)),int(rng.integers(2,6)),int(rng.integers(5,245)),-1,cv.LINE_AA)
        plates.append(image)
    for frame in range(N):
        starts=[frame*3]*3 if planar else [frame,frame*2,frame*3]
        yield np.vstack([p[:,x:x+WIDTH] for p,x in zip(plates,starts)])


def image_tracks():
    return track(images(),(WIDTH,HEIGHT),np.arange(N)/30,30,1/30)


def record(out,box,planar=False):
    if out.suffix.lower()!='.mp4' or out.exists():
        raise ValueError('NEW_MP4_REQUIRED')
    command=[tool('ffmpeg',box),'-v','error','-xerror','-nostdin','-n','-f','rawvideo','-s','640x360',
             '-r','30','-pix_fmt','gray','-i','pipe:0','-an','-c:v','libx264','-threads','2',
             '-preset','fast','-crf','9','-pix_fmt','yuv420p','-movflags','+faststart',str(out)]
    subprocess.run(command,input=b''.join(frame.tobytes() for frame in images(planar)),check=True,creationflags=HIDE,timeout=60)
    return dict(frames=N,source=str(out),surface=HINT,referenceMotionPxPerFrame=-3,zoom=600)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination',type=Path)
    parser.add_argument('--box',type=Path,default=Path(__file__).resolve().parents[3])
    parser.add_argument('--planar',action='store_true')
    opts=parser.parse_args()
    print(json.dumps(record(opts.destination,opts.box,opts.planar)))
