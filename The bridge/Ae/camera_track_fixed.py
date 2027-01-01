"""Fit an editable After Effects camera to a calibrated fixed-lens shot."""
import argparse
import json
import math
from pathlib import Path

try:
    import cv2
    import numpy as np
except ImportError as error:
    raise SystemExit("Run this tool with cameraPython from Tools/tools.json after setup-camera.ps1") from error


MIN_POINTS = 30
MAX_FRAMES = 600
MAX_PIXEL_ERROR = 2.0
MAX_QUARTILE_ERROR = 3.0
FLOW_OPTIONS = dict(winSize=(21, 21), maxLevel=3, criteria=(3, 35, 0.01))


def load_tracks(path):
    video = cv2.VideoCapture(str(path))
    try:
        fps = video.get(cv2.CAP_PROP_FPS)
        valid, image = video.read()
        if not valid or not math.isfinite(fps) or not 1 <= fps <= 120:
            raise ValueError("Unreadable footage or unsupported frame rate")
        height, width = image.shape[:2]
        if not 16 <= width <= 7680 or not 16 <= height <= 4320:
            raise ValueError("Unsupported footage resolution")
        previous = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        corners = cv2.goodFeaturesToTrack(previous, 2000, 0.01, 7)
        if corners is None or len(corners) < MIN_POINTS:
            raise ValueError("Too few trackable features")
        tracks = [corners[:, 0, :]]
        survivors = np.arange(len(corners))
        first_timestamp = video.get(cv2.CAP_PROP_POS_MSEC)
        if not math.isfinite(first_timestamp):
            raise ValueError("Footage timestamps are unavailable")
        frame_ms = 1000 / fps
        while True:
            valid, image = video.read()
            if not valid:
                break
            if len(tracks) >= MAX_FRAMES:
                raise ValueError("Trim the shot to 600 frames or fewer")
            if image.shape[:2] != (height, width):
                raise ValueError("Footage dimensions changed")
            timestamp = video.get(cv2.CAP_PROP_POS_MSEC)
            if not math.isfinite(timestamp) or abs(timestamp - first_timestamp - len(tracks) * frame_ms) > 0.25 * frame_ms:
                raise ValueError("Use footage with a constant frame rate")
            current = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
            forward, found, _ = cv2.calcOpticalFlowPyrLK(previous, current, corners, None, **FLOW_OPTIONS)
            reverse, found_reverse, _ = cv2.calcOpticalFlowPyrLK(current, previous, forward, None, **FLOW_OPTIONS)
            keep = (found[:, 0] > 0) & (found_reverse[:, 0] > 0)
            keep &= np.linalg.norm(reverse[:, 0, :] - corners[:, 0, :], axis=1) <= 0.75
            keep &= (forward[:, 0, 0] >= 3) & (forward[:, 0, 0] < width - 3)
            keep &= (forward[:, 0, 1] >= 3) & (forward[:, 0, 1] < height - 3)
            survivors = survivors[keep]
            corners = forward[keep].copy()
            if len(corners) < MIN_POINTS:
                raise ValueError("Too few consistent tracks across the shot")
            full = np.empty_like(tracks[0])
            full[survivors] = corners[:, 0, :]
            tracks.append(full)
            previous = current
        if len(tracks) < 8:
            raise ValueError("At least eight frames are needed")
        return fps, width, height, np.asarray(tracks)[:, survivors, :].astype(np.float64)
    finally:
        video.release()


