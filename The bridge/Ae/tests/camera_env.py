"""Verify isolated imports and decode a lossless image without touching source footage."""
from importlib.metadata import distributions
from pathlib import Path
import sys
import cv2
import numpy as np
import scipy

expected = {"numpy": "2.2.6", "scipy": "1.15.3", "opencv-python-headless": "4.12.0.88"}
installed = {d.name.lower(): d.version for d in distributions()}
assert not (set(installed) - set(expected) - {"pip", "setuptools", "wheel"}), installed
for name, version in expected.items():
    assert installed.get(name) == version, name
for package in (cv2, np, scipy):
    assert Path(package.__file__).resolve().is_relative_to(Path(sys.prefix).resolve())
frame = np.arange(96 * 64, dtype=np.uint8).reshape(64, 96)
ok, encoded = cv2.imencode(".png", frame)
assert ok and np.array_equal(cv2.imdecode(encoded, cv2.IMREAD_GRAYSCALE), frame)
print("Camera imports and PNG decode passed", expected)
