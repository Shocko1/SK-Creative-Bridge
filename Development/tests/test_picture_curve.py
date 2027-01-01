"""Frame-domain regression tests for the editable Dynamic Link time map."""
import unittest, runpy, math
from pathlib import Path
module=runpy.run_path(str(Path(__file__).resolve().parents[2]/"The bridge"/"Workflows"/"Dynamic Link"/"dynamic-link.py"))
def make(mode, fps=30, duration=2, **options):
    return module["picture_curve"]({"mode":mode,"audio":"keep",**options},
      {"inPoint":1,"outPoint":1+duration,"start":42,"end":42+duration},fps)
class Curves(unittest.TestCase):
    def test_frame_clock(self):
        for fps in (24,30,30000/1001,60):
            for frames in (1,3,31,60,120,7200):
                d=frames/fps
                for rate,end in ((0,2),(2,0),(.2,.9),(1,1)):
                    keys=make("ramp",fps,d,rate=rate,endRate=end)
                    for a,b in zip(keys,keys[1:]):
                        self.assertAlmostEqual(a["at"]*fps,round(a["at"]*fps))
                        self.assertGreater(b["at"],a["at"])
                        if (b["at"]-a["at"])*fps>1.0001:
                            t=(a["at"]+b["at"])/2
                            self.assertLessEqual(abs((a["source"]+b["source"])/2-1-t*(rate+(end-rate)*t/(2*d)))*fps,.031251)
                    self.assertAlmostEqual(keys[-1]["at"],d)
    def test_rational_frames(self):
        self.assertAlmostEqual(make("reverse",30000/1001,1001/30000*30)[0]["source"],1+29*1001/30000)
        self.assertAlmostEqual(make("reverse")[-1]["source"],1)
        self.assertEqual(len(make("reverse",30,1/30)),2)
    def test_hold_and_speed(self):
        self.assertEqual(make("freeze",sourceTicks="317520000000"),[{"at":0,"source":1.25},{"at":2,"source":1.25}])
        self.assertEqual(make("speed",rate=.5)[-1]["source"],2)
    def test_invalid_input(self):
        for mode,opts in (("speed",dict(rate=float("nan"))),("speed",dict(rate=2)),("reverse",dict(rate=2)),("freeze",dict(sourceTicks="762048000000")),("freeze",{}),("ramp",dict(rate=.1)),("speed",dict(audio="stretch")),("speed",dict(duration=.101)),("reverse",dict(rate=True)),("ramp",dict(rate=1,endRate=1,other="extra"))):
            with self.assertRaises(ValueError): make(mode,**opts)
    def test_explicit_target(self):
        with self.assertRaisesRegex(ValueError,"NOT_SELECTED"):
            module["timing_selection"]({"retimeByNode":{"b":{}},"mode":"footage"},[{"nodeId":"a"}],30)
        with self.assertRaisesRegex(ValueError,"CONFLICT"):
            module["timing_selection"]({"retimeByNode":{"a":{}},"mode":"existing"},[{"nodeId":"a"}],30)
if __name__=="__main__":unittest.main()
