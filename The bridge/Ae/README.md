# After Effects bridge

Start with [project setup](../../README.md), the [shared MCP and command-line client](../Mcp/README.md) and the [command index](../COMMANDS.md). The Common Extensibility Platform (CEP) startup extension connects to one After Effects editor through an authenticated local endpoint and ExtendScript. Open **Window > Extensions > SK** for status. Keep `%LOCALAPPDATA%\EditWithAI\Ae\session.json` private.

The installer stores managed registration files and checksums in `%LOCALAPPDATA%\EditWithAI\Ae\rollback`. To recover a prior registration, close After Effects normally, verify the previous source directory still exists, and restore only the files listed in that snapshot's `files.json`.

Check host eligibility in the [build matrix](../shared/compatibility-matrix.json). Discovery rejects an incompatible running editor, an unknown process role or multiple editors. Validate new builds on disposable work before relying on them.

A preview at full resolution avoids redundant writes. When a reduced-resolution view requires a temporary change, After Effects can mark the project dirty even after the original settings are restored. Check the returned dirty flag and current document. Never use a silent save, a blanket Undo or a discarded change to clear it. A preview receipt proves the image, independently of a project save.

## Launch and readiness

Use `ae.host.launch` or run `.\launch.ps1` from this directory. The launcher selects an eligible stable editor and waits for the bridge. Pass `-StatusOnly` to inspect without launching, `-Version` with the installed release year to constrain selection, or `-Visible` for interactive troubleshooting. Adobe may display prompts. Save work and restart the editor after changing the host bundle.

Use `ae.project.status` for normal editing. The low-level examples below use the bundled [Python client](client.py) from this directory. Run `python client.py state` with the configured Python interpreter. Pass `--version` with a release year when checking a specific installation. The [native command list](../shared/legacy-routes.json) and typed command index use different names. For example, `python client.py project request.json` takes an `action` inside the request, while `ae.project.items` selects its action by name.

The bridge reads the exact active project path, item count, revision, and dirty state when Adobe exposes it. During long operations, state returns busy and the current operation stage without waiting for the scripting host.

## Create a motion project

For a fresh, empty After Effects project, run `python client.py author request.json`. The JSON request contains a unique `operationId` and a `plan`. Supply absolute `outputDir`, `width`, `height`, `fps`, `duration` and `layers`. Optional fields include `pixelAspect`, `projectName` (a simple `.aep` filename), `compName` and `previewPath` (an absolute PNG destination). The default files are `motion.aep` and `preview.png`. Use an authorized project folder for production and a disposable scratch folder for tests. Existing AEP, preview or MOGRT outputs and paths escaping the allowed workspace are rejected.

Layer kinds are text, rectangle, ellipse, image, footage, null, and camera. Each accepts start, end and position. Text accepts text, fontSize and font. Shapes accept size and color, and rectangles accept roundness. Media requires an existing absolute sourcePath. Footage can specify a sourceOffset in seconds and optional audioEnabled and videoEnabled. Layer requests are ordered from bottom to top. Set transparent to omit the solid background.

Set threeD on a visual or null layer and provide a three-component position. Camera layers use three-component position and can specify pointOfInterest and zoom. Optional animation maps transforms and camera zoom to ordered {at,value} keys relative to layer start. A key at 1 on a layer starting at 5 lands at 6 seconds. Optional layer easing accepts host, linear, bezier or hold. The host default preserves the application's interpolation choice. An optional workArea object with start and duration in composition seconds is accepted on author plans and addComposition. Retain the editable AEP and imported media.

For exportMogrt, set templateName to the intended MOGRT name. The author operation exposes text controls, saves the editable source AEP, and verifies that the requested output files exist. A substituted font is rejected. During MOGRT export, the Adobe-Fonts warning preference is restored in finally, including on failure. An unknown preference layout yields an explicit error.

## Work with an open project

Each request goes in a JSON file passed to the command. Specify the full saved projectPath and use stable numeric compId and layerId from the bridge where required.

