"""Motion proposals with independent spatial and temporal checks, no silent depth assumptions."""
from __future__ import annotations
import argparse
import json
import math
import sys
import warnings
from pathlib import Path

import numpy as np
import cv2
from scipy.optimize import least_squares, minimize_scalar
from scipy.spatial.transform import Rotation, Slerp
from scipy.sparse import lil_matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
from motion_tracks import Shot,common_flags,require,source,stats,write_result

def calibration(size,f):
    return np.array([[f,0,size[0]/2],[0,f,size[1]/2],[0,0,1.]],float)


def windows(n,span=72):
    left=0
    while left<n-1:
        right=min(n,left+span)
        yield left,right-1
        if right==n:
            break
        left=right-span//2


def map2(points,h):
    v=points@h[:,:2].T+h[:,2]
    return v[:,:2]/v[:,2:3]


def project(world,K,r,t):
    x=world@r.T+t
    v=x@K.T
    return v[:,:2]/v[:,2:3],x[:,2]


def rays(x,Kinv):
    p=x@Kinv[:,:2].T+Kinv[:,2]
    return p/np.linalg.norm(p,axis=1)[:,None]


def nearest_rotation(matrix):
    u,_,v=np.linalg.svd(matrix)
    return u@np.diag([1,1,np.sign(np.linalg.det(u@v))])@v


