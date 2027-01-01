"""Local presentation-timestamped feature tracks shared by the two AE motion analyses."""
from __future__ import annotations
import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path
from dataclasses import dataclass
from fractions import Fraction

import cv2
import numpy as np

cv2.setNumThreads(2)
BASE = Path(__file__).resolve().parents[2]
HIDE = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def require(value, code):
    if not value:
        raise ValueError(code)


def fingerprint(file):
    with open(file,"rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()


def tool(name, root=BASE):
    paths = json.loads((root/"Tools"/"tools.json").read_text(encoding="utf-8-sig"))
    loc = Path(root, paths[name])
    require(loc.is_absolute() and loc.is_file() and ".." not in loc.parts and loc.is_relative_to(root), "REGISTERED_TOOL_REQUIRED")
    return str(loc)


def parse_video(path, first=0, count=None, root=BASE):
    require(path.is_file() and path.suffix.lower() in (".mp4",".mov",".mxf",".webm",".mkv",".avi",".m4v"), "LOCAL_VIDEO_REQUIRED")
    command=[tool("ffprobe",root),"-v","error","-protocol_whitelist","file,pipe","-select_streams","v:0",
             "-show_entries","stream=width,height,avg_frame_rate,sample_aspect_ratio:stream_side_data=rotation:frame=best_effort_timestamp_time,duration_time,pkt_duration_time",
             "-of","json",str(path)]
    meta=json.loads(subprocess.check_output(command,creationflags=HIDE,timeout=240))
    require(meta.get("streams"),"NO_VIDEO_STREAM")
    stream=meta["streams"][0]
    require(stream.get('sample_aspect_ratio') in (None,'N/A','1:1'),"SQUARE_PIXELS_REQUIRED")
    require(not any(item.get("rotation",0) for item in stream.get("side_data_list",[])), "ROTATED_MEDIA_REQUIRES_NORMALIZATION")
    frames=meta["frames"]
    require(0<=first<len(frames) and (count is None or 3<=count<=len(frames)-first),"INVALID_SHOT_BOUNDS")
    take=frames[first:first+count if count else None]
    ts=np.array([float(v.get("best_effort_timestamp_time","nan")) for v in take])
    require(len(ts)>=3 and np.isfinite(ts).all() and np.all(np.diff(ts)>0),"INVALID_PRESENTATION_TIMES")
    last=float(take[-1].get("duration_time",take[-1].get("pkt_duration_time",np.median(np.diff(ts)))))
    fps=1/np.median(np.diff(ts))
    if stream.get("avg_frame_rate") not in (None,"0/0"):
        average=float(Fraction(stream["avg_frame_rate"]))
        if abs(average/fps-1)<0.001:
            fps=average
    require(1<=fps<=120 and last>0,"UNSUPPORTED_FRAME_TIMING")
    return int(stream["width"]),int(stream["height"]),float(fps),ts,last


def decode(path,width,height,first,count,root):
    launch=[tool("ffmpeg",root),"-v","error","-xerror","-nostdin","-threads","2","-protocol_whitelist","file,pipe",
            "-noautorotate","-i",str(path),"-map","0:v:0","-an","-sn","-dn","-vf",f"trim=start_frame={first}:end_frame={first+count}",
            "-fps_mode","passthrough","-pix_fmt","gray","-threads","1","-f","rawvideo","pipe:1"]
    # A deliberately short read (cut, black frame) closes this pipe early.
    # Keep decoder shutdown noise away from the solver's machine-readable failure.
    # Truncated and nonzero decoder exits are checked independently below.
    proc=subprocess.Popen(launch,creationflags=HIDE,stdout=subprocess.PIPE,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for _ in range(count):
            data=proc.stdout.read(width*height)
            require(len(data)==width*height,"INCOMPLETE_FRAME_DECODE")
            yield np.frombuffer(data,dtype=np.uint8).reshape((height,width))
        require(not proc.stdout.read(1) and proc.wait(10)==0,"DECODER_FRAME_MISMATCH")
    finally:
        proc.stdout.close()
        if proc.poll() is None:
            proc.terminate()
            proc.wait(10)


@dataclass
class Shot:
    size: tuple
    times: np.ndarray
    end: float
    fps: float
    frames: list
    holdout: set
    reference: np.ndarray | None=None

    def common(self,indices,held=False):
        ids=sorted(i for i in set.intersection(*(set(self.frames[k]) for k in indices)) if (i in self.holdout)==held)
        rows=np.asarray([[self.frames[k][i] for i in ids] for k in indices],dtype=np.float64).reshape((len(indices),len(ids),2))
        return np.array(ids,dtype=int),rows

    def info(self):
        return dict(width=self.size[0],height=self.size[1],fps=self.fps,frameCount=len(self.times),
                    pixelAspect=1,startPTS=float(self.times[0]),duration=self.end,
                    presentationTimes=(self.times-self.times[0]).tolist(),holdoutTracks=len(self.holdout))

    def coverage(self,points):
        if len(points)<3:
            return 0.0
        return cv2.contourArea(cv2.convexHull(np.float32(points)))/math.prod(self.size)


def split_cell(x,y,size):
    return (int(5*x/size[0]),int(4*y/size[1]))


def extend_tracks(img,active,count,held,size,counts):
    # Assign holdout at first sight, before a geometric model sees any correspondence.
    h,w=img.shape
    mask=np.full_like(img,255)
    occupancy={}
    for point in active.values():
        cell=split_cell(*point,size)
        occupancy[cell]=occupancy.get(cell,0)+1
        cv2.circle(mask,tuple(np.round(point).astype(int)),7,0,-1)
    for row in range(4):
        for col in range(5):
            cell=(col,row)
            need=18-occupancy.get(cell,0)
            if need<=0:
                continue
            a,b=col*w//5,(col+1)*w//5
            c,d=row*h//4,(row+1)*h//4
            pts=cv2.goodFeaturesToTrack(img[c:d,a:b],need,0.015,7,mask=mask[c:d,a:b],blockSize=5)
            if pts is None:
                continue
            for pt in pts[:,0,:]:
                count+=1
                counts[cell]=counts.get(cell,0)+1
                if counts[cell]%5==2:
                    held.add(count)
                active[count]=pt+[a,c]
    return count


def track(images,size,times,fps,tail):
    held=set()
    all_frames=[]
    previous=None
    reference=None
    counts={}
    count=0
    opts=dict(winSize=(21,21),maxLevel=3,criteria=(cv2.TERM_CRITERIA_EPS|cv2.TERM_CRITERIA_COUNT,30,0.01))
    for n,img in enumerate(images):
        active={}
        if n==0:
            reference=img.copy()
        else:
            old=all_frames[-1]
            ids=list(old)
            a=np.float32(list(old.values())).reshape(-1,1,2)
            b,ok,err=cv2.calcOpticalFlowPyrLK(previous,img,a,None,**opts)
            c,back,_=cv2.calcOpticalFlowPyrLK(img,previous,b,None,**opts)
            keep=(ok.ravel()==1)&(back.ravel()==1)&(np.linalg.norm(a[:,0]-c[:,0],axis=1)<1.25)&(err.ravel()<22)
            keep&=np.all((b[:,0]>2)&(b[:,0]<np.array(size)-2),axis=1)
            for i in np.flatnonzero(keep):
                active[ids[i]]=b[i,0].copy()
            require(len(active)>=max(18,int(0.28*len(old))),f"CUT_OR_TRACK_LOSS_AT_FRAME_{n}")
        if not n or len(active)<235 or n%12==0:
            count=extend_tracks(img,active,count,held,size,counts)
        require(len(active)>=24,"INSUFFICIENT_TEXTURE")
        all_frames.append(active)
        previous=img
    require(len(all_frames)==len(times),"DECODE_COUNT_CHANGED")
    return Shot(size,np.array(times),float(times[-1]-times[0]+tail),float(fps),all_frames,held,reference)


def source(path,first=0,count=None,root=BASE):
    sig=fingerprint(path)
    w,h,fps,times,tail=parse_video(path,first,count,root)
    frames=decode(path,w,h,first,len(times),root)
    try:
        shot=track(frames,(w,h),times,fps,tail)
    finally:
        frames.close()
    require(fingerprint(path)==sig,"SOURCE_CHANGED_DURING_TRACKING")
    return shot,sig


def stats(values,size):
    v=np.asarray(values,float)
    require(v.size and np.isfinite(v).all(),"MISSING_VALIDATION_POINTS")
    upper=float(np.percentile(v,95))
    return dict(samples=len(v),medianPx=float(np.median(v)),p95Px=upper,maxPx=float(np.max(v)),
                p95WidthPercent=100*upper/size[0],p95HeightPercent=100*upper/size[1])


def write_result(result,args,path,sig):
    result.update(sourcePath=str(path),sourceSha256=sig)
    content=json.dumps(result,ensure_ascii=False,allow_nan=False,separators=(",",":"))
    if args.output:
        require(args.output.suffix.lower()==".json","JSON_OUTPUT_REQUIRED")
        with args.output.open("x",encoding="utf-8") as out:
            out.write(content)
        print(json.dumps({"status":"success","mode":result["mode"],"frameCount":result["frameCount"],
                          "sha256":fingerprint(args.output),"quality":result.get("quality")},allow_nan=False))
    else:
        print(content)

def common_flags(parser):
    parser.add_argument("footage",type=Path)
    parser.add_argument("--first",type=int,default=0)
    parser.add_argument("--frames",type=int)
    parser.add_argument("--output",type=Path)
    return parser
