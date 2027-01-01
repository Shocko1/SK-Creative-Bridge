"""Measure paired before/after PNGs. Independent quality evidence, never native tracker state."""
from pathlib import Path
import hashlib
import json
import struct
import sys
import cv2 as cv
import numpy as np

cv.setNumThreads(2)


def banner(image):
    """Conservative cue only. Native warning bars span the frame and have a centered white text line."""
    height,width=image.shape[:2]
    if width<120 or height<60:
        return None
    # Thin uniformly across X. Keep row boundaries at the native resolution.
    b,g,r=cv.split(image[:,::max(1,width//640),:].astype(np.int16))
    white=(b>208)&(g>208)&(r>208)
    patterns=[("progress",(b>105)&(b-r>64)&(b-g>44)&(r<150)),
              ("warning",(r>120)&(r-b>65)&(g-b>14)&(b<135)),
              ("warning",(r>125)&(r-b>60)&(r-g>65))]
    for kind,mask in patterns:
        share=mask.mean(axis=1)
        runs=np.flatnonzero(np.diff(np.r_[False,share>=.66,False].astype(np.int8)))
        for lo,hi in runs.reshape(-1,2):
            span=hi-lo
            if not 10<=span<=height*.48 or not height*.24<=(lo+hi)/2<=height*.72:
                continue
            if not lo or hi>=height or max(share[lo-1],share[hi])>.50:
                continue
            if share[lo:hi].mean()<.77 or white[lo:hi].mean()<.001:
                continue
            side=mask.shape[1]//10
            if min(mask[lo:hi,:side].mean(),mask[lo:hi,-side:].mean())<.72:
                continue
            return dict(kind=kind,top=int(lo),bottom=int(hi),coverage=round(float(share[lo:hi].mean()),4))
    return None


def inspect_banners(paths,w,h):
    observations=[]
    for i,p in enumerate(paths):
        raw=Path(p).read_bytes()
        if raw[:8]!=b"\x89PNG\r\n\x1a\n" or len(raw)>64*1024*1024 or struct.unpack(">II",raw[16:24])!=(w,h) or w*h>35000000:
            raise ValueError("DIMENSION_MISMATCH")
        frame=cv.imdecode(np.frombuffer(raw,np.uint8),cv.IMREAD_COLOR)
        if frame is None:
            raise ValueError("INVALID_PREVIEW_FRAME")
        result=banner(frame)
        if result:
            observations.append(dict(frame=i,**result))
    return observations


def pixels(path, width, height, hashes):
    path = Path(path)
    if path.suffix.lower() != ".png" or path.stat().st_size > 64 * 1024 * 1024:
        raise ValueError("INVALID_SAMPLE")
    data = path.read_bytes()
    if (data[:8] != b"\x89PNG\r\n\x1a\n" or struct.unpack(">II", data[16:24]) != (width, height)
            or width * height > 35000000):
        raise ValueError("DIMENSION_MISMATCH")
    hashes.update(hashlib.sha256(data).digest())
    frame = cv.imdecode(np.frombuffer(data, np.uint8), cv.IMREAD_GRAYSCALE)
    if frame is None or frame.shape != (height, width):
        raise ValueError("BAD_SAMPLE")
    return frame


def affine(detector, reference, current, size):
    keys, descriptors = detector.detectAndCompute(current, None)
    if descriptors is None or len(descriptors) < 2:
        raise ValueError("WEAK_FRAME")
    points, ref = reference
    matches = [pair[0] for pair in cv.BFMatcher().knnMatch(ref, descriptors, k=2)
               if len(pair) == 2 and pair[0].distance < 0.70 * pair[1].distance]
    if len(matches) < 24:
        raise ValueError("WEAK_MATCH")
    x = np.float32([points[m.queryIdx].pt for m in matches])
    y = np.float32([keys[m.trainIdx].pt for m in matches])
    m, mask = cv.estimateAffinePartial2D(x, y, method=cv.RANSAC, ransacReprojThreshold=3.0)
    if m is None or mask.sum() < 20 or mask.mean() < .5:
        raise ValueError("WEAK_MAPPING")
    kept = mask.ravel() != 0
    quadrants = set(map(tuple, x[kept] >= size * .5))
    if len(quadrants) < 4:
        raise ValueError("POOR_COVERAGE")
    center = (size - 1) * .5
    zoom = np.linalg.norm(m[:, 0])
    if not .2 <= zoom <= 5:
        raise ValueError("UNUSABLE_SCALE")
    movement = (m[:, :2] @ center + m[:, 2] - center) / zoom
    residual = np.linalg.norm(x[kept] @ m[:, :2].T + m[:, 2] - y[kept], axis=1)
    return movement, zoom, float(np.percentile(residual, 95)), int(kept.sum())


def measure(data):
    times, paths = data["times"], data["sources"]
    width, height = data["width"], data["height"]
    detector = cv.SIFT_create(nfeatures=1200)
    hashes = hashlib.sha256()
    if len(paths) != 2 * len(times) or len(times) < 6 or min(np.diff(times)) <= 0:
        raise ValueError("UNPAIRED_SAMPLES")
    warnings=inspect_banners(paths[len(times):],width,height)
    if warnings:
        return dict(samples=len(times),usable=False,improved=False,banners=warnings,
                    reason='WARP_WARNING_BANNER' if any(row['kind']=='warning' for row in warnings) else 'WARP_PROGRESS_BANNER')
    size = np.array((width, height))
    reference, traces = None, []
    for path in paths:
        image = pixels(path, width, height, hashes)
        if reference is None:
            reference = detector.detectAndCompute(image, None)
            if reference[1] is None:
                raise ValueError("NO_REFERENCE_FEATURES")
        traces.append(affine(detector, reference, image, size))
    t = (np.array(times) - times[0]) / (times[-1] - times[0])
    design = np.vander(t, 2)

    def summary(rows):
        points = np.array([v[0] for v in rows])
        line = np.linalg.lstsq(design, points, rcond=None)[0]
        jitter = np.linalg.norm(points - design @ line, axis=1)
        return dict(jitterRmsPx=float(np.sqrt(np.mean(jitter**2))),
                    driftPx=line[0].tolist(), maxZoom=max(v[1] for v in rows),
                    localError95Px=max(v[2] for v in rows), minInliers=min(v[3] for v in rows))

    before, after = summary(traces[:len(times)]), summary(traces[len(times):])
    pan_error = float(np.linalg.norm(np.subtract(before["driftPx"], after["driftPx"])))
    reliable = before["jitterRmsPx"] > .6
    passed = bool(reliable and after["jitterRmsPx"] <= before["jitterRmsPx"] * data.get("maxJitterRatio", .65)
                  and after["localError95Px"] <= data.get("maxErrorPx", 1.5)
                  and after["maxZoom"] <= data.get("maxZoom", 1.15)
                  and pan_error <= max(4., .015 * width))
    return dict(samples=len(times), usable=True, inputSha256=hashes.hexdigest(), before=before,
                after=after, improved=passed, panErrorPx=pan_error, baselineMeasurable=bool(reliable))


if __name__ == "__main__":
    request = json.load(sys.stdin)
    try:
        if request.get('mode')=='banners':
            result={'banners':inspect_banners(request['sources'],request['width'],request['height'])}
        else:
            result = measure(request)
    except (ValueError, cv.error, OSError, struct.error) as error:
        result = dict(samples=len(request.get("times",[])), usable=False, improved=False,
                      reason=str(error) if type(error) is ValueError else "UNREADABLE_SAMPLE")
    print(json.dumps(result, allow_nan=False))
