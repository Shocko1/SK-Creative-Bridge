"""Infer positions of rendered marker centers from paired native PNGs and a measured local camera.

The layer controls do not expose an Adobe 3D point table. These are separate
triangulated estimates in the SK camera coordinate system, with explicit residuals.
"""
from pathlib import Path
import hashlib
import struct

import cv2 as cv
import numpy as np
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from motion_tracks import require


def read_frame(path, size):
    p=Path(path)
    require(p.is_absolute() and p.suffix.lower()=='.png' and p.is_file() and 24<p.stat().st_size<=67108864,
            'OVERLAY_PNG_REQUIRED')
    raw=p.read_bytes()
    require(raw[:8]==b"\x89PNG\r\n\x1a\n" and struct.unpack(">II",raw[16:24])==tuple(size)
            and size[0]*size[1]<=20000000,'OVERLAY_SIZE_MISMATCH')
    img=cv.imdecode(np.frombuffer(raw,np.uint8),cv.IMREAD_COLOR)
    require(img is not None and img.shape[:2]==(size[1],size[0]),'OVERLAY_DECODE_FAILED')
    return img,hashlib.sha256(raw).hexdigest()


def detect(before, painted):
    require(before.shape==painted.shape,'OVERLAY_SIZE_MISMATCH')
    height,width=before.shape[:2]
    diff=cv.absdiff(before,painted).max(axis=2)
    mask=np.uint8(diff>32)
    area=float(mask.mean())
    require(area<.36,'OVERLAY_SOURCE_MISMATCH')
    if not mask.any():
        return np.empty((0,4)),area
    # Closely spaced crosses can touch. Split the colored overlay into its prominent
    # hues before connected components, maintaining a grayscale fallback.
    hue,saturation,_=cv.split(cv.cvtColor(painted,cv.COLOR_BGR2HSV))
    colored=(saturation>60)&(mask!=0)
    bins=[]
    if colored.sum()>.6*mask.sum():
        hist=np.bincount(hue[colored],minlength=180).astype(float)
        scores=hist+0.5*(np.roll(hist,1)+np.roll(hist,-1))
        while len(bins)<16 and scores.max()>max(12,colored.sum()*.005):
            peak=int(np.argmax(scores))
            bins.append(peak)
            scores[np.arange(peak-5,peak+6)%180]=0
    if len(bins)>1:
        difference=np.full(hue.shape,6,np.int16)
        labels=np.full(hue.shape,-1,np.int16)
        for k,peak in enumerate(bins):
            d=np.abs((hue.astype(np.int16)-peak+90)%180-90)
            update=(d<difference)&(saturation>28)
            labels[update]=k
            difference[update]=d[update]
        masks=(np.uint8((labels==k)&(mask!=0)) for k in range(len(bins)))
    else:
        masks=[mask]
    candidates=[]
    for j,single in enumerate(masks):
        joined=cv.morphologyEx(single,cv.MORPH_CLOSE,np.ones((3,3),np.uint8))
        count,_,stats,_=cv.connectedComponentsWithStats(joined)
        for x,y,w,h,n in stats[1:]:
            if x<2 or y<2 or x+w>=width-2 or y+h>=height-2:
                continue
            if n<8 or min(w,h)<3 or max(w,h)>max(52,.12*min(width,height)) or max(w,h)>1.4*min(w,h):
                continue
            candidates.append((x+w*.5,y+h*.5,bins[j] if len(bins)>1 else -1,float(max(w,h))))
    require(len(candidates)<=1200,'TOO_MANY_MARKERS_USE_SMALLER_POINTS')
    return np.float64(candidates).reshape(-1,4),area


def views(solution,times):
    require(solution.get('mode')=='translated' and solution.get('depthVerified') and
            not solution.get('needsUndistortedPlate') and not solution.get('holdoutUsedForFit'),
            'VERIFIED_TRANSLATED_CAMERA_REQUIRED')
    keys=solution['layer']['animation']
    pts=np.array(solution['presentationTimes'],float)
    indices=np.array([np.argmin(np.abs(pts-t)) for t in times],int)
    require(6<=len(times)<=12 and indices[0]==0 and np.all(np.diff(indices)>0)
            and np.abs(pts[indices]-times).max()<=.00005 and indices[-1]>=.75*(len(pts)-1),
            'OVERLAY_FRAME_RANGE_REQUIRED')
    w,h,f=solution['width'],solution['height'],solution['focalPx']
    k=np.array([[f,0.,w/2],[0.,f,h/2],[0.,0.,1.]])
    center=np.array([w/2,h/2,-f])
    angle=[]
    for key in ['xRotation','yRotation','rotation']:
        angle.append(np.interp(pts[indices],[v['at'] for v in keys[key]],[v['value'] for v in keys[key]]))
    rotations=Rotation.from_euler('xyz',np.array(angle).T,degrees=True).inv().as_matrix()
    cameras=(np.array([v['value'] for v in keys['position']])[indices]-center)/100
    m=[k@np.column_stack((R,-R@C)) for R,C in zip(rotations,cameras)]
    return m,indices,center,cameras