def initialize_scene(tracks, intrinsic):
    first = tracks[0]
    best = None
    for end_index in sorted({len(tracks) // 2, 3 * len(tracks) // 4, len(tracks) - 1}):
        last = tracks[end_index]
        essential, robust = cv2.findEssentialMat(first, last, intrinsic, cv2.RANSAC, 0.999, 1.0)
        if essential is None or essential.shape != (3, 3) or robust is None:
            continue
        count, rotation, translation, chirality = cv2.recoverPose(essential, first, last, intrinsic, mask=robust)
        if count < MIN_POINTS:
            continue
        keep = chirality[:, 0] != 0
        start_rays = cv2.undistortPoints(first[keep, None, :], intrinsic, None)[:, 0, :]
        end_rays = cv2.undistortPoints(last[keep, None, :], intrinsic, None)[:, 0, :]
        start_3d = np.column_stack((start_rays, np.ones(count)))
        end_3d = np.column_stack((end_rays, np.ones(count))) @ rotation
        angle = np.arccos(np.clip(np.sum(start_3d * end_3d, axis=1) /
                                  (np.linalg.norm(start_3d, axis=1) * np.linalg.norm(end_3d, axis=1)), -1, 1))
        if np.median(angle) < np.deg2rad(1.0):
            continue
        if best is None or count > best[0]:
            best = count, keep, rotation, translation, last

    if best is None:
        raise ValueError("No reliable parallax solution. Use a static scene with camera translation")
    _, keep, rotation, translation, last = best
    start_projection = intrinsic @ np.column_stack((np.eye(3), np.zeros(3)))
    end_projection = intrinsic @ np.column_stack((rotation, translation))
    homogeneous = cv2.triangulatePoints(start_projection, end_projection, first[keep].T, last[keep].T)
    world = (homogeneous[:3] / homogeneous[3]).T
    if not np.all(np.isfinite(world)):
        raise ValueError("Nonfinite scene reconstruction")
    return world, tracks[:, keep]


def fit_poses(scene, tracks, intrinsic):
    result = []
    for pixels in tracks:
        valid, rotation, translation, inliers = cv2.solvePnPRansac(
            scene, pixels, intrinsic, None, iterationsCount=200, reprojectionError=MAX_PIXEL_ERROR,
            confidence=0.999, flags=cv2.SOLVEPNP_EPNP,
        )
        if not valid or inliers is None or len(inliers) < max(18, len(scene) // 2):
            raise ValueError(f"Camera pose lacked consensus at frame {len(result)}")
        indexes = inliers[:, 0]
        rotation, translation = cv2.solvePnPRefineLM(scene[indexes], pixels[indexes], intrinsic, None,
                                                     rotation, translation)
        reprojected = cv2.projectPoints(scene, rotation, translation, intrinsic, None)[0][:, 0, :]
        residual = np.linalg.norm(reprojected - pixels, axis=1)
        if np.quantile(residual, 0.75) > MAX_QUARTILE_ERROR:
            raise ValueError(f"High reprojection error at frame {len(result)}")
        world_to_camera = cv2.Rodrigues(rotation)[0]
        center = (-world_to_camera.T @ translation)[:, 0]
        if np.count_nonzero(((scene - center) @ world_to_camera.T)[:, 2] <= 0) > len(scene) // 10:
            raise ValueError(f"Camera pose reconstructed the scene behind the camera at frame {len(result)}")
        result.append((center, world_to_camera, float(np.median(residual))))
    return result


def ae_camera(width, height, fps, focal, poses):
    # Both cameras start with x right, y down and z forward. Monocular scale is arbitrary.
    origin = np.array([width / 2, height / 2, -focal])
    keys = {"position": [], "pointOfInterest": [], "rotation": []}
    for index, (center, matrix, _) in enumerate(poses):
        camera_center = origin + center * 100
        camera_forward = matrix[2]
        zero_roll_right = np.cross([0, 1, 0], camera_forward)
        length = np.linalg.norm(zero_roll_right)
        if length < 0.1:
            raise ValueError("The two-node AE camera is too close to a vertical view")
        zero_roll_right /= length
        zero_roll_down = np.cross(camera_forward, zero_roll_right)
        roll = math.degrees(math.atan2(np.dot(matrix[0], zero_roll_down), np.dot(matrix[0], zero_roll_right)))
        if keys["rotation"]:
            previous = keys["rotation"][-1]["value"]
            roll = previous + (roll - previous + 180) % 360 - 180
        keys["position"].append({"at": index / fps, "value": camera_center.tolist()})
        keys["pointOfInterest"].append({"at": index / fps, "value": (camera_center + focal * camera_forward).tolist()})
        keys["rotation"].append({"at": index / fps, "value": roll})
    return {
        "kind": "camera", "name": "Tracked fixed-lens camera", "start": 0, "end": len(poses) / fps,
        "position": keys["position"][0]["value"], "pointOfInterest": keys["pointOfInterest"][0]["value"],
        "zoom": focal, "animation": keys,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("footage", type=Path)
    parser.add_argument("--focal-px", type=float, required=True, help="Calibrated focal length in source-image pixels")
    args = parser.parse_args()
    if not math.isfinite(args.focal_px) or not 1 <= args.focal_px <= 500000:
        parser.error("Calibrated focal length is out of range")
    try:
        source = args.footage.resolve(strict=True)
        fps, width, height, tracks = load_tracks(source)
        focal = args.focal_px
        intrinsic = np.array([[focal, 0, width / 2], [0, focal, height / 2], [0, 0, 1]])
        scene, image_tracks = initialize_scene(tracks, intrinsic)
        poses = fit_poses(scene, image_tracks, intrinsic)
        print(json.dumps({
            "width": width, "height": height, "fps": fps, "frameCount": len(poses), "trackedPoints": len(scene),
            "medianReprojectionErrorPixels": float(np.median([error for _, _, error in poses])),
            "sourcePath": str(source), "layer": ae_camera(width, height, fps, focal, poses),
        }, allow_nan=False))
    except (ValueError, OSError, cv2.error) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
