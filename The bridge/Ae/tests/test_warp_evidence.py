"""Numerical checks for measured quality only. Requires the separate camera environment."""
from pathlib import Path
import sys
import unittest
from tempfile import TemporaryDirectory
import cv2 as cv
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from measure_warp import measure,banner


class Evidence(unittest.TestCase):
    def samples(self, directory, before=True, after=False, blank=False):
        rng = np.random.default_rng(147)
        frame = cv.GaussianBlur(rng.integers(0, 255, (256, 352), dtype=np.uint8), (3, 3), 0)
        if blank:
            frame.fill(0)
        times = (np.arange(8) / 8).tolist()
        paths = []
        for phase, moving in enumerate([before, after]):
            for index, _ in enumerate(times):
                x = 5 * (-1) ** index if moving else 0
                y = index % 3 * 3 if moving else 0
                image = frame[8+y:248+y, 16+x:336+x]
                path = Path(directory) / ('sample-%s-%s.png' % (phase, index))
                path.write_bytes(cv.imencode('.png', image)[1].tobytes())
                paths.append(str(path))
        return dict(width=320, height=240, times=times, sources=paths)

    def test_improved_not_native_completion(self):
        with TemporaryDirectory() as directory:
            proof = measure(self.samples(directory))
            self.assertTrue(proof["usable"] and proof["improved"])
            self.assertGreater(proof["before"]["jitterRmsPx"], 4)
            self.assertLess(proof["after"]["jitterRmsPx"], .1)
            self.assertNotIn("analysisVerified", proof)

    def test_no_false_positive_for_unchanged_or_still(self):
        with TemporaryDirectory() as directory:
            self.assertFalse(measure(self.samples(directory, after=True))["improved"])
            proof = measure(self.samples(directory, before=False))
            self.assertFalse(proof["improved"] or proof["baselineMeasurable"])

    def test_analyzing_and_warning_are_not_steady_footage(self):
        for kind,rgb in [('progress',(210,56,15)),('warning',(5,95,225))]:
            with TemporaryDirectory() as directory:
                request=self.samples(directory,before=False)
                image=cv.imdecode(np.frombuffer(Path(request['sources'][-1]).read_bytes(),np.uint8),cv.IMREAD_COLOR)
                self.assertIsNone(banner(image))
                image[96:140,:]=rgb
                cv.putText(image,'Check',(90,120),cv.FONT_HERSHEY_SIMPLEX,.6,(255,255,255),2)
                self.assertEqual(banner(image)['kind'],kind)
                Path(request['sources'][-1]).write_bytes(cv.imencode('.png',image)[1].tobytes())
                result=measure(request)
                self.assertFalse(result['usable'])
                self.assertEqual(result['banners'][0]['kind'],kind)
                image[:]=rgb
                self.assertIsNone(banner(image))

    def test_decline_black_or_mismatched_evidence(self):
        with TemporaryDirectory() as directory:
            request = self.samples(directory, blank=True)
            with self.assertRaisesRegex(ValueError, "NO_REFERENCE_FEATURES"):
                measure(request)
            request["height"] = 239
            with self.assertRaisesRegex(ValueError, "DIMENSION_MISMATCH"):
                measure(request)


if __name__ == '__main__':
    unittest.main()