def triangulate(centers, matrices, cameras, origin, tolerance=.92):
    require(all(len(v)>=3 for v in centers),'INSUFFICIENT_OVERLAY_MARKERS')
    # All intermediate times are validation only. A pair must stay visible across
    # multiple intermediate frames. Competing depth hypotheses are discarded.
    left,right=centers[0][:,:2],centers[-1][:,:2]
    def compatible(a,b):
        return ((a[:,2]<0)|(b[:,2]<0)|(np.abs((a[:,2]-b[:,2]+90)%180-90)<=4))&(
                np.maximum(a[:,3],b[:,3])<=1.35*np.minimum(a[:,3],b[:,3])+1)
    # Keep pairwise working memory bounded even when several hundred markers
    # are visible. One left endpoint belongs to a single batch. Right endpoint
    # conflicts must be counted globally so batch boundaries never select a match.
    trees=[cKDTree(p[:,:2]) for p in centers[1:-1]]
    last=np.zeros(len(right),np.int32)
    step=max(1,8192//len(right))
    accepted=[]
    def run(start,end):
        I=np.repeat(np.arange(start,end,dtype=np.int32),len(right))
        J=np.tile(np.arange(len(right),dtype=np.int32),end-start)
        matches=compatible(centers[0][I],centers[-1][J])
        I=I[matches];J=J[matches]
        if not len(I):
            return
        X=cv.triangulatePoints(matrices[0],matrices[-1],left[I].T.copy(),right[J].T.copy()).T
        ok=np.abs(X[:,3])>1e-8
        X=X[ok];I=I[ok];J=J[ok]
        X/=X[:,3:4]
        keep=np.ones(len(X),bool)
        for camera,pixel in [(matrices[0],left[I]),(matrices[-1],right[J])]:
            screen=X@camera.T
            actual=screen[:,:2]/np.maximum(screen[:,2:3],1e-9)
            keep&=(screen[:,2]>0)&(np.linalg.norm(actual-pixel,axis=1)<=.6)
        a,b=[X[:,:3]-c for c in (cameras[0],cameras[-1])]
        cosine=np.sum(a*b,axis=1)/np.maximum(np.linalg.norm(a,axis=1)*np.linalg.norm(b,axis=1),1e-9)
        keep&=cosine<np.cos(np.deg2rad(.5))
        X=X[keep];I=I[keep];J=J[keep]
        if not len(X):
            return
        err=[]
        for p,m,tree in zip(centers[1:-1],matrices[1:-1],trees):
            screen=X@m.T
            observed=screen[:,:2]/np.maximum(screen[:,2:3],1e-9)
            gap,index=tree.query(observed,k=1)
            gap[~compatible(centers[0][I],p[index])]=np.inf
            gap[screen[:,2]<=0]=np.inf
            err.append(gap)
        err=np.array(err)
        reliable=(err<=tolerance).all(axis=0)&(np.median(err,axis=0)<.45)
        first=np.bincount(I[reliable],minlength=len(left))
        last[:]+=np.bincount(J[reliable],minlength=len(right)).astype(np.int32)
        for n in np.flatnonzero(reliable&(first[I]==1)):
            accepted.append((I[n],J[n],X[n,:3].copy(),err[:,n].copy()))
    for start in range(0,len(left),step):
        run(start,min(len(left),start+step))
    return [dict(pixel=left[i].tolist(),referenceXYZ=x.tolist(),worldAE=(origin+100*x).tolist(),
                 validationFrames=len(error),maxPx=float(error.max()),p95Px=float(np.percentile(error,95)))
            for i,j,x,error in accepted if last[j]==1]


def verify_flow(points,clean,matrices):
    """Require independent texture movement on the unmarked plate, not just repeated glyphs."""
    if not points:
        return []
    location=np.float32([row['pixel'] for row in points]).reshape(-1,1,2)-.5
    world=np.column_stack((np.float64([row['referenceXYZ'] for row in points]),np.ones(len(points))))
    errors=[];valid=np.ones(len(points),bool)
    for i in range(1,len(clean)):
        opts=dict(winSize=(17,17),maxLevel=3,criteria=(cv.TERM_CRITERIA_COUNT|cv.TERM_CRITERIA_EPS,30,.01))
        step,ok,_=cv.calcOpticalFlowPyrLK(clean[i-1],clean[i],location,None,**opts)
        back,reverse,_=cv.calcOpticalFlowPyrLK(clean[i],clean[i-1],step,None,**opts)
        valid&=(ok.ravel()>0)&(reverse.ravel()>0)&(np.linalg.norm(back[:,0]-location[:,0],axis=1)<.85)
        view=world@matrices[i].T
        pixel=view[:,:2]/view[:,2:3]
        errors.append(np.linalg.norm(pixel-step[:,0]-.5,axis=1))
        location=step
    worst=np.max(errors,axis=0)
    return [dict(row,plainFlowMaxPx=float(worst[i])) for i,row in enumerate(points) if valid[i] and worst[i]<=1.0]


def check_plate(shot,indices,clean):
    """Bind unmarked renders to the source used to solve the camera."""
    require(shot.reference is not None and shot.reference.shape==clean[0].shape,'OVERLAY_SOURCE_MISMATCH')
    def small(img):
        return cv.resize(img,(320,180),interpolation=cv.INTER_AREA)
    reference,first=small(shot.reference),small(clean[0])
    require(reference.std()>.5 and first.std()>.5,'OVERLAY_REFERENCE_TOO_FLAT')
    match=float(cv.matchTemplate(first,reference,cv.TM_CCOEFF_NORMED)[0,0])
    require(match>=.85,'OVERLAY_SOURCE_MISMATCH')
    pairs=[]
    for i,(a,b) in enumerate(zip(indices,indices[1:])):
        ids,xy=shot.common([a,b],held=True)
        require(len(ids)>=6,'OVERLAY_SOURCE_TRACKS_REQUIRED')
        # Use predictions only for the initial search. Validate decoded motion
        # against source features that were reserved before fitting the camera.
        start,guess=(np.float32(row).reshape(-1,1,2) for row in xy)
        step,ok,_=cv.calcOpticalFlowPyrLK(clean[i],clean[i+1],start,guess,
              flags=cv.OPTFLOW_USE_INITIAL_FLOW,winSize=(17,17),maxLevel=1)
        error=np.linalg.norm(step[:,0]-xy[1],axis=1)
        n=int(((ok.ravel()>0)&np.isfinite(error)&(error<=1.)).sum())
        require(n>=max(6,len(ids)*.6),'OVERLAY_SOURCE_TRACK_MISMATCH')
        pairs.append(dict(start=int(a),end=int(b),matched=n,checked=len(ids)))
    return dict(firstFrameCorrelation=match,motion=pairs)


def extract(solution,times,sources,*,shot):
    require(6<=len(times)<=12 and len(sources)==2*len(times) and len(set(sources))==len(sources),
            'PAIRED_OVERLAY_FRAMES_REQUIRED')
    size=solution['width'],solution['height']
    require(size[0]*size[1]*len(times)<=105000000,'OVERLAY_BATCH_TOO_LARGE')
    matrices,indices,origin,cameras=views(solution,np.float64(times))
    centers,rows,clean=[],[],[]
    for i,(a,b) in enumerate(zip(sources[:len(times)],sources[len(times):])):
        plain,sha=read_frame(a,size)
        painted,marked=read_frame(b,size)
        pts,area=detect(plain,painted)
        centers.append(pts)
        clean.append(cv.cvtColor(plain,cv.COLOR_BGR2GRAY))
        rows.append(dict(frame=int(indices[i]),at=float(times[i]),cleanSha256=sha,overlaySha256=marked,
                         changedFraction=area,detected=len(pts),markerCenters=pts[:,:2].tolist()))
    plate=check_plate(shot,indices,clean)
    points=triangulate(centers,matrices,cameras,origin) if min(map(len,centers))>=3 else []
    points=verify_flow(points,clean,matrices)
    reason=None if points else ('OVERLAY_NOT_RENDERED' if not any(r['changedFraction'] for r in rows) else 'NO_UNIQUE_3D_CORRESPONDENCE')
    return dict(method='Render Track Points paired differences and local camera triangulation',
                exportedNativeCoordinates=False,sourceCheck=plate,frames=rows,pointCount=len(points),points=points,reason=reason)
