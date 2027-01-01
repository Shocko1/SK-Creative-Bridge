# Dynamic Link between Premiere and After Effects

A verified placement stores its request under `completedPlacementRequest`. It has no pending operation. Older verified transfers can still contain that request in `pending`. SK recognizes it only with matching source, target, request and final placement evidence. Never edit a receipt to make a project close. If an operation is unresolved, check its status before resuming it.

This workflow uses the authenticated Premiere and After Effects (AE) bridges on the same Adobe major version. Each editable composition stays in a chosen external AE project. The coordinator uses the active Premiere project and exact sequence. It does not open or switch user projects.

## Editable time changes

In a new-footage or append request use `retimeByNode` to target selected video node IDs. Keep linked Premiere audio, neighbors, in/out handles and sequence duration fixed. The recipe takes precedence only for the specified pictures. Provide either the recipe map or an explicit `timingByNode` map. Review the prepared source-time keys before applying. To change the sound as well use the [media workflows](../Media/README.md).

~~~json
{
  "retimeByNode": {
    "video-id-1": {"mode":"ramp","rate":0,"endRate":2,"audio":"keep"},
    "video-id-2": {"mode":"reverse","audio":"keep"},
    "video-id-3": {"mode":"freeze","sourceTicks":"317520000000","audio":"keep"},
    "video-id-4": {"mode":"speed","rate":0.5,"audio":"keep"}
  }
}
~~~

Rates are multiples of normal playback. Freeze uses absolute source ticks. Reverse begins on the last visible frame. A rate ramp uses linearly changing velocity and a frame-aligned piecewise approximation of the source time curve. The interpolation bound is 1/32 of a frame between sampled frames, or exact sampling at each picture for a short steep ramp. Reject a recipe outside the selected source range. A constant 2× rate over the entire original duration would need extra source, so choose a compatible interval or generate a shorter derivative. The resulting Time Remap keys are editable in the linked AE composition. This workflow preserves the audio in Premiere, so speech sync may intentionally change.

## Before the preview

Confirm the exact active document and sequence. For a fresh Premiere session without a recorded clean revision, obtain permission to save the selected document and call `pr.project.save` with `captureRevision: true` first. Read the saved state again. Preview does not silently save a dirty document. When an operation fails after opening a composition, check both applications and the receipt. Keep unexpected unsaved work open for review.

## Prepare a read-only preview

Use the Python runtime from Tools/tools.json with `-I -B dynamic-link.py prepare request.json` in this folder. Use absolute paths. Example for two straight video clips in the active sequence, each retaining its own audio peers and original track:

~~~json
{
  "mode":"append",
  "operationId":"opening-link-001",
  "target":{"projectPath":"D:\\Media\\Cut.prproj","sequenceId":"<sequence ID>"},
  "aepPath":"D:\\Media\\Titles.aep",
  "compName":"Opening",
  "picturePlacement":"replace",
  "nodeIds":["<video A>","<video C>"]
}
~~~

- `append` requires the exact open, saved AE project. Give a unique name. Multiple selected clips become Opening_1, Opening_2 and so on. The coordinator checks the AE revision between adding a composition, adding layers and saving.
- `footage` requires an empty AE project and a new AEP path. It creates a preview PNG beside the AEP. Multiple replacements create the first composition in that new project, then append each remaining shot to the same project.
- `existing` requires the open saved AE project and an exact numeric `compId` instead of a name. A duplicate name or direct reference back to the source Premiere project blocks the import. Check nested dependencies separately.
- `replace` applies a picture-only overwrite on the original track. No clip is deleted first. The bridge checks controls, effects, speed, transitions, track locks, destination occupancy and native audio links. A video with several linked audio clips stays one group. The baseline is rechecked before each group. When A and C surround another layer, both keep their own track and span. `singleCompRequired: true` rejects an intersecting middle layer with `Z_ORDER_SANDWICH_CONFLICT` and its IDs. A replace plan keeps separate linked groups. For a single new composition on a free upper track, select `overlay` with `mergeAcrossCuts: true`.
- `overlay` is the default. Provide `videoTrack` as an existing zero-based empty video track above every selected clip. Disabled intervening material also counts as occupied. The original audio and video remain. New layers retain mapped picture controls and have muted composition audio. An animated opacity transfer must use replacement to avoid revealing the original below. Inspect framing and color before delivery.
- Select IDs explicitly or omit `nodeIds` for the current selection. Use `binId` for a target bin. Actual work stays outside the toolbox. A disposable AEP under One time use things requires `testOnly: true`.

Optional `"handles":{"pre":1,"post":1}` extends each new replacement composition by one second on both sides and sets the work area to its visible interval. Times must land on the frame grid. The registered ffprobe checks zero-based source timing, matching nominal and average frame rates and available margins. In a new authored composition, the coordinator maps supported Premiere Motion parameters and animated opacity. It samples animation on the frame grid. A matching and writable After Effects property is required for each transferred effect. Do not assume every plug-in, expression or between-frame curve is identical. Inspect the beginning, the cuts and the end before accepting the render.

For a speed change, check the source in/out points and the frame rate. Constant rate and reverse have automatic mappings. For an animated ramp or freeze, provide a verified `"timingByNode":{"<video node ID>":[{"at":0,"source":2},{"at":1,"source":2},{"at":3,"source":4}]}` for a clip of 3 seconds starting at source time 2. Times are seconds relative to the clip and the source file respectively. The example freezes for the first second. Each curve needs 2 to 4000 ordered points covering the full clip. Only the final key can equal the exclusive out point. Check all IDs against the selected video nodes. Existing AE compositions are never implicitly retimed. The separate `plan-transfer` operation in Me can calculate timing and layering for review only. Frame-accurate slip, variable-frame-rate sources, blends, mattes and post-reopen audio equivalence need live verification.

## Apply and recover

Save the complete successful prepare reply as `prepared.json`. Run the registered interpreter with these arguments.

~~~text
-I -B dynamic-link.py apply prepared.json
-I -B dynamic-link.py status prepared.json
-I -B dynamic-link.py resume prepared.json
-I -B dynamic-link.py recover-copy prepared.json
~~~

Apply requires evidence of the saved revision for both existing projects. Unknown dirty state without independent evidence pauses the affected operation. Job-local receipts live under `SK Runtime/Dynamic Link/<operation hash>/receipt.json` and verified copies under `SK Checkpoints/Dynamic Link/<operation hash>`. Older transfers may remain under `The bridge/Me/runtime/transfers`. Keep the receipt and original project together. Separate stages track AE authoring, the pre-import checkpoint, saved import, placement intent and verified timeline by group. Identity includes the name, ID, available Dynamic Link GUID, bin, file fingerprints and revisions.

Status, resume and recover-copy also accept a file containing only the original operation ID. A completed replay reads current evidence. An interrupted import or placement can advance only if its matching Premiere receipt proves the save and the open revisions still agree. For an uncertain write, inspect the receipt and saved projects. Avoid creating a second operation to retry a possibly successful change. For a multi-group request inspect the pending subgroup ID and use it for recovery copies.

`recover-copy` writes verified, uniquely named sibling files without overwriting either original. Open them in isolation and verify that links, audio, opacity, colors and intended frames survived. Recovery does not relink the copies. A complete coordinator receipt covers current host readback and disk changes. It does not prove a successful Adobe restart or pixel equivalence.

For an intentional later AE change, save the AEP and send `POST /timeline-items` through Premiere with `action: "refresh-dynamic-link"`, exact target, linked video `nodeId` and AEP `sourcePath`. Compare frames before and after. The refresh response itself only confirms the request and unchanged timeline timing.