| Client command | Request and behavior |
| --- | --- |
| project | action create takes projectPath and operationId, creates a native blank AEP, and opens it. An existing file or an occupied current project blocks creation. action open takes an existing AEP and requires an empty current project. action save saves the exact open project. action close saves and closes that same project. |
| composition | action compositions lists compositions. action composition includes compId and lists its layers. action addComposition includes operationId and composition with name, width, height, fps, duration, and optional pixelAspect. |
| layer | action layer includes compId and layerId to inspect transforms, source timing, parenting, matte and 3D mode. action addLayers includes compId, operationId and typed layers. The editing actions below take compId, layerId and operationId. |
| preview | Takes operationId, compId, at in composition seconds, and a fresh absolute outputPath ending in .png. Decode and verify the requested composition dimensions. Each time in a multi-step request needs its own filename and receipt. Restore time, resolution and selected layers even on failure. |
| render | Bind the saved, clean AEP, composition ID, output module, operation ID and an unused absolute path. Use a verified `queueIndex` for repeated composition names. A unique name is required for a name-only render. The matching Adobe `aerender` process runs in its own Windows Job Object. Supported image sequences require a declared pattern and a frame range. |
| render-control | Supply projectPath, the original operationId and action status or cancel. The supervisor targets only its isolated worker processes. Check job.phase and operation.stage separately. A render can finish before cancellation arrives. The bridge stages a new file, checks that output handles are released and probes the media before copying to an unused destination. Inspect the staged file and receipt after an interrupted delivery. |
| close-test | Takes only the exact currently open disposable .aep in One time use things and closes it without saving. |

### Edit layers by ID

- setTransform accepts position, anchor, scale, opacity and rotation, plus orientation, xRotation and yRotation where available. A camera exposes pointOfInterest and zoom. Supply values as a map. With keyframes set to true, each value is an ordered array of {at,value} keys in composition seconds.
- setParent takes parentLayerId, or null to detach. After Effects compensates the local transforms by default. Set preserveWorldTransform to false to keep the local values. To rig a camera, add a 3D null and parent the camera to it by ID, then animate the null's transforms.
- setThreeD takes a Boolean threeD. setTrackMatte takes matteLayerId and matteType (alpha, alphaInverted, luma or lumaInverted), or a null matteLayerId to clear. Both relationship actions reject cycles.
- effectCatalog lists installed effect match names, with an optional query. effects reads a specific layer's effect instances and supported controls. addEffect accepts matchName and optional name. setEffectControl takes effectIndex, effectName, effectMatchName, parameterIndex, parameterMatchName and a value. Set keyframes to true for an ordered array of {at,value} objects. Numeric and vector controls are supported, including colors. Read the indices again after effect changes. Pass expectedRevision when making an edit against a known project revision.

- trackCamera starts Adobe's native 3D Camera Tracker on one selected video layer by ID. Pass operationId and optionally timeoutSeconds (10–240, default 120). For longer shots, use --async and poll the operation. The response includes Adobe's average error in pixels when the analysis completes. cameraTrackStatus reads the effect state and error after completion or timeout without starting another analysis. When a timeout occurs, the effect remains on the layer and After Effects may continue analyzing. The shot must fit the composition and use default transforms. Precompose transformed footage before tracking.

The bridge protects locked layers, enabled expressions, separated transform dimensions and existing animation when a static value is requested. Edits remain active until project save is requested. Camera keyframes can be authored and edited by the bridge. `ae.layer.trackCamera` starts Adobe’s analysis and keeps the native effect. A numeric solve label is a progress signal. The marker and ground workflow below uses independently checked image coordinates and an editable camera.

### Create a camera from a calibrated fixed-lens shot

The optional [camera setup script](setup-camera.ps1) creates an isolated `env` using a 64-bit Python 3.11 base interpreter. Its [lock file](requirements-camera.lock.txt) lists Windows x64 wheels and SHA-256 digests. Pass `-Wheelhouse` for local wheels or `-CheckOnly` to test imports and image decoding in an existing environment.

Run `camera_track_fixed.py` with the `cameraPython` interpreter from `Tools/tools.json`, the footage path and `--focal-px` followed by a known focal length in pixels. Use a constant-frame-rate shot of 8–600 frames, square pixels, a centered optical axis, limited distortion and camera translation against a fixed scene. Insufficient parallax or excessive reprojection error blocks the solve. Native Adobe tracking is independent of this environment.

Submit the JSON response's `layer` as one entry in `layers` for `addLayers` or `author`. Use the source dimensions and frame rate, and align the untransformed footage with the camera from the start of the composition. The camera's position, point of interest and roll are editable keyframes. Reconstructed distances have arbitrary scale. Adobe's effect, tracking point selection and ground plane are independent of this camera.

