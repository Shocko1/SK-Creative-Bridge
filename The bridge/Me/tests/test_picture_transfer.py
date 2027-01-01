"""Deterministic picture-transfer checks. No Adobe session or media files required."""
import importlib.util
from pathlib import Path
from unittest import TestCase, main
from unittest.mock import patch


root = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("picture_workflow", root / "The bridge/Workflows/Dynamic Link/dynamic-link.py")
dl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dl)


def static(value):
    return {"name": "Value", "value": value, "animated": False}


def animated(a, b):
    return {"name": "Value", "animated": True, "samples": [{"at": 0, "value": a}, {"at": 1, "value": b}]}


def component(name, *properties):
    return {"matchName": name, "properties": list(properties)}


def curve(*rows):
    return [{"at": t, "source": src} for t, src in rows]


class PicturePlan(TestCase):
    settings = {"width": 1920, "height": 1080, "fps": 25}
    clip = {"nodeId": "A", "track": 0, "type": "video", "start": 20, "end": 22, "speed": 1, "reversed": False,
            "inPoint": 5, "outPoint": 7, "disabled": False}

    def carry(self, *, components=None, timing=None, **overrides):
        layer, clip = {}, {**self.clip, **overrides}
        if components is not None:
            clip["picture"] = {"schema": 1, "components": components}
        dl.carry_picture(layer, clip, self.settings, timing)
        return layer

    def test_reverse_excludes_out_point_and_reaches_in_on_last_visible_frame(self):
        rows = self.carry(speed=2, reversed=True, outPoint=9)["sourceTimeMap"]
        self.assertEqual(rows, curve((0, 8.92), (1.96, 5), (2, 5)))
        self.assertEqual(self.carry(speed=.5, outPoint=6)["sourceTimeMap"], curve((0, 5), (2, 6)))
        self.assertNotIn("sourceTimeMap", self.carry())
        with self.assertRaisesRegex(ValueError, "SOURCE_TIMING_MISMATCH"):
            self.carry(speed=2)

    def test_custom_ramp_reverse_and_freeze_use_clip_relative_times(self):
        rows = curve((0, 5), (.5, 6.75), (1, 6.75), (1.3, 5.4), (2, 7))
        self.assertEqual(self.carry(timing=rows)["sourceTimeMap"], rows)
        freeze = curve((0, 6), (2, 6))
        self.assertEqual(self.carry(timing=freeze)["sourceTimeMap"], freeze)

    def test_curve_shapes_incomplete_coverage_and_unavailable_source_frames(self):
        for timing in [[], curve((0, 5)), curve((0, 7), (2, 7)), curve((0, 5), (1, 7), (2, 6)),
                       curve((0, 5), (0, 6), (2, 6)), curve((0, 5), (.3, 6), (.1, 6), (2, 6)),
                       curve((.1, 5), (2, 6)), curve((0, 5), (1.95, 6)), curve((0, 4), (2, 7)),
                       curve((0, 6), (2, 7.1)), curve((0, 5), (2, True)), curve((0, float("nan")), (2, 6)),
                       curve((0, 5), (float("inf"), 6)), [{"at": 0, "source": 6}]*4001]:
            with self.subTest(first=timing[:2]), self.assertRaisesRegex(ValueError, "TIME_MAP"):
                self.carry(timing=timing)

    def test_intrinsic_retime_never_becomes_an_effect(self):
        for label in ("AE.ADBE Time Remapping", "ADBE Time Remapping"):
            self.assertNotIn("mappedEffects", self.carry(components=[component(label, static(100))]))
            fx = component(label, animated(100, 50))
            with self.assertRaisesRegex(ValueError, "ANIMATED_RETIME_REQUIRES_TIME_MAP"):
                self.carry(components=[fx])
            rows = curve((0, 5), (1, 6), (2, 6))
            result = self.carry(components=[fx], timing=rows)
            self.assertNotIn("mappedEffects", result)
            self.assertEqual(result["sourceTimeMap"], rows)

    def test_motion_scaling_anchor_animated_opacity_and_effect_order(self):
        motion = component("AE.ADBE Motion", animated([.1, .5], [.5, .25]), animated(70, 90), static(54),
                           static(False), static(30), static([.3, .7]))
        opacity = component("AE.ADBE Opacity", animated(10, 60), static(18), static(0))
        first = component("AE.ADBE Gaussian Blur 2", animated(2, 14))
        second = component("AE.ADBE Tint", static([.2, .3, .4]))
        result = self.carry(components=[motion, opacity, first, second])
        self.assertEqual([e["matchName"] for e in result["mappedEffects"]], ["ADBE Gaussian Blur 2", "ADBE Tint"])
        self.assertEqual(result["mappedEffects"][0]["controls"][0]["frames"], first["properties"][0]["samples"])
        self.assertEqual(result["anchorFraction"], [{"at": 0, "value": [.3, .7]}])
        self.assertEqual([v["value"] for v in result["animation"]["position"]], [[192, 540], [960, 270]])
        self.assertEqual([v["value"] for v in result["animation"]["scale"]], [[54, 70], [54, 90]])
        self.assertEqual([v["value"] for v in result["animation"]["opacity"]], [10, 60])
        self.assertNotIn("animation", self.carry(components=[component("AE.ADBE Opacity", static(40))]))
        with self.assertRaisesRegex(ValueError, "NO_MATCHING_AE_EFFECT"):
            self.carry(components=[component("unmapped", static(2))])

    def test_map_id_must_identify_a_selected_video_and_the_mode_must_author_it(self):
        good = {"A": curve((0, 5), (2, 5))}
        self.assertEqual(dl.timing_selection({"mode": "append", "timingByNode": good}, [self.clip]), good)
        for wrong in [None, [], {}, "A", {"A": None}, {"typo": good["A"]}, {"A": []}]:
            with self.subTest(wrong=wrong), self.assertRaisesRegex(ValueError, "TIME_MAP"):
                dl.timing_selection({"mode": "footage", "timingByNode": wrong}, [self.clip])
        with self.assertRaisesRegex(ValueError, "EXISTING_COMP_CANNOT_RETIME_SOURCES"):
            dl.timing_selection({"mode": "existing", "timingByNode": good}, [self.clip])

    def prepare(self, request, *, picture=None):
        folder = root.parent
        base = {"operationId": "picture-test", "picturePlacement": "replace", "mode": "footage", "nodeIds": ["A"],
                "target": {"projectPath": str(folder / "P.prproj"), "sequenceId": "S"},
                "compName": "Shot", "aepPath": str(folder / "P.aep")}
        sources = {node: {**self.clip, "nodeId": node, "track": i, "sourcePath": str(folder / (node + ".mov"))}
                   for i, node in enumerate(request.get("nodeIds", ["A"]))}

        def pr(endpoint, payload=None):
            if endpoint == "/health":
                return dict(status="success", appVersion="27.1")
            if endpoint == "/state":
                return dict(status="success", state={"status": "success", "project": {
                    "path": base["target"]["projectPath"], "dirty": False, "documentId": "doc"},
                    "activeSequence": {"sequenceID": "S", "timebaseTicks": 10160640000, "width": 1920, "height": 1080,
                                       "pixelAspect": "1", "videoTrackCount": 4}})
            if endpoint == "/project":
                return dict(status="success", revision="tree")
            if endpoint == "/timeline":
                return dict(status="success", items=list(sources.values()), nextOffset=None, revision="timeline")
            self.assertEqual(endpoint, "/timeline-items")
            if payload["action"] == "inspect":
                return dict(status="success", items=[dict(sources[node]) for node in payload["nodeIds"]], revision="timeline")
            self.assertTrue(payload["carryPicture"])
            return dict(status="success", picture=picture, external=dict(opacity=100, blend=18),
                        source=sources[payload["replacementNodeId"]], timelineRevision="timeline",
                        linkedAudio=[], previewRevision="preview")

        def ae(action, version):
            self.assertEqual((action, version), ("state", "27"))
            return dict(status="success", appVersion="27", readiness="emptyProject")

        with patch.object(dl, "project_file", side_effect=lambda name, *_: Path(name)), \
             patch.object(dl, "file_hash", return_value="hash"), patch.object(dl, "source_stamps", return_value={}), \
             patch.object(Path, "resolve", lambda p, **kwargs: p), patch.object(Path, "is_file", return_value=True), \
             patch.object(Path, "exists", return_value=False):
            return dl.prepare({**base, **request}, pr, ae)

    def test_multi_replace_routes_only_the_intended_shot_curve(self):
        rows = curve((0, 6), (2, 6))
        many = self.prepare({"nodeIds": ["A", "B"], "timingByNode": {"B": rows}})
        a, b = many["groups"]
        self.assertNotIn("timingByNode", a["request"])
        self.assertNotIn("sourceTimeMap", a["authorPlan"]["layers"][0])
        self.assertEqual(b["request"]["timingByNode"], {"B": rows})
        self.assertEqual(b["authorPlan"]["layers"][0]["sourceTimeMap"], rows)
        self.assertFalse(b["authorPlan"]["layers"][0]["audioEnabled"])

    def test_overlay_cannot_composite_animated_opacity_above_original_twice(self):
        opacity = component("AE.ADBE Opacity", animated(22, 90), static(18), static(0))
        picture = {"schema": 1, "components": [opacity]}
        with self.assertRaisesRegex(ValueError, "OVERLAY_WOULD_CHANGE_COMPOSITING"):
            self.prepare({"picturePlacement": "overlay", "videoTrack": 2}, picture=picture)
        replacement = self.prepare({}, picture=picture)
        self.assertEqual(replacement["authorPlan"]["layers"][0]["animation"]["opacity"], opacity["properties"][0]["samples"])


if __name__ == "__main__":
    main()