def survey(shot,tolerance):
    pairs=[]
    sample_windows=list(windows(len(shot.frames)))
    sample=sorted(set(np.linspace(0,len(sample_windows)-1,min(len(sample_windows),12)).astype(int)))
    for win in sample:
        start,end=sample_windows[win]
        for lo,hi in [(start,end),(start,(start+end)//2),((start+end)//2,end),(start+(end-start)//5,end-(end-start)//5)]:
            if hi<lo+2:
                continue
            ids,(left,right)=shot.common([lo,hi])
            if len(ids)<18 or shot.coverage(left)<0.18:
                continue
            H,mask=cv2.findHomography(left,right,cv2.USAC_MAGSAC,tolerance)
            if H is None:
                continue
            score=float(mask.mean())
            F,fmask=cv2.findFundamentalMat(left,right,cv2.USAC_MAGSAC,tolerance,0.999,5000)
            pairs.append(dict(start=lo,end=hi,H=H,plane=score,F=F,epipolar=float(fmask.mean()) if fmask is not None else 0,
                              first=left,second=right,flow=float(np.median(np.linalg.norm(left-right,axis=1)))))
    require(len(pairs)>=2,'INSUFFICIENT_SHARED_TRACKS')
    return pairs


def estimate_focal(size,pairs,planar):
    # For a rotating camera the calibrated homography is orthonormal up to scale.
    # A translating camera instead constrains the first two essential singular values.
    estimates=[]
    w=max(size)
    for pair in pairs:
        if pair['flow']<4 or planar and pair['plane']<0.8:
            continue
        if not planar and (pair['F'] is None or pair['epipolar']<0.6 or pair['plane']>0.87):
            continue
        def loss(logf):
            K=calibration(size,w*np.exp(logf))
            if planar:
                M=np.linalg.inv(K)@pair['H']@K
                d=np.linalg.svd(M,compute_uv=False)
                return (d[0]-d[2])/d[1]
            d=np.linalg.svd(K.T@pair['F']@K,compute_uv=False)
            return (d[0]-d[1])/max(1e-12,d[0])
        optimum=minimize_scalar(loss,bounds=(math.log(0.35),math.log(4)),method='bounded')
        f=w*np.exp(optimum.x)
        if optimum.success and optimum.fun<0.025 and 0.36*w<f<3.96*w:
            delta=min(loss(optimum.x+0.2),loss(optimum.x-0.2))-optimum.fun
            if delta>0.002:
                estimates.append(f)
    require(len(estimates)>=3,'FOCAL_OR_ZOOM_AMBIGUOUS')
    m=float(np.median(estimates))
    spread=float(np.percentile(np.abs(np.array(estimates)-m),80)/m)
    require(spread<0.09,'FOCAL_UNSTABLE_OR_ZOOM')
    return m,dict(method='multi-pair',samples=len(estimates),relativeSpread=spread)


def fit_rotation(a,b,K,tol):
    inv=np.linalg.inv(K)
    left=rays(a,inv)
    right=rays(b,inv)
    H,inliers=cv2.findHomography(a,b,cv2.USAC_MAGSAC,tol)
    require(H is not None and inliers.mean()>=0.70,"ROTATION_LOST_BACKGROUND")
    valid=inliers.ravel().astype(bool)
    r=nearest_rotation(right[valid].T@left[valid])
    err=np.linalg.norm(map2(a,K@r@inv)-b,axis=1)
    require(np.percentile(err,70)<=tol,'PLANAR_OR_ZOOM')
    return r


def orientation_only(shot,K,tol):
    # Use long-baseline references whenever possible. Disjoint windows must share a solved pose.
    inv=np.linalg.inv(K)
    poses=[(np.eye(3),np.zeros(3))]
    checks=[]
    for i in range(1,len(shot.times)):
        for k in dict.fromkeys([0,max(0,i-36),max(0,i-12),i-1]):
            _,(src,dst)=shot.common([k,i])
            _,(a,b)=shot.common([k,i],True)
            if len(src)>=16 and len(a)>=5 and shot.coverage(src)>0.18:
                break
        else:
            raise ValueError("ROTATION_TRACK_GAP")
        rel=fit_rotation(src,dst,K,tol)
        h=K@rel@inv
        poses.append((rel@poses[k][0],np.zeros(3)))
        checks.append((i,b,np.linalg.norm(map2(a,h)-b,axis=1)))
    return poses,checks


def quality(shot,checks,tol):
    all_errors=[];edge=[];segments=[[],[],[]];worst=0.
    for index,xy,err in checks:
        require(len(err)>=3,"INSUFFICIENT_HOLDOUT")
        all_errors.extend(err)
        edge.extend(err[(np.abs(xy/np.array(shot.size)-.5)>.33).any(axis=1)])
        segments[min(2,int(3*index/len(shot.times)))].extend(err)
        worst=max(worst,float(np.percentile(err,90)))
    require(len(edge)>5 and all(segments),"INSUFFICIENT_HOLDOUT_COVERAGE")
    result=stats(all_errors,shot.size)
    result.update(edge=stats(edge,shot.size),startMiddleEnd=[stats(part,shot.size) for part in segments],worstFrameP90Px=worst)
    require(result['p95Px']<=tol and result['edge']['p95Px']<=tol*1.2 and worst<=tol*2.5,"HOLDOUT_DRIFT_EXCEEDED")
    return result

def triangulate(a,b,K,pose_a,pose_b):
    m,n=[K@np.column_stack((r,t)) for r,t in [pose_a,pose_b]]
    homogeneous=cv2.triangulatePoints(m,n,a.T.copy(),b.T.copy()).T
    with np.errstate(divide='ignore',invalid='ignore'):
        world=homogeneous[:,:3]/homogeneous[:,3,None]
        uv0,z0=project(world,K,*pose_a)
        uv1,z1=project(world,K,*pose_b)
        err=np.maximum(np.linalg.norm(uv0-a,axis=1),np.linalg.norm(uv1-b,axis=1))
    return world,(z0>0)&(z1>0)&np.isfinite(world).all(axis=1),err

def pnp(world,pixel,K,tol):
    ok,rvec,tvec,inliers=cv2.solvePnPRansac(world,pixel,K,None,iterationsCount=300,reprojectionError=tol,
                                            confidence=0.999,flags=cv2.SOLVEPNP_EPNP)
    require(ok and len(inliers)>=max(10,len(world)*.55),"UNSTABLE_CAMERA_POSITION")
    keep=inliers.ravel()
    rvec,tvec=cv2.solvePnPRefineLM(world[keep],pixel[keep],K,None,rvec,tvec)
    return cv2.Rodrigues(rvec)[0],tvec.ravel()


def refine(observations,points,poses,K,tol):
    # Fix the gauge by keeping the first pose and the baseline length of the last camera.
    m,n=observations.shape[:2]
    if m<=2:
        return points,poses
    vec=np.stack([np.r_[cv2.Rodrigues(r)[0][:,0],t] for r,t in poses])
    scale=np.linalg.norm(vec[-1,3:])
    def expand(v):
        state=np.vstack([vec[0],v[:6*(m-1)].reshape(-1,6)])
        rotations=Rotation.from_rotvec(state[:,:3]).as_matrix()
        return rotations,state[:,3:],v[6*(m-1):].reshape(-1,3)
    def residual(v):
        r,t,p=expand(v)
        est=(p@r.transpose(0,2,1)+t[:,None,:])@K.T
        delta=est[:,:,:2]/est[:,:,2:3]-observations
        return np.r_[delta.reshape(-1),100*(np.linalg.norm(t[-1])-scale)]
    p0=np.r_[vec[1:].reshape(-1),points.reshape(-1)]
    sparse=lil_matrix((2*m*n+1,len(p0)),dtype=int)
    order=np.arange(m*n)
    for axis in range(2):
        for j in range(6):
            sparse[2*order[n:]+axis,6*(order[n:]//n-1)+j]=1
        for j in range(3):
            sparse[2*order+axis,6*(m-1)+3*(order%n)+j]=1
    sparse[-1,6*(m-1)-3:6*(m-1)]=1
    if np.abs(residual(p0)).max()<0.00001:
        return points,poses
    solved=least_squares(residual,p0,jac_sparsity=sparse.tocsr(),x_scale='jac',loss='soft_l1',
                         f_scale=tol*.5,ftol=1e-5,max_nfev=32)
    require(np.isfinite(solved.x).all(),"UNSTABLE_BUNDLE")
    rotations,translations,refined=expand(solved.x)
    require(abs(np.linalg.norm(translations[-1])-scale)<0.025*scale,'UNSTABLE_SCALE')
    return refined,list(zip(rotations,translations))


def depth(shot,K,tol):
    poses=[None]*len(shot.times)
    checks=[]
    ref_scene=None
    for window,(first,last) in enumerate(windows(len(poses))):
        span=last-first
        sample=sorted(set(np.round(np.linspace(first,last,min(span+1,7))).astype(int)))
        ids,pixels=shot.common(sample)
        require(len(ids)>=18 and shot.coverage(pixels[0])>0.23,"REPLENISH_OR_SHORTEN_SHOT")
        a=pixels[0]
        if not window:
            b=pixels[-1]
            E,fit=cv2.findEssentialMat(a,b,K,method=cv2.USAC_MAGSAC,prob=.999,threshold=tol)
            require(E is not None and E.shape==(3,3),"NO_DEPTH_BASELINE")
            _,turn,delta,accepted=cv2.recoverPose(E,a,b,K,mask=fit)
            poses[0]=(np.eye(3),np.zeros(3));poses[last]=(turn,delta.ravel())
            anchor=last
            keep=accepted.ravel().astype(bool)
        else:
            anchor=max(i for i in sample if poses[i] is not None)
            require(anchor>first+1,"NO_WINDOW_OVERLAP")
            b=pixels[sample.index(anchor)]
            keep=np.ones(len(ids),bool)
        world,valid,err=triangulate(a,b,K,poses[first],poses[anchor])
        keep &= valid&(err<=tol)
        left=rays(a,np.linalg.inv(K))@poses[first][0]
        right=rays(b,np.linalg.inv(K))@poses[anchor][0]
        parallax=np.rad2deg(np.arccos(np.clip(np.sum(left*right,axis=1),-1,1)))
        keep &= parallax>0.2
        require(keep.sum()>=max(15,0.5*len(ids)) and np.median(parallax[keep])>0.6,"INSUFFICIENT_PARALLAX")
        ids,world,pixels=ids[keep],world[keep],pixels[:,keep]
        for i,n in enumerate(sample):
            if poses[n] is None:
                poses[n]=pnp(world,pixels[i],K,tol)
        if not window:
            world,fitted=refine(pixels,world,[poses[i] for i in sample],K,tol)
            for i,value in zip(sample,fitted):
                poses[i]=value
            ref_scene=(ids,world,pixels[0])
        for i in range(first,last+1):
            visible=np.array([j for j,k in enumerate(ids) if k in shot.frames[i]])
            require(len(visible)>=12,"GAP_IN_POSE_EVIDENCE")
            xy=np.array([shot.frames[i][ids[j]] for j in visible],float)
            if poses[i] is None:
                poses[i]=pnp(world[visible],xy,K,tol)
            uv,z=project(world[visible],K,*poses[i])
            require(np.mean((z>0)&(np.linalg.norm(uv-xy,axis=1)<=tol))>.66,"WINDOW_REPROJECTION_FAILED")
        # Infer held-out 3D points at two interior times, score only other observations.
        ta=first+max(1,span//5);tb=last-max(1,span//5)
        _,(x,y)=shot.common([ta,tb],True)
        held,_=shot.common([ta,tb],True)
        require(ta<tb and len(held)>=6,"DEPTH_VALIDATION_UNAVAILABLE")
        xyz,valid,_=triangulate(x,y,K,poses[ta],poses[tb])
        require(valid.mean()>=.85,"HOLDOUT_BEHIND_CAMERA")
        for i in range(first,last+1):
            if i in (ta,tb):
                continue
            seen=[k for k in np.flatnonzero(valid) if held[k] in shot.frames[i]]
            require(len(seen)>=4,"SPARSE_TEMPORAL_HOLDOUT")
            observed=np.array([shot.frames[i][held[k]] for k in seen])
            uv,z=project(xyz[seen],K,*poses[i])
            require((z>0).all(),"NEGATIVE_DEPTH")
            checks.append((i,observed,np.linalg.norm(uv-observed,axis=1)))
    return poses,checks,ref_scene

def ae_rotation_keys(camera_to_world,times,shutter=180.0):
    require(0<shutter<=360 and len(times)>=2,"INVALID_SHUTTER")
    rotations=Rotation.from_matrix(camera_to_world)
    quat=rotations.as_quat().copy()
    for i in range(1,len(quat)):
        if quat[i-1]@quat[i]<0:
            quat[i]*=-1
    interpolate=Slerp(times,Rotation.from_quat(quat))
    def unwrap(at):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore",UserWarning)
            angles=interpolate(at).as_euler("xyz",degrees=True)
        for j in range(1,len(angles)):
            x,y,z=angles[j];prior=angles[j-1]
            options=np.array([[x,y,z],[x+180,180-y,z+180]])
            options=prior+(options-prior+180)%360-180
            angles[j]=options[np.argmin(np.linalg.norm(options-prior,axis=1))]
        return angles
    keytimes=np.asarray(times)
    check=np.unique(np.concatenate([times[:-1]+(times[1:]-times[:-1])*value
          for value in sorted({0,0.25,0.50,0.75,1.0,0.5-shutter/720,0.5+shutter/720})]))
    check=np.clip(check,times[0],times[-1])
    for _ in range(5):
        angles=unwrap(keytimes)
        samples=np.stack([np.interp(check,keytimes,c) for c in angles.T],axis=1)
        error=np.rad2deg((Rotation.from_euler("xyz",samples,degrees=True).inv()*interpolate(check)).magnitude())
        if error.max()<=.04:
            break
        keytimes=np.unique(np.r_[keytimes,check[error>.04]])
    require(error.max()<=.04 and np.max(np.abs(np.diff(angles,axis=0)))<120,"SHUTTER_ORIENTATION_UNSTABLE")
    keys={}
    for name,data in zip(('xRotation','yRotation','rotation'),angles.T):
        keys[name]=[dict(at=float(t),value=float(v)) for t,v in zip(keytimes,data)]
    return keys,dict(source='independent SO(3) versus linear AE channel model',samples=len(check),
                    maxDegrees=float(error.max()),shutterAngle=shutter,hostVerified=False)


def reference_cloud(scene, poses, shot, K, tol):
    """Accept only triangulated, positive-depth tracks with time-separated support."""
    ids, world, first = scene
    observations = [[] for _ in ids]
    for n, (rotation, translation) in enumerate(poses):
        projection, z = project(world, K, rotation, translation)
        for i, key in enumerate(ids):
            if key not in shot.frames[n]:
                continue
            error = float(np.linalg.norm(projection[i] - shot.frames[n][key]))
            observations[i].append((n, error if z[i] > 0 else float('inf')))
    origin = np.r_[K[:2, 2], -K[0, 0]]
    points, keep = [], []
    for i, samples in enumerate(observations):
        if len(samples) < 7 or samples[-1][0] < min(6, len(shot.times)-1):
            continue
        errors = np.array([item[1] for item in samples])
        if not np.isfinite(errors).all() or errors[0] > tol or np.percentile(errors, 95) > tol:
            continue
        keep.append(i)
        points.append(dict(trackId=int(ids[i]),pixel=first[i].tolist(),referenceXYZ=world[i].tolist(),
                           worldAE=(origin+100*world[i]).tolist(),observations=len(samples),
                           firstFrame=samples[0][0],lastFrame=samples[-1][0],p95Px=float(np.percentile(errors,95))))
    return points, (ids[keep], world[keep], first[keep])


def plane_anchor(candidate, K, hint=None):
    """Fit a stable local basis. The optional pixel selects the origin by ray-plane intersection."""
    xyz = np.array(candidate['referenceXYZ'])
    centroid = xyz.mean(axis=0)
    _, spread, axes = np.linalg.svd(xyz-centroid, full_matrices=False)
    require(len(xyz)>=9 and spread[1]>1e-6 and spread[2]<.12*spread[1], 'UNSTABLE_SURFACE_NORMAL')
    normal = axes[2]
    # Orient the in-plane Y axis down-screen for a wall, away from camera on a floor.
    if (abs(normal[2]) > .25 and normal[2] < 0) or (abs(normal[2]) <= .25 and normal[1] > 0):
        normal = -normal
    x = np.array([1.,0.,0.]) - normal[0]*normal
    if np.linalg.norm(x)<.05:
        x = np.array([0.,1.,0.])-normal[1]*normal
    x /= np.linalg.norm(x)
    y = np.cross(normal,x)
    if hint is not None:
        ray = np.linalg.solve(K,np.array([*hint,1.]))
        require(abs(normal@ray)>.015,'GRAZING_GROUND_RAY')
        anchor = ray*float((normal@centroid)/(normal@ray))
        require(anchor[2]>0 and np.linalg.norm(anchor-centroid)<1.2*np.max(np.linalg.norm(xyz-centroid,axis=1)),
                'GROUND_ORIGIN_OUTSIDE_SUPPORT')
    else:
        anchor = centroid
    origin = np.r_[K[:2,2],-K[0,0]] + 100*anchor
    projected = K@anchor
    return dict(geometry='fittedPlane',pixel=(projected[:2]/projected[2]).tolist(),
                unitNormal=normal.tolist(),rmsPlaneAE=float(100*np.sqrt(np.mean(((xyz-centroid)@normal)**2))),
                settings=dict(origin=origin.tolist(),xPoint=(origin+100*x).tolist(),planePoint=(origin+100*y).tolist()))


def choose_surface(candidates, K, ground_hint=None, surface_index=None):
    require(ground_hint is None or surface_index is None,'AMBIGUOUS_SURFACE_REQUEST')
    if ground_hint is not None:
        require(len(ground_hint)==2 and np.isfinite(ground_hint).all() and
                all(0<=ground_hint[i]<2*K[i,2] for i in range(2)), 'INVALID_GROUND_HINT')
        matches = [i for i,row in enumerate(candidates) if
                   cv2.pointPolygonTest(np.float32(row['polygon']),tuple(map(float,ground_hint)),True)>1]
        require(len(matches)>0,'GROUND_HINT_OUTSIDE_CANDIDATES')
        require(len(matches)==1,'AMBIGUOUS_GROUND_HINT_REVIEW_SURFACE_INDEX')
        selected = matches[0]
    elif surface_index is not None:
        require(isinstance(surface_index,int) and 1<=surface_index<=len(candidates),'UNKNOWN_SURFACE')
        selected=surface_index-1
    else:
        return None
    return dict(index=selected+1,selection='hint' if ground_hint is not None else 'reviewedIndex',
                semanticLabel=None,scale='arbitrary',**plane_anchor(candidates[selected], K, ground_hint))


def surfaces(scene,K,pose,size):
    ids,xyz,xy=scene
    rng=np.random.default_rng(704)
    if len(xyz)<9:
        return []
    visible=np.arange(len(xyz))
    items=[]
    distance=max(1e-8,float(np.median(np.linalg.norm(xyz,axis=1))))*.008
    for _ in range(4):
        if len(visible)<10:
            break
        best=[]
        for _ in range(160):
            a,b,c=xyz[rng.choice(visible,3,replace=False)]
            normal=np.cross(b-a,c-a)
            if np.linalg.norm(normal)<1.e-8:
                continue
            normal/=np.linalg.norm(normal)
            test=visible[np.abs((xyz[visible]-a)@normal)<distance]
            if len(test)>len(best):
                best=test
        if len(best)<max(9,len(xyz)*.08):
            break
        poly=cv2.convexHull(np.float32(xy[best]))
        coverage=cv2.contourArea(poly)/math.prod(size)
        image,_=project(xyz[best],K,*pose)
        residual=float(np.median(np.linalg.norm(image-xy[best],axis=1)))
        if coverage>=.025:
            items.append(dict(frame=0,polygon=poly[:,0,:].tolist(),points=len(best),coverage=coverage,
                    medianPx=residual,score=float(len(best)*coverage/(1+residual)),label=None,
                    trackIds=ids[best].tolist(),referenceXYZ=xyz[best].tolist()))
        visible=np.setdiff1d(visible,best)
    return sorted(items,key=lambda v:-v['score'])


def planar_result(shot,tol,reason,radial=0.):
    corners=np.array([[0,0],[shot.size[0],0],shot.size,[0,shot.size[1]]],float)
    transforms=[np.eye(3)]
    checks=[]
    for i in range(1,len(shot.times)):
        for k in dict.fromkeys([0,max(0,i-36),max(0,i-12),i-1]):
            _,(a,b)=shot.common([k,i])
            _,(va,vb)=shot.common([k,i],True)
            if len(a)>15 and len(va)>=5 and shot.coverage(a)>.23:
                break
        else:
            raise ValueError('PLANAR_TRACK_GAP')
        h,ok=cv2.findHomography(a,b,cv2.USAC_MAGSAC,tol)
        require(h is not None and ok.mean()>.75,"PLANE_NOT_STABLE")
        transforms.append(h@transforms[k])
        checks.append((i,vb,np.linalg.norm(map2(va,h)-vb,axis=1)))
    keys=[dict(at=float(t),corners=map2(corners,m).tolist()) for m,t in zip(transforms,shot.times-shot.times[0])]
    return dict(shot.info(),mode='cornerPin',reason=reason,depthVerified=False,cornerOrder='TL TR BR BL',
                corners=keys,surfaces=[],quality=quality(shot,checks,tol),thresholdPx=tol,
                holdoutUsedForFit=False,needsUndistortedPlate=bool(radial))


def solve(shot,focal=None,radial=0.,max_drift=None,shutter=180.,ground_hint=None,surface_index=None):
    request_plane = ground_hint is not None or surface_index is not None
    require(not (request_plane and radial),'UNDISTORTED_PLATE_REQUIRED')
    require(len(shot.frames)>=7,'SHORT_SEQUENCE')
    require(np.isfinite(radial) and abs(radial)<.6 and (not radial or focal is not None),'CALIBRATED_DISTORTION_REQUIRED')
    if focal is not None:
        require(np.isfinite(focal) and 1<=focal<=500000,"FOCAL_LENGTH_REQUIRED")
    tol=float(max_drift if max_drift is not None else max(1.3,0.0018*np.linalg.norm(shot.size)))
    require(np.isfinite(tol) and tol>0,"INVALID_DRIFT_LIMIT")
    if radial:
        K=calibration(shot.size,focal)
        undistorted=[]
        for frame in shot.frames:
            keys=list(frame)
            points=np.float64(list(frame.values())).reshape(-1,1,2)
            clean=cv2.undistortPoints(points,K,np.array([radial,0,0,0]),P=K)
            undistorted.append(dict(zip(keys,clean[:,0,:])))
        shot=Shot(shot.size,shot.times,shot.end,shot.fps,undistorted,shot.holdout,shot.reference)
    pairs=survey(shot,tol)
    plane=float(np.median([p['plane'] for p in pairs]))
    planar=plane>=.85
    lens=dict(method='supplied',k1=radial)
    if focal is None:
        try:
            focal,lens=estimate_focal(shot.size,pairs,planar)
        except ValueError:
            if planar:
                require(not request_plane,'PARALLAX_REQUIRED_FOR_GROUND')
                return planar_result(shot,tol,'UNCALIBRATED_PLANE_OR_ZOOM')
            raise
    K=calibration(shot.size,focal)
    if planar:
        try:
            poses,checks=orientation_only(shot,K,tol)
        except ValueError:
            require(not request_plane,'PARALLAX_REQUIRED_FOR_GROUND')
            return planar_result(shot,tol,'PLANAR_DEPTH_OR_ZOOM_AMBIGUOUS',radial)
        require(not request_plane,'PARALLAX_REQUIRED_FOR_GROUND')
        mode='tripod'
        candidates=[]
        cloud=[]
    else:
        poses,checks,scene=depth(shot,K,tol)
        mode='translated'
        cloud,usable=reference_cloud(scene,poses,shot,K,tol)
        candidates=surfaces(usable,K,poses[0],shot.size)
        for i,candidate in enumerate(candidates):
            candidate['index']=i+1
            try:
                candidate['anchor']=plane_anchor(candidate,K)
            except ValueError as error:
                candidate['rejected']=str(error)
    anchor=choose_surface(candidates,K,ground_hint,surface_index)
    evidence=quality(shot,checks,tol)
    times=shot.times-shot.times[0]
    camera=np.stack([r.T for r,t in poses])
    axes,shutter_check=ae_rotation_keys(camera,times,shutter)
    origin=np.array([shot.size[0]*.5,shot.size[1]*.5,-focal])
    locations=[dict(at=float(time),value=(origin-100*r.T@t).tolist()) for time,(r,t) in zip(times,poses)]
    layer=dict(kind='camera',name='SK verified tracks',oneNode=True,start=0,end=shot.end,position=locations[0]['value'],
               zoom=float(focal),easing='linear',animation=dict(position=locations,**axes))
    return dict(shot.info(),mode=mode,solver='SK local motion',focalPx=float(focal),lens=lens,holdoutUsedForFit=False,
            shutterCheck=shutter_check,quality=evidence,thresholdPx=tol,surfaces=candidates,planeSupport=plane,scale='arbitrary',
            needsUndistortedPlate=bool(radial),depthVerified=mode=='translated',layer=layer,
            pointCloud=cloud,pointSource='SK local triangulation',selectedSurface=anchor,
            surfaceSelection='Review reference polygons. Do not infer floor or metric scale from camera tilt.')


def main():
    parser=common_flags(argparse.ArgumentParser(description=__doc__))
    parser.add_argument('--focal-px',type=float)
    parser.add_argument('--max-drift',type=float)
    parser.add_argument('--k1',type=float,default=0.)
    parser.add_argument('--shutter',type=float,default=180.)
    parser.add_argument('--surfaces',type=Path)
    parser.add_argument('--overlay-times',type=float,nargs='+')
    parser.add_argument('--overlay-frames',type=Path,nargs='+')
    choices=parser.add_mutually_exclusive_group()
    choices.add_argument('--ground-hint',type=float,nargs=2,metavar=('X','Y'))
    choices.add_argument('--surface-index',type=int)
    args=parser.parse_args()
    try:
        path=args.footage.resolve(strict=True)
        if args.surfaces:
            require(not args.k1 and args.surfaces.suffix.lower()=='.png' and not args.surfaces.exists(),"NEW_UNDISTORTED_PNG_REQUIRED")
        shot,sig=source(path,args.first,args.frames)
        result=solve(shot,args.focal_px,args.k1,args.max_drift,args.shutter,args.ground_hint,args.surface_index)
        if args.overlay_times is not None or args.overlay_frames is not None:
            require(args.overlay_times and args.overlay_frames,'PAIRED_OVERLAY_FRAMES_REQUIRED')
            from camera_overlay import extract
            result['trackerOverlay']=extract(result,args.overlay_times,args.overlay_frames,shot=shot)
        if args.surfaces and result['surfaces']:
            mat=cv2.cvtColor(shot.reference,cv2.COLOR_GRAY2BGR)
            for i,row in enumerate(result['surfaces']):
                pt=np.int32(row['polygon'])
                cv2.polylines(mat,[pt],True,(0,200,255),2,cv2.LINE_AA)
                cv2.putText(mat,str(i+1),tuple(np.int32(pt.mean(axis=0))),cv2.FONT_HERSHEY_SIMPLEX,0.9,(0,220,255),2)
            for point in result.get('pointCloud',[]):
                cv2.circle(mat,tuple(np.int32(point['pixel'])),2,(0,240,0),1)
            picked=result.get('selectedSurface')
            if picked:
                cv2.drawMarker(mat,tuple(np.int32(picked['pixel'])),(0,0,255),cv2.MARKER_CROSS,18,2)
            ok,raw=cv2.imencode('.png',mat)
            require(ok,"SURFACE_PREVIEW_FAILED")
            with args.surfaces.open('xb') as fp:
                fp.write(raw)
            result['surfaceReference']=str(args.surfaces)
        write_result(result,args,path,sig)
    except MemoryError:
        parser.exit(1,'MOTION_ANALYSIS_MEMORY_LIMIT\n')
    except (ValueError,OSError,cv2.error,np.linalg.LinAlgError) as error:
        parser.exit(1,str(error)+'\n')


if __name__=='__main__':
    main()
