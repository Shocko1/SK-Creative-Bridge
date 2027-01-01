"""Deterministic transport and disk faults for the Dynamic Link coordinator."""
import importlib.util
import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


root = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("workflow", root / "The bridge/Workflows/Dynamic Link/dynamic-link.py")
workflow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(workflow)


class Transfer(unittest.TestCase):
    def test_explicit_save_must_bridge_old_bytes_to_current_target(self):
        snapshot = dict(request=dict(operationId="test", target=dict(sequenceId="seq", projectPath="A")), prDocumentId="doc")
        evidence = dict(treeRevision="tree", after=dict(sha256="old"))
        saved = dict(documentId="doc", treeRevision="tree", revisionCaptured=True,
                     before=dict(sha256="old"), after=dict(sha256="new"))
        result = dict(ok=True, documentId="doc", activeSequenceId="seq", saveEvidence=saved)
        request = dict(action="save", projectPath="A", documentId="doc", captureRevision=True, operationId="test-confirm-current")
        record = dict(status="complete", kind="project-save", request=request, result=result)
        self.assertEqual(workflow.confirmed_save(record, snapshot, "current", evidence, "new")["before"], "old")
        for obj, key, bad in [(saved["before"], "sha256", "other"), (saved["after"], "sha256", "other"),
                              (result, "activeSequenceId", "other"), (saved,"treeRevision","changed"),
                              (saved,"revisionCaptured",False), (record,"status","partial"),
                              (request,"projectPath","wrong"), (request,"operationId","test-confirm-stale")]:
            with patch.dict(obj, {key:bad}), self.assertRaisesRegex(ValueError, "CONFIRMATION_RECEIPT_MISMATCH"):
                workflow.confirmed_save(record, snapshot, "current", evidence, "new")

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        local = patch.dict(os.environ, LOCALAPPDATA=str(self.base.resolve()))
        local.start()
        self.addCleanup(local.stop)
        # Isolate both the toolbox and user index, even if the test runner
        # redirects TEMP to the staging tree. These fixtures use no live tools.
        box = self.base / "toolbox"
        (box / "Tools").mkdir(parents=True)
        (box / "Tools/tools.json").write_text('{"node":"fixture-only.exe"}', encoding="utf-8")
        toolbox = patch.object(workflow, "TOOLBOX", box)
        toolbox.start()
        self.addCleanup(toolbox.stop)
        bridge = patch.object(workflow, "BRIDGE", self.base / "bridge")
        bridge.start()
        self.addCleanup(bridge.stop)
        self.prproj = self.base / "edit.prproj"
        self.prproj.write_bytes(b"original")
        self.aep = self.base / "view.aep"
        self.aep.write_bytes(b"ae-project")
        footage = self.base / "media.mp4"
        footage.write_bytes(b"fixture")
        self.request = {"operationId": "test", "mode": "existing", "compId": 22, "aepPath": str(self.aep),
                        "picturePlacement": "replace", "target": {"projectPath": str(self.prproj), "sequenceId": "seq"},
                        "nodeIds": ["A"]}
        self.clip = {"type": "video", "nodeId": "A", "start": 0, "end": 6, "track": 0,
                     "inPoint": 2, "outPoint": 8, "speed": 1, "reversed": False,
                     "sourcePath": str(footage), "disabled": False, "components": ["AE.ADBE Motion"]}
        self.clips = {"A": self.clip}
        self.dirty = False
        self.ae_dirty = False
        self.ae_revision = 1
        self.comps = [dict(id=22, name="linked", width=1920, height=1080, fps=25, duration=6)]
        self.placements = self.imports = 0
        self.fault = None

    def ae(self, kind, payload=None, version=None):
        if kind == "state":
            return dict(status="success", readiness="projectOpen", projectPath=str(self.aep),
                        revision=self.ae_revision, appVersion="27.0", dirty=self.ae_dirty)
        if payload["action"] == "items":
            return dict(status="success", items=[], nextOffset=None)
        if payload["action"] == "compositions":
            return dict(status="success", compositions=self.comps)
        self.assertEqual(self.ae_revision, payload["expectedRevision"])
        self.ae_revision += 1
        self.ae_dirty = True
        if kind == "composition":
            comp = dict(payload["composition"], id=len(self.comps)+30)
            self.comps.append(comp)
            return dict(status="success", composition=comp, afterRevision=self.ae_revision)
        if kind == "layer":
            return dict(status="success", layerIds=[3], afterRevision=self.ae_revision)
        if kind == "project" and payload["action"] == "save":
            self.ae_dirty = False
            self.aep.write_bytes(str(self.comps).encode())
            return dict(status="success", dirty=False)

    def pr(self, endpoint, payload=None):
        rev = "timeline" + str(self.placements)
        if endpoint == "/health":
            return dict(status="success", appVersion="27.0")
        if endpoint in ("/state", "/state?verifySaved=1"):
            return dict(status="success", state={"status": "success", "project": {
                "path": str(self.prproj), "dirty": self.dirty, "documentId": "doc"},
                "activeSequence": {"sequenceID": "seq", "timebaseTicks": 10160640000,
                                   "width": 1920, "height": 1080, "pixelAspect": "1", "videoTrackCount": 5}})
        if endpoint == "/timeline-items":
            if payload["action"] == "inspect":
                return dict(status="success", items=[self.clips[n] for n in payload["nodeIds"]], revision=rev)
            return dict(status="success", source=self.clips[payload["replacementNodeId"]], timelineRevision=rev,
                        previewRevision="preview", linkedAudio=[])
        if endpoint == "/timeline":
            return dict(status="success", revision=rev, items=list(self.clips.values()), nextOffset=None)
        if endpoint == "/project":
            if payload["action"] == "tree":
                return dict(status="success", revision="tree" + str(self.imports))
            self.imports += 1
            self.prproj.write_bytes(b"imported" + bytes([self.imports]))
            if self.fault == "import":
                raise OSError("lost import reply")
            return dict(status="success", item={"id": str(self.imports)})
        if endpoint == "/place":
            self.placements += 1
            self.prproj.write_bytes(b"placed" + bytes([self.placements]))
            source = self.clips.pop(payload["replacementNodeId"])
            linked = dict(source, nodeId="new" + str(self.placements))
            self.clips[linked["nodeId"]] = linked
            if self.fault == "place":
                raise OSError("lost placement reply")
            return dict(status="success", item=linked, verified=True)
        raise AssertionError(endpoint)

    def assert_transfer_retirement(self, expected):
        # Feed the exact journal emitted by Python to the production JS preflight.
        # Both the job and the legacy root are private fixtures. No live editors.
        import subprocess
        registry = json.loads((root / "Tools/tools.json").read_text(encoding="utf-8-sig"))
        node = root / registry["node"]
        check = """
const {transferLocks}=require(process.argv[1]);
const [job,box,pr,ae]=process.argv.slice(2);
console.log(JSON.stringify([pr,ae].map(projectPath=>{
  try{return transferLocks({open:{documents:[{projectPath}]}},[job],box).length;}
  catch(e){return e.message;}
})));
"""
        result = subprocess.run([node if node.is_file() else "node", "-e", check,
                                 root / "The bridge/shared/retirement.cjs",
                                 self.base, workflow.TOOLBOX, self.prproj, self.aep],
                                capture_output=True, text=True, timeout=15,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), [expected, expected])

    def test_retire_verified_placement_new_and_historical(self):
        snapshot = workflow.prepare(self.request, self.pr, self.ae)
        result = workflow.apply(snapshot, self.pr, self.ae)
        self.assertEqual(result["status"], "success", result)
        receipt = Path(result["journal"])
        row = json.loads(receipt.read_bytes())
        self.assertNotIn("pending", row)
        self.assertEqual(row["completedPlacementRequest"]["operationId"], "test-place")
        self.assertIsNone(workflow.recovery(self.request)["pendingOperationId"])
        self.assert_transfer_retirement(1)

        # Older successful placements kept their original request under pending.
        row["pending"] = row.pop("completedPlacementRequest")
        receipt.write_text(json.dumps(row), encoding="utf-8")
        before = receipt.read_bytes()
        self.assert_transfer_retirement(1)
        self.assertIsNone(workflow.recovery(self.request)["pendingOperationId"])
        self.assertEqual(receipt.read_bytes(), before)
        for key, changed in (("itemId", "different"), ("videoTrack", 4), ("revision", "stale")):
            with patch.dict(row["pending"], {key: changed}):
                receipt.write_text(json.dumps(row), encoding="utf-8")
                self.assert_transfer_retirement("DYNAMIC_LINK_UNRESOLVED")
                self.assertEqual(workflow.recovery(self.request)["pendingOperationId"], "test-place")
        row["pending"]["operationId"] = "another-place"
        receipt.write_text(json.dumps(row), encoding="utf-8")
        self.assert_transfer_retirement("DYNAMIC_LINK_UNRESOLVED")

    def test_retire_grouped_placements_and_their_child_receipts(self):
        self.clips["B"] = dict(self.clip, nodeId="B", track=1, start=2, end=4)
        self.clips["C"] = dict(self.clip, nodeId="C", track=2)
        request = dict(self.request, mode="append", compName="shot", nodeIds=["A", "C"])
        snapshot = workflow.prepare(request, self.pr, self.ae)
        result = workflow.apply(snapshot, self.pr, self.ae)
        self.assertEqual(result["status"], "success", result)
        self.assertEqual(len(result["groups"]), 2)
        self.assert_transfer_retirement(3)
        entries = list((self.base / "SK Runtime/Dynamic Link").glob("*/receipt.json"))
        children = 0
        for receipt in entries:
            row = json.loads(receipt.read_bytes())
            self.assertNotIn("pending", row)
            if row["stage"] == "timeline_saved_verified":
                children += 1
                row["pending"] = row.pop("completedPlacementRequest")
                receipt.write_text(json.dumps(row), encoding="utf-8")
        self.assertEqual(children, 2)
        self.assert_transfer_retirement(3)

    def test_idempotent_replace_and_change(self):
        snapshot = workflow.prepare(self.request, self.pr, self.ae)
        result = workflow.apply(snapshot, self.pr, self.ae)
        self.assertEqual(result["status"], "success", result)
        self.assertTrue(workflow.apply(snapshot, self.pr, self.ae)["replayed"])
        self.prproj.write_bytes(b"user revision")
        self.assertEqual(workflow.apply(snapshot, self.pr, self.ae)["code"], "PREMIERE_FILE_CHANGED")
        self.assertEqual((self.imports, self.placements), (1, 1))

    def test_lost_import_and_sibling_restore(self):
        snapshot = workflow.prepare(self.request, self.pr, self.ae)
        self.fault = "import"
        self.assertEqual(workflow.apply(snapshot, self.pr, self.ae)["failedPhase"], "comp_importing")
        self.assertEqual(workflow.apply(snapshot, self.pr, self.ae)["code"], "RECONCILIATION_REQUIRED")
        self.assertEqual(self.imports, 1)
        self.prproj.write_bytes(b"new user edit")
        result = workflow.recovery({"operationId": "test"}, copy=True)
        self.assertTrue(result["pinned"])
        self.assertEqual(Path(result["restored"]["premiere"]).read_bytes(), b"original")
        self.assertEqual(self.prproj.read_bytes(), b"new user edit")

    def test_lost_placement_never_replays_overwrite(self):
        snapshot = workflow.prepare(self.request, self.pr, self.ae)
        self.fault = "place"
        self.assertEqual(workflow.apply(snapshot, self.pr, self.ae)["failedPhase"], "timeline_mutating")
        self.assertEqual(workflow.apply(snapshot, self.pr, self.ae)["code"], "RECONCILIATION_REQUIRED")
        self.assertEqual((self.imports, self.placements), (1, 1))

    def test_lost_placement_saved_receipt_reconciled_once(self):
        snapshot = workflow.prepare(self.request, self.pr, self.ae)
        self.fault = "place"
        partial = workflow.apply(snapshot, self.pr, self.ae)
        rec = json.loads(Path(partial["journal"]).read_text(encoding="utf-8"))
        digest = lambda value: hashlib.sha256(json.dumps(value, ensure_ascii=False).encode("utf-8")).hexdigest()
        file = (workflow.BRIDGE / "Pr/runtime/operations" / digest(self.prproj.as_posix().lower())[:24]
                / digest("seq")[:24] / (digest("test-place") + ".json"))
        file.parent.mkdir(parents=True)
        evidence = {"before": {"sha256": rec["premiere"]["prFile"]}, "after": {"sha256": workflow.file_hash(self.prproj)},
                    "treeRevision": "tree1", "documentId": "doc"}
        file.write_text(json.dumps({"status": "complete", "kind": "place-project-item", "request": rec["pending"],
                                    "item": self.clips["new1"], "saveEvidence": evidence}), encoding="utf-8")
        result = workflow.apply(snapshot, self.pr, self.ae)
        self.assertEqual(result["status"], "success", result)
        self.assertEqual((self.imports, self.placements), (1, 1))

    def test_dirty_unknown(self):
        self.ae_dirty = None
        with self.assertRaisesRegex(ValueError, "OPEN_SAVED_AFTER_EFFECTS_PROJECT_REQUIRED"):
            workflow.prepare(self.request, self.pr, self.ae)
        self.ae_dirty = False
        self.dirty = None
        snapshot = workflow.prepare(self.request, self.pr, self.ae)
        self.assertEqual(workflow.apply(snapshot, self.pr, self.ae)["code"], "OPEN_SAVED_PREMIERE_PROJECT_REQUIRED")
        self.assertEqual(self.imports, 0)

    def test_multiple_append_with_middle_layer(self):
        self.clips["B"] = dict(self.clip, nodeId="B", track=1, start=2, end=4)
        self.clips["C"] = dict(self.clip, nodeId="C", track=2)
        req = dict(self.request, mode="append", compName="shot", nodeIds=["A", "C"])
        invalid = workflow.prepare(dict(req, singleCompRequired=True), self.pr, self.ae)
        self.assertEqual(invalid["code"], "Z_ORDER_SANDWICH_CONFLICT")
        self.assertEqual(invalid["interveningNodeIds"], ["B"])
        snapshot = workflow.prepare(req, self.pr, self.ae)
        result = workflow.apply(snapshot, self.pr, self.ae)
        self.assertEqual(result["status"], "success", result)
        self.assertEqual(len(result["groups"]), 2)
        self.assertEqual(list(self.clips), ["B", "new1", "new2"])
        self.assertEqual([c["name"] for c in self.comps], ["linked", "shot_1", "shot_2"])
        self.assertTrue(workflow.apply(snapshot, self.pr, self.ae)["replayed"])
        self.assertEqual(self.imports, 2)


    def simulate_disconnect(self, stage, many=False, change=False):
        if many:
            self.clips["B"] = dict(self.clip, nodeId="B", track=1, start=2, end=4)
            self.clips["C"] = dict(self.clip, nodeId="C", track=2)
        request = dict(self.request, mode="append", compName="Shot", nodeIds=["A", "C"] if many else ["A"])
        preview = workflow.prepare(request, self.pr, self.ae)
        persist = workflow.persist
        hits = []

        def crash(file, entry, written):
            persist(file, entry, written)
            if written == stage and not hits:
                hits.append(written)
                raise OSError("DISCONNECT")

        with patch.object(workflow, "persist", crash):
            result = workflow.apply(preview, self.pr, self.ae)
        self.assertEqual(hits, [stage])
        self.assertEqual(result["failedPhase"], stage)
        self.assertEqual(result["status"], "partial")
        previous = (self.imports, self.placements, len(self.comps), self.ae_revision)
        if change:
            self.prproj.write_bytes(b"new work")
        result = workflow.apply(preview, self.pr, self.ae)
        if change or stage in ("authoring", "adding_layers", "saving_composition", "comp_importing", "timeline_mutating"):
            self.assertEqual(result["status"], "partial", result)
            self.assertEqual(previous, (self.imports, self.placements, len(self.comps), self.ae_revision))
            if change:
                self.assertEqual(self.prproj.read_bytes(), b"new work")
            if stage not in ("checkpointing", "timeline_saved_verified") and not many:
                status = workflow.recovery(request, copy=True)
                self.assertTrue(status["pinned"])
                self.assertEqual(Path(status["restored"]["premiere"]).read_bytes(), b"original")
                self.assertEqual(Path(status["restored"]["afterEffects"]).read_bytes(), b"ae-project")
        else:
            self.assertEqual(result["status"], "success", result)
            self.assertTrue(workflow.apply(preview, self.pr, self.ae)["replayed"])
            count = 2 if many else 1
            self.assertEqual((self.imports, self.placements, len(self.comps)), (count, count, count + 1))
            self.assertFalse(workflow.recovery(request)["pinned"])
            if many:
                self.assertEqual(list(self.clips), ["B", "new1", "new2"])

    def test_interrupted_backup_cannot_replace_changed_or_partial_copies(self):
        preview = workflow.prepare(self.request, self.pr, self.ae)
        copy = workflow.copy_verified

        def dropped(source, dest, digest):
            copy(source, dest, digest)
            self.copy = dest
            raise OSError("connection dropped between copy and receipt")

        with patch.object(workflow, "copy_verified", dropped):
            self.assertEqual(workflow.apply(preview, self.pr, self.ae)["failedPhase"], "checkpointing")
        self.assertEqual(self.copy.read_bytes(), b"original")
        self.copy.write_bytes(b"not the snapshot")
        self.assertEqual(workflow.apply(preview, self.pr, self.ae)["code"], "CHECKPOINT_MISMATCH")
        self.assertEqual(self.copy.read_bytes(), b"not the snapshot")
        self.assertEqual(self.imports, 0)


def stage_case(name, many=False, change=False):
    def case(self):
        self.simulate_disconnect(name, many=many, change=change)
    return case


for stage in ("checkpointing", "pre_import_checkpoint", "authoring", "adding_layers", "saving_composition",
              "composition_saved", "comp_importing", "comp_imported_saved", "timeline_mutating", "placement_saved",
              "timeline_saved_verified", "group_pending", "group_verified", "groups_verified"):
    for user_edit in (True, False):
        label = "test_disconnect_" + stage + ("_newer_edit" if user_edit else "")
        setattr(Transfer, label, stage_case(stage, stage.startswith("group"), user_edit))


if __name__ == "__main__":
    unittest.main()