## Target one composition and deliver with Media Encoder

1. Inspect the saved AEP, folder and numeric `compId`. When names repeat, preview and apply `ae.composition.createRenderTarget` for the selected ID. Save, verify the queue entry, then use that index with `ae.render.start` on the same saved project. An index that belongs to a different composition must fail before rendering.
2. Follow `ae.render.status` using the original job ID. Preserve the immutable source reference. Verify the actual frame count, images or movie and a sample of the target content. For new image delivery, verify the image sequence receipt before the next step.
3. Use `local.media.pack-frames` with `renderOperationId`, `compId` and a vacant `.mov` path for a silent ProRes intermediate. This step rechecks source identity and file hashes. It preserves alpha when requested by the render. Image sequences contain no sound. Use an audio-bearing route for a soundtrack.
4. In a separate Premiere session plan, send that movie to `me.export.transcode` using the selected preset path and SHA-256 digest. For the combined local pack and AME plan, see [the encoder workflow](../Me/README.md). Inspect the decoded output before delivery.

For `me.export.composition`, use the [saved-project handoff](../Me/README.md#direct-composition-handoff). Verify the selected composition, preset and queue state. When the queue cannot be confirmed, use the independent render route above.

A request to cancel applies only to the matching render worker. An open file can delay confirmation after that worker has stopped. Preserve pending, busy or interrupted records and check again using the same ID.

## Stabilize a shot

1. Isolate a continuous, textured shot. Save a copy before changing it. Record the document revision, composition, layer ID, dimensions, timing and a small before sample. Reject missing texture, a cut, excessive crop or insufficient motion matches. Check the source in a new analysis when timing changes.
2. Call `ae.layer.stabilizeLayer` on the intended layer. Begin without a viewer. Only request `openViewer: true` if that operation requires it and a window change is acceptable. Check the host response for unsupported settings.
3. Query `ae.layer.stabilizationStatus`. Keep the fingerprint, pass it as `expectedFingerprint` and request `verifySource: true` before accepting a result. AE can change its revision while analyzing. Recheck the document and layer after analysis before requesting another write. Avoid adding the same effect twice. Effect presence and automatic scaling cannot prove the visible result.
4. For editable 2D correction, run `local.motion.stabilize` on a permitted source and a new JSON destination. Check the reported fit, frame range and crop. Apply the returned file with `ae.layer.applyMotionSolution`, `sourcePath`, `solutionPath` and `solutionSha256` on the original target. Inspect the keyed parent and child after reopening.
5. Compare rendered samples before the edit, after it and after reopening. Inspect residual jitter, crop, content and edges. The developer fixtures `tests/live-stabilization.cjs` and `tests/measure_stabilization.py` exercise this workflow.

## Validate a track without the viewer

Use the project’s camera solve to place a small 3D marker on a static reference point. Request PNG previews at the start, middle, and end. For an exact check, compare the marker’s image coordinates with the matching feature in the original footage. An export of a short preview shows drift between those samples. If the projected marker slips, change the solve or the anchor and run the same comparison again. Native-solvers’ reported pixel error alone does not tell you whether a chosen object sticks to the right physical surface.

## Progress and verification

To submit a tracked edit, preview or render through the Python client, use `--async`. Check `python client.py operation OPERATION_ID` with the original ID. For long renders, schedule a single follow-up near the estimated finish when your client supports it. Recheck that job and schedule another one-time check only if needed. Use `python client.py operations request.json` with `projectPath` and `action` set to `list`, `inspect` or `reconcile`. Listing accepts `offset` and `limit`. Both inspection and reconciliation require `operationId`. Reconciliation reads available evidence without reapplying an edit.

Every new write needs its own operationId. Reuse the exact same ID and input for a lost response. Prefer explicit IDs even for save and close, where earlier callers can omit one. Writes report appliedInMemory until a separate save checks the project path, observed revision, clean state and disk evidence. A savedVerified result describes that save. It does not establish reopen qualification. A lost in-memory receipt requires the same session, document instance and revision. Review unresolved or interrupted jobs before doing more work. Keep the journal and any stale lock for investigation. Never clear a lock to bypass an unknown outcome.

For live validation, start an empty test editor, confirm readiness, create disposable media, verify composition and layer IDs, save, then close and reopen the test project. Validate [Dynamic Link](../Workflows/Dynamic%20Link/README.md) separately on the actual pair of applications.

Adobe documents [scripting permissions](https://helpx.adobe.com/after-effects/desktop/automate-in-after-effects/automate-animation/scripts.html), [aerender](https://helpx.adobe.com/after-effects/desktop/render-and-export/automate-rendering/automated-rendering-network-rendering.html) and [3D Camera Tracker](https://helpx.adobe.com/after-effects/desktop/work-with-3d-composition/3d-camera-tracker-effect/tracking-3d-camera-movement.html).

## Import and remove Project panel media

Run `python client.py project request.json` with an existing `projectPath` and the relevant `action`. Use `items` with optional `offset` and `limit` (1–500) to list Project panel entries with stable IDs, folder IDs and source paths. Use `importMedia` with a unique `operationId`, an array of absolute `sources` and optional `folderId`. Check each result for imported, already present or failed status. Existing references retain their IDs and interpretation.

To remove unused references, call previewRemoveFootage with itemIds, review the references and revision, and send removeFootage with the same itemIds, that revision as expectedRevision, and a unique operationId. References from hidden layers and media replacement controls are protected. Projects containing expressions require manual dependency review because the bridge cannot resolve every expression's footage dependencies. This action removes Project panel references to file-backed footage. The source files remain on disk. Apply the separate save action when you want the Project panel edits committed to the AEP.

## Editable host actions

Use the command in the first column with a UTF-8 JSON request. All rows require projectPath. Target compositions and layers by compId and layerId. For new mutations include expectedRevision and operationId. Use phase "preview" for a read-only plan. The subsequent apply checks the same revision, without reusing a preview receipt. Read afterRevision before chaining another edit. Keyframe and property times use composition seconds.

| Command | Actions and input |
| --- | --- |
| project | createFolder takes name and optional folderId. updateItem takes itemId and name or folderId. importProject takes an existing .aep sourcePath and optional compName. Inspect importedFolderId and candidates. An ambiguous match leaves resolvedCompId empty and never selects an existing composition. |
| composition | updateComposition accepts values with name, width, height, duration, pixelAspect, frameRate, workAreaStart, workAreaDuration, bgColor, shutterAngle or motionBlur. Set renderer separately. For shortening, preview affected layers and keys and pass the returned review on apply. duplicateComposition takes optional name and deep, preserving shared nested references via a source ID map. |
| layer | addItemLayer uses itemId. duplicateLayer takes optional name. updateLayer takes values, including timing, name, label, enabled or supported switches. Set above or below to a reference layer ID separately. sequenceLayers takes ordered layerIds, start and optional overlap. precompose takes layerIds, name and moveAllAttributes. Leaving attributes requires a single source layer. |
| property | inspectTree accepts optional compId, layerId, path, depth, query, offset and limit. Use the returned revision as expectedRevision on subsequent pages. readProperty takes path and optional at. readKeys pages keys separately. setProperty takes path, value and optional expectedValue. A Layer Control requires {targetLayerId}. editKeys takes path, mode add, merge, replace or delete, inclusive range [start,end] and ordered keys with at, value, optional interpolation and ease. For BEZIER, ease is an array of {speed,influence} per temporal dimension. |
| mask | addMask takes geometry with vertices, closed and optional relative inTangents and outTangents. Optional mode, inverted, feather, opacity and expansion. Use layer coordinates. |
| shape | addShape takes the same geometry on a shape layer, optional RGBA fill, stroke with strokeWidth and ordered operators. Supported match-name suffixes are Trim, Repeater, Merge, Offset, RC, Roughen, Wiggler, PB, Twist and Zigzag. |
| text | updateText takes values with text, font, fontSize, direction rtl or ltr, justification left, center or right, tracking, leading, baselineShift and supported fill or stroke properties. Edit static text or one existing text key by supplying its exact at time. Verify local and projected bounds. Check mixed-script shaping, missing fonts and clipping on rendered frames. |

Read the exact path from inspectTree. A segment can select by matchName, one-based occurrence or index, name, expectedType and expectedValueType. Repeated effects without a sufficient selector raise AMBIGUOUS_PROPERTY_SELECTOR. A property read reports both stored and evaluated values. Opaque properties, arbitrary expressions and untested interactive actions have no generic write adapter. Inspect the host after a partial failure, since an undo group cannot guarantee atomic rollback.

## Advanced work in an existing project

These are guarded native commands. A registered action is a request contract. Qualify each on the actual build and use the test receipts for claims about Adobe behavior. Use a saved project, record the revision, review the preview and recheck the target after a refusal. Keep the original operation ID for recovery. A checkpoint preserves the file on disk. Save any intended changes before a high-risk edit.

### Media and item identity

- Read `ae.project.footageInfo` by `itemId`. Inspect source, missing path, proxy, interpretation, frame rate, dimensions and compositions using that item. A change to a shared item affects every use.
- `ae.project.manageFootage` accepts `relink` for missing media, `replace` for online media and `attachProxy` for a new proxy. Each requires a file under an authorized read root and its `expectedSha256`. Supply `settings.expectedName` to guard identity. Verify the returned format, use sites and path before saving. A format mismatch after replacement needs a checkpoint review. Use `settings.allowFormatChange` only for an intentional format change.
- Use `toggleProxy` with `settings.enabled` or `clearProxy` to detach. Neither deletes media. `interpret` takes explicit settings such as `conformFrameRate`, `loop`, `alphaMode`, `premulColor`, `invertAlpha` and `fieldSeparationType`.
- `ae.project.importSequence` takes an ordered `sources` array of 2 to 10,000 numbered frames with one prefix, directory, padding and extension. Include the whole numbered set. Specify `frameRate` and `folderId` as needed. Verify the count and first image. Mixed folders or gaps require review.

### Composition and layer actions

- Preview `ae.composition.updateComposition` with a frame-aligned `values.duration`. Review affected layers and keys at or beyond the end. Set `settings` to the exact returned `diff.review` on the apply call with the same expected revision. The work area is bounded to the shorter composition. No explicit layer or key deletion is requested.
- `ae.layer.splitLayer` takes `at` in composition seconds and an optional name. It checks parents, children, mattes, layer references and expressions before duplicating and trimming eligible AV layers. After applying, compare the frames immediately before and at the cut. The reply contains both IDs. A refusal in a complex composition requires explicit dependency review.
- `ae.layer.sequenceLayers` accepts positive overlap and optional `settings.dissolve` of `front` or `both`. Front fades just the foreground layer. Both fades both participants, which can reveal the background. The transition requires static 100 percent opacity and no three-way overlap.
- `ae.layer.updateLayer` also accepts `frameBlendingType`, `quality`, `samplingQuality`, `collapseTransformation` or `blendingMode` on supported layers. Use the native enum names and verify the actual switches.
- `ae.layer.layerAction` takes one mode. `centerAnchor`, `fit`, `fitWidth` and `fitHeight` use static unparented 2D layers with matching pixel aspect and preserve rotation. `reverseLayer` requires an AV layer without time remapping. `reverseKeys` takes a stable `settings.path` and a `settings.range` of two composition times. It mirrors numeric linear nonspatial keys.
- The four conversion modes `textToShapes`, `textToMasks`, `vectorToShapes` and `audioToKeys` require the active composition viewer, English menus and an eligible input. SK resolves a named command, isolates selection and checks the new layer. No client-supplied command IDs or scripts are accepted. Inspect the output before saving.

### Design and templates

`ae.shape.buildShape` takes a nested `settings` group. Order in `items` is render order. Use `group`, `rect`, `ellipse`, `star`, `polygon`, `path`, `fill`, `stroke`, `gradientFill`, `gradientStroke` or `operator`. A subgroup uses `group.items` and its own transform. Dashes alternate dash and gap values. Native gradient creation exposes geometry and linear or radial type. Custom stop data remains an opaque Adobe value. Use the separate editable gradient workflow below for custom colors and intervals.

~~~json
{"settings":{"name":"Badge","items":[{"kind":"star","points":5,"innerRadius":24,"outerRadius":50},{"kind":"gradientFill","type":"linear","start":[-48,0],"end":[48,0]},{"kind":"stroke","color":[1,1,1,1],"width":3,"dashes":[8,4],"join":"round"}]}}
~~~

- `ae.text.addTextAnimator` accepts selectors based on `characters`, `charactersNoSpaces`, `words` or `lines`. Range selectors accept index or percentage limits and optional `randomSeed`. Wiggly selectors accept `minimum`, `maximum`, `rate` and `seed`. Expression selectors accept only the fixed `alternate` or `reveal` template, the latter with a positive rate.
- `ae.composition.addGradient` creates an editable nested composition with color layers and luma mattes. The parent layer and inner control IDs are returned. Set 2–16 RGB stops from 0 to 1 in strictly increasing order with gaps of at least 0.001. Use square pixels, a vector of at least one pixel and `linear` or `radial` type. A radial gradient starts at the center and uses the vector length as its radius. For a shape or text silhouette, call `ae.layer.setTrackMatte` on the returned layer with the artwork's `matteLayerId` and `matteType` set to `alpha`. Preserve an existing matte. The nested colors remain editable even on builds where Adobe's vector stop property returns no readable value.

```json
{"name":"Three colors","settings":{"type":"linear","start":[160,180],"end":[480,180],"stops":[{"at":0,"color":[1,0,0]},{"at":0.5,"color":[0,1,0]},{"at":1,"color":[0,0,1]}]}}
```

- `ae.layer.applyPreset` reports changes in effect and property paths, expressions, keys and values. `settings.detailLimit` can be 1 to 200. If truncated, inspect the affected properties and verify any opaque plugin values visually.
- `ae.composition.addMediaControl` exposes an eligible media layer in Essential Graphics and verifies the new control name. Verify replacement separately in Premiere.
- `ae.composition.renderTemplates` filters a populated queue by `query`. For an empty queue in a **saved disposable project under One time use things**, call `ae.composition.probeRenderTemplates` with `settings.disposable=true`, `kind` inside settings of `render` or `output`, and optional exact string `filter`, `offset` and `limit` inside settings. The probe uses one temporary, disabled row and verifies removal. Never probe a delivery queue.
- `ae.preview.frames` accepts up to 12 frames per call. Each entry has `at` in seconds and a fresh PNG `outputPath`. Frame times are relative to the composition. A completed receipt fingerprints every file. Check for partial artifacts before resuming a failed batch.

### Motion and evidence

`ae.layer.cameraRig` requires an existing active camera and measured world points in `settings.origin`, `xPoint` and `planePoint`. It builds an editable ground null, checks its world axes and can attach an unparented 3D layer using `attachLayerId`. The approved points come from a reviewed solve. Local solution points map to AE space by adding 100 times reference XYZ to [width/2, height/2, -focalPx]. Do not infer the floor from an unlabelled plane. Use the following steps for repeatable placement.

1. For calibrated, square-pixel footage, run `local.camera.solve` with `sourcePath`, a fresh `outputPath` ending in JSON and measured `focalPx`. Review the point cloud, residuals and candidate surfaces. An optional new `surfacesPath` PNG marks areas for review. To identify a plane, set `groundHint` to a first-frame pixel [x,y] inside one supported area or supply a reviewed 1-based `surfaceIndex`. Ambiguous hints fail. Tripod, pure zoom and planar results cannot establish absolute depth.
2. Apply the checked solve using `ae.layer.applyMotionSolution`, its source, `solutionPath` and `solutionSha256`. Target the resulting camera with `ae.layer.cameraRig` and `selectedSurface.settings`. Validate a visible anchor at multiple times including after a save and reopen. Scale and the semantic meaning of a plane require independent references.
3. When Adobe’s actual marker display is needed, keep a separate single-layer comp with the original timed footage at identity transforms, the solved tracker enabled and no other effects. Read `ae.layer.cameraTrackStatus`. The native error can briefly be a formatting placeholder after reopening. An `unverified` or `unsolved` status alone cannot establish whether saved marks survived. Track data inside the effect remains opaque.
4. Preview `ae.layer.trackerOverlay` with `settings.enabled` true and verify its previous state. For each capture, use `ae.preview.frames`. Collect 6–12 clean PNGs at unique ascending times from zero spanning at least 75 percent of the shot, then enable the overlay and capture again at exactly those times. Restore the previous switch immediately, including on a failed capture after rechecking identity. Use `settings.probeSaved` true only for inspecting a known saved solve whose label has yet to resolve. Check that the clean render is unchanged. Use a new write ID per change.
5. Pass those times in `overlayTimes` to `local.camera.solve` with all clean paths followed by all marked paths in `sources`. Keep the clip, timing, resolution and calibrated lens identical. Inspect `trackerOverlay.points` in the output JSON for triangulated world positions plus validation errors. The coordinates come from tracked marker centers and a local calibrated camera. `sourceCheck` records first-frame agreement and motion matches against held-out source tracks. Adobe’s internal XYZ table and its own ground selector remain inaccessible through these controls. Reject ambiguous matches, unstable scale or visible slip.

For a new local `cornerPin` solution, direct `ae.layer.applyMotionSolution` at a separate, clean, full-frame overlay. Set `settings.plateLayerId` to the matching tracked plate. The bridge checks source identity, held-out errors, timing and corner order before writing four animated pins. A planar solution gives no depth estimate. Review the composite and reject cut boundaries or distorted plates.

#### Warp output verification

1. Isolate one saved, enabled 2D footage layer with no proxy, retiming, masks or other effects. Keep warnings visible and Show Track Points off. Choose 6–12 representative times in ascending order covering at least 75 percent of the visible shot. Capture a full-resolution batch using `ae.preview.frames` with `stabilizationLayerId`. Keep that operation ID as `before`. Use fresh PNG names throughout.
2. Apply `ae.layer.stabilizeLayer` once and retain its operation ID as `started`. Allow background analysis to progress. Inspect `ae.layer.stabilizationStatus` and a sparse preview with the same layer ID. A `possible-progress` frame signal requires another check later. A `possible-warning` calls for inspection and disqualifies acceptance. Visual banner detection is conservative. Inspect the image when underlying graphics could resemble the banner.
3. Once settled, capture the same times as `after` and retain `warp.effect`. Save and reopen the project. Capture the same times again as `restored`. Recheck all IDs and document state. A timed-out response requires reconciliation with the existing operation before any retry.
4. Call `ae.layer.stabilizationStatus` with the layer ID, `expectedFingerprint` from `after.warp.effect`, `settings.times`, and `settings.receipts` containing the four operation IDs keyed by `before`, `started`, `after` and `restored`. In `sources` supply the before paths followed by the after paths. The reopened PNGs are resolved from their receipt. Project, source, settings, order, hashes and the current reopened revision must match. For a preliminary measurement only, 6–30 pairs without receipts produce `outputEvidence` and leave `outputVerified` false.
5. Compare jitter, pan, local residual, crop and edge quality. A `stabilized` verdict requires measured improvement. A `steady` verdict can describe a source that was already steady. Check `analysisVerified` separately. Output evidence cannot establish an unavailable internal analyzer flag. Reject samples with warnings, active analysis, unreadable texture, cuts or failed quality checks.

## Developer verification

Read [development and tests](../../Development/README.md) first. The test commands below run from this directory. Keep live fixtures isolated from production work.

Run `node --test tests/expansion.test.cjs` from the Ae folder for deterministic contract and simulated host checks. Run `env/Scripts/python.exe -I -B tests/test_warp_evidence.py` for independent image evidence. On an empty, writable AE session use `node tests/live-expansion.cjs timeline`, then each of `design`, `footage` and `templates` separately. These profiles create isolated fixtures and close only their own saved test project after success. Inspect the last recorded action and the actual open project after a failure. Do not replay an uncertain edit.

Run `node --test tests/qualification.test.cjs` for receipt integrity and rejection cases. Use the environment above to run `tests/test_motion_solver.py` and `tests/test_camera_overlay.py`. With a disposable empty session only, `node tests/live-qualification.cjs PROFILE` runs one profile. Choose `ffx`, `range`, `wiggly`, `expression`, `media`, `linear`, `radial`, `matte`, `rig`, `cloud`, `tracker`, `planar`, `warp`, `steady`, `black` or `broken`. Use `warpview` only when opening a viewer is acceptable. A useful negative test captures and rejects an unusable result. Check the cleanup and close status separately.

Reference material includes the [shape match names](https://ae-scripting.docsforadobe.dev/matchnames/layer/shapelayer/), [text animator match names](https://ae-scripting.docsforadobe.dev/matchnames/layer/textlayer/), [footage interpretation controls](https://ae-scripting.docsforadobe.dev/sources/footagesource/), [render queue settings](https://ae-scripting.docsforadobe.dev/renderqueue/renderqueueitem/) and [menu command lookup](https://ae-scripting.docsforadobe.dev/general/application/).
