"""Editable 2D background stabilization. Returns a proposal, never changes an AE layer."""
from __future__ import annotations
import argparse
import sys
from pathlib import Path
import numpy as np
import cv2

sys.path.insert(0,str(Path(__file__).resolve().parent))
from motion_tracks import common_flags,require,source,stats,write_result


def transform(center, displacement, angle, log_scale):
    a,b=np.exp(log_scale)*np.array([np.cos(angle),np.sin(angle)])
    m=np.array([[a,-b,0],[b,a,0],[0,0,1]],dtype=float)
    m[:2,2]=center+displacement-m[:2,:2]@center
    return m


def smooth(times,values,sigma):
    result=np.empty_like(values)
    for i,t in enumerate(times):
        lo,hi=np.searchsorted(times,[t-3*sigma,t+3*sigma])
        select=slice(lo,hi)
        dx=times[select]-t
        weights=np.exp(-0.5*(dx/sigma)**2)
        # Weighted local line preserves intentional constant velocity at the first and last frames.
        basis=np.stack([np.ones_like(dx),dx],axis=1)*weights[:,None]
        result[i]=np.linalg.lstsq(basis,values[select]*weights[:,None],rcond=None)[0][0]
    return result


def stabilize(shot,max_drift=None,max_crop=0.15,damping=0.18):
    require(len(shot.times)>=6 and damping>0 and 0<max_crop<0.9,"INVALID_STABILIZATION_SETTINGS")
    size=np.array(shot.size)
    center=size*0.5
    tol=float(max_drift if max_drift is not None else max(1.25,np.linalg.norm(size)*0.0018))
    require(tol>0 and np.isfinite(tol),"INVALID_DRIFT_LIMIT")
    cumulative=[np.eye(3)]
    errors=[];bounds=[];worst=0.;coverage=1.
    for i in range(1,len(shot.frames)):
        _,(a,b)=shot.common([i-1,i])
        _,(av,bv)=shot.common([i-1,i],held=True)
        require(len(a)>=14 and len(av)>=4,"INSUFFICIENT_VALIDATION_POINTS")
        m,accepted=cv2.estimateAffinePartial2D(a,b,method=cv2.RANSAC,ransacReprojThreshold=tol,maxIters=2000,
                                              confidence=0.998,refineIters=15)
        require(m is not None and accepted.mean()>0.55 and np.all(np.isfinite(m)),"NO_BACKGROUND_CONSENSUS")
        coverage=min(coverage,shot.coverage(a[accepted.ravel().astype(bool)]))
        require(coverage>=0.22,"BACKGROUND_TOO_LOCAL")
        residual=np.linalg.norm(av@m[:,:2].T+m[:,2]-bv,axis=1)
        errors.extend(residual)
        worst=max(worst,float(np.percentile(residual,90)))
        # A moving foreground can be excluded. Coherent edge distortion must not pass unnoticed.
        edge=(np.abs((av-center)/center)>0.65).any(axis=1)
        if edge.sum()>2:
            bounds.extend(residual[edge])
        require(worst<=tol and np.median(residual)<=tol*0.65,"NONRIGID_OR_PARALLAX")
        cumulative.append(np.vstack((m,[0,0,1]))@cumulative[-1])
    quality=stats(errors,size)
    require(len(bounds)>3 and np.percentile(bounds,95)<=tol,"EDGE_DISTORTION_OR_WEAK_COVERAGE")
    raw=np.array([[*((m[:2,:2]@center+m[:2,2])-center),np.arctan2(m[1,0],m[0,0]),np.log(np.hypot(m[0,0],m[1,0]))] for m in cumulative])
    raw[:,2]=np.unwrap(raw[:,2])
    intended=smooth(shot.times,raw,damping)
    baseline=np.linalg.norm((raw-intended)*[1,1,np.linalg.norm(center),np.linalg.norm(center)],axis=1)
    steady=float(np.percentile(baseline,95))<0.25
    if steady:
        intended=raw.copy()
    pairs=[transform(center,d[:2],d[2],d[3])@np.linalg.inv(m) for m,d in zip(cumulative,intended)]
    corners=np.array([[0,0], [size[0],0],size,[0,size[1]]],dtype=float)
    zoom=1.
    for m in pairs:
        inv=np.linalg.inv(m)
        limit=center-np.abs(inv[:2,:2]@center+inv[:2,2]-center)
        require((limit>0).all(),"STABILIZATION_FRAME_EMPTY")
        zoom=max(zoom,float(np.max(np.abs((corners-center)@inv[:2,:2].T)/limit)))
    fraction=1-1/zoom
    require(fraction<=max_crop,"EXCESSIVE_CROP")
    zoom_matrix=transform(center,np.zeros(2),0,np.log(zoom))
    keys={'position':[],'rotation':[],'scale':[]}
    after=[]
    for time,m in zip(shot.times-shot.times[0],pairs):
        correction=zoom_matrix@m
        recovered=(corners-correction[:2,2])@np.linalg.inv(correction[:2,:2]).T
        require(np.all(recovered>=-1e-5) and np.all(recovered<=size+1e-5),"EDGE_CLIP")
        scale=float(100*np.hypot(*correction[:2,0]))
        location=correction[:2,:2]@center+correction[:2,2]
        angle=float(np.rad2deg(np.arctan2(correction[1,0],correction[0,0])))
        for name,val in [('position',location.tolist()),('rotation',angle),('scale',[scale,scale])]:
            keys[name].append(dict(at=float(time),value=val))
    # Independent check of the corrected path against the measured change between adjacent samples.
    for i in range(1,len(pairs)):
        _,(a,b)=shot.common([i-1,i],held=True)
        ta=a@pairs[i-1][:2,:2].T+pairs[i-1][:2,2]
        tb=b@pairs[i][:2,:2].T+pairs[i][:2,2]
        after.append(np.median(tb-ta,axis=0))
    require(np.isfinite(after).all(),"INVALID_CORRECTION")
    quality.update(worstFrameP90Px=worst,minimumCoverage=coverage,edgeP95Px=float(np.percentile(bounds,95)),
        pathDeviationP95Px=float(np.percentile(baseline,95)),correctedBackgroundStepP95Px=float(np.percentile(np.linalg.norm(after,axis=1),95)),
        frameCropFraction=float(fraction),zoom=float(zoom),steady=steady)
    return dict(shot.info(),mode='steady' if steady else 'similarity',quality=quality,
                solver='SK editable 2D similarity',tolerancePx=tol,applyTo='identity parent at composition center before writing keys',
                layer=dict(kind='null',name='SK Stabilization',position=center.tolist(),start=0,end=shot.end,easing='linear',animation=keys))


def main():
    parser=common_flags(argparse.ArgumentParser(description=__doc__))
    parser.add_argument('--max-drift',type=float)
    parser.add_argument('--max-crop',type=float,default=0.15)
    parser.add_argument('--smoothing-seconds',type=float,default=0.18)
    args=parser.parse_args()
    try:
        path=args.footage.resolve(strict=True)
        shot,sig=source(path,args.first,args.frames)
        result=stabilize(shot,args.max_drift,args.max_crop,args.smoothing_seconds)
        write_result(result,args,path,sig)
    except (ValueError,OSError,cv2.error,np.linalg.LinAlgError) as exc:
        parser.exit(1,str(exc)+'\n')


if __name__=='__main__':
    main()
