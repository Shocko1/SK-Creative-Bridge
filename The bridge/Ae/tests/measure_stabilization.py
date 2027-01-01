"""Deterministic test footage and independent spatial measurements. Never opens a user project."""
import sys,json,subprocess,math
from pathlib import Path
import cv2 as cv
import numpy as np
cv.setNumThreads(2)
indices=[0,2,5,9,14,19,22,26,31,37,41,46,51,54,57,59]
def travel(n):
    return .075*n
def make(root,profile,ff):
    rng=np.random.default_rng(173)
    base=np.full((428,708,3),43,np.uint8)
    for i in range(1100):
        u,v=rng.integers([0,0],[708,428]).tolist()
        color=tuple(rng.integers(50,246,3).tolist())
        cv.circle(base,(u,v),int(rng.integers(2,10)),color,-1,cv.LINE_AA)
    for k in range(3):
        cv.putText(base,'SK  TEST  '+str(k+1),(55,129+112*k),cv.FONT_HERSHEY_SIMPLEX,1.45,(245,245,245),3,cv.LINE_AA)
    if profile=='black':base.fill(0)
    ref=base[34:394,34:674].copy()
    (root/'reference.png').write_bytes(cv.imencode('.png',ref)[1].tobytes())
    with subprocess.Popen([ff,'-v','error','-n','-f','rawvideo','-s','640x360','-r','30','-pix_fmt','bgr24','-i','-',
        '-an','-c:v','libx264','-threads','2','-preset','fast','-crf','12','-pix_fmt','yuv420p','-movflags','+faststart',
        str(root/'test.mp4')],stdin=subprocess.PIPE,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)) as p:
        for n in range(60):
            if profile in ('steady','black'):frame=ref
            else:
                x=travel(n)+6*math.sin(n*1.81)
                y=4.4*math.sin(n*2.19)
                frame=cv.getRectSubPix(base,(640,360),(353.5-x,213.5-y))
                if profile=='break' and 24<=n<42:frame.fill(0)
            p.stdin.write(frame.tobytes())
        p.stdin.close()
        if p.wait():raise ValueError('CLIP_GENERATION_FAILED')
    return {'frames':indices,'source':str(root/'test.mp4')}
def measure(root,profile,prefix):
    load=lambda p:cv.imdecode(np.frombuffer(p.read_bytes(),np.uint8),cv.IMREAD_GRAYSCALE)
    ref=load(root/'reference.png')
    detector=cv.SIFT_create(nfeatures=800)
    kf,df=detector.detectAndCompute(ref,None)
    bf=cv.BFMatcher()
    changes=[];zooms=[];warp=[];times=[];support=[]
    for n in indices:
        shot=load(root/(prefix+'-'+str(n)+'.png'))
        kp,ds=detector.detectAndCompute(shot,None)
        if df is None or ds is None:return {'usable':False,'reason':'NO_INDEPENDENT_FEATURES','index':n}
        pairs=[a for a,b in bf.knnMatch(df,ds,k=2) if a.distance<.72*b.distance]
        if len(pairs)<25:return {'usable':False,'reason':'WEAK_MATCH','index':n}
        a=np.float32([kf[m.queryIdx].pt for m in pairs]);b=np.float32([kp[m.trainIdx].pt for m in pairs])
        m,inliers=cv.estimateAffinePartial2D(a,b,method=cv.RANSAC,ransacReprojThreshold=3)
        if m is None:return {'usable':False,'reason':'NO_MAPPING','index':n}
        keep=inliers.ravel()>0
        zones=set((int(x//320),int(y//180)) for x,y in a[keep])
        if len(zones)<4 or keep.sum()<24:return {'usable':False,'reason':'INSUFFICIENT_COVERAGE','index':n}
        support.append(int(keep.sum()))
        center=np.array([319.5,179.5])
        zoom=np.linalg.norm(m[:,0])
        trends=travel(n) if profile=='shaky' else 0.
        changes.append((m[:,:2]@center+m[:,2]-center)/zoom-[trends,0])
        times.append(n);zooms.append(zoom)
        warp.extend(np.linalg.norm(a[keep]@m[:,:2].T+m[:,2]-b[keep],axis=1))
    pos=np.array(changes);t=np.vander(np.array(times)/60,2)
    fit=np.linalg.lstsq(t,pos,rcond=None)[0];jitter=np.linalg.norm(pos-t@fit,axis=1)
    return dict(usable=True,samples=len(times),minFeatures=min(support),jitterRmsPx=round(float(np.sqrt(np.mean(jitter**2))),3),
        maxJitterPx=round(float(max(jitter)),3),panErrorPx=round(float(np.linalg.norm(fit[0])),3),
        localError95Px=round(float(np.percentile(warp,95)),3),maxZoom=round(float(max(zooms)),4))
if __name__=='__main__':
    action,folder,profile,arg=sys.argv[1:]
    assert profile in ('shaky','steady','black','break')
    print(json.dumps((make if action=='generate' else measure)(Path(folder),profile,arg)))
