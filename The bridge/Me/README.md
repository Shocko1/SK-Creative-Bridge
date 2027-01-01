# Export for Premiere and Adobe Media Encoder

The authenticated Premiere adapter routes requests to one running Adobe Media Encoder (AME) via BridgeTalk. Verify the exact session, encoder build and saved queue before submitting. The adapter never starts, pauses or clears the shared queue. For a Premiere sequence, `pr.export.start` uses the direct export route by default. Its optional `engine: "uxp"` selects EncoderManager for a full sequence. Confirm the installed worker version and check the operation before considering a different engine. It holds the edit lock while rendering. Use `me.export.transcode` for a full media file, including a verified After Effects render. Both routes verify outputs before publication.

For a Premiere sequence choose the verified immediate render when automatic delivery is needed. On 27.0.1.7 the measured UXP queue event used the sequence identifier and left a ready row awaiting Start Queue. A queue event alone does not identify an individual submission or prove completion. The single-file console fixture is a developer test on 27.0.1.6. Production file delivery uses the registered bridge.

## Discover a preset

In this folder run the registered Node executable with these arguments.

~~~text
node client.cjs presets "HD 1080p 24"
node client.cjs capabilities
node client.cjs job.json
node client.cjs status.json
node client.cjs resume
~~~

The client resolves `presets` and `plan-transfer` locally, even with Premiere closed. `presets` searches installed year-numbered Premiere and AME MediaIO/systempresets and the Windows Known Folder for Documents under Adobe/Adobe Media Encoder/<version>/Presets. An exact name may identify several files. Select a specific absolute `.epr` path and copy its SHA-256 content fingerprint to `presetSha256` to pin the selection. Nulls indicate unavailable settings. The XML fields are advisory. Match-source settings require checking the actual output. The optional request fields are `name`, `limit` (1–200, default 25) and `offset` (default 0). Continue from `nextOffset` until it is null.

## Direct composition handoff

Use `me.export.composition` for a saved, clean After Effects project on a qualified 27.x build set. The AE session supplies the composition's Dynamic Link identifier (`dynamicLinkGUID`), and Premiere routes the request to Media Encoder via BridgeTalk. A Premiere project is unnecessary. Choose the queue policy before submission.

The registry covers H.264, HEVC (H.265), QuickTime, MXF OP1a, AVI, Animated GIF, Waveform Audio, MP3 and AIFF. Before submitting, require either an exact entry in the [compatibility matrix](../shared/compatibility-matrix.json) or a verified local trial for the same operation, three application builds, preset fingerprint, codec and queue mode. The shipped evidence for Premiere 27.0.1.7, AE 27.0.1.10 and AME 27.0.1.6 covers H.264 Match Source High bitrate in both modes and QuickTime Apple ProRes 422 in dedicated mode. On this workstation, additional local receipts cover dedicated MXF OP1a, AVI, animated GIF, WAV, MP3 and AIFF presets. Check for a current matching receipt before using one. If a combination is unavailable, choose the verified intermediate route before submission.

- For video, specify `expect.videoCodec`, `width` and `height`. The contract requires one picture stream. Specify `audioStreams` to require sound, enforce silence or allow several audio tracks. GIF requires no sound. QuickTime and MP4 are distinguished by the major brand. The verified Apple ProRes 422 preset must produce `apcn`.
- For audio-only, specify exactly one audio stream, its `audioCodec` and zero video streams. Example for 16-bit Waveform Audio is `{"audioStreams":1,"audioCodec":"pcm_s16le","videoStreams":0}`. The 16-bit AIFF preset uses `pcm_s16be`. MP3 uses `mp3`. These routes reject extra video or attached artwork. SK checks the media container and streams before publishing, including when recovering an older pending delivery. Replaying a completed pre-contract receipt rechecks the original file without resubmitting it.

- For a dedicated unattended export on the tested versions, start with AME **closed** and the saved queue empty. Use `enqueueOnly: false` and `dedicated: true` instead of the manual flags below. SK checks the queue fingerprint, start and shutdown preferences, installed build, newly launched process and desktop input before the handoff. Only a verified fresh session can request a batch start. If a check fails, inspect the original receipt. Never start an unrelated queue. Confirm the result with the original ID and inspect the decoded file. A live 27.0.1.6 test on 28 December 2026 verified 120 frames and the correct same-name composition without manual input. Choose a granted output folder outside the toolbox. An `AME_DESKTOP_INPUT_CHANGED` result means isolation could not be verified. Check the original operation and the queue before proceeding. A missing initial status response never warrants a second submission.
- For an existing stopped AME, the following workflow submits only. SK cannot start a shared queue safely. When unattended delivery is required, prefer the verified render and separate file transcode if exclusive ownership is unavailable. Never use a second route while the original receipt may still be live.

1. Read the current Premiere and AE session IDs and the AE revision. Select the exact composition ID and parent folder. Verify the preset file and contents. Confirm one stopped encoder, an empty saved queue, automatic start off and shutdown off. Leave all existing jobs untouched.
2. Use `adobe_help` for `me.export.composition`. Set `target.projectPath` to the saved AEP, `target.sessionId` to the Premiere session and `target.sequenceId` to `AE-COMP-` followed by the numeric ID. Set `aeSessionId` and `aeRevision` inside `input`. Supply `format` (such as `"H.264"`, `"HEVC (H.265)"` or `"QuickTime"`), `enqueueOnly: true` (or `enqueueOnly: false, dedicated: true` when AME is closed), absolute `presetPath` and matching-extension `outputPath`, `presetSha256` and `expect` matching the target codec and dimensions. Keep the source open and unchanged. SK checks the document, GUID, source digest, encoder and private destination.
3. After a confirmed handoff, verify that the matching composition, preset and private output are the **only** item awaiting encoding. With authorization, use **Start Queue** for that isolated job. Stop if another item appears. Keep the encoder and Premiere adapter alive. A queue receipt alone proves no output.
4. Use the original operation ID to check completion. Verify the decoded result, duration, content and sound. If the initial response goes missing, check that receipt before considering any other route.

If there is no eligible isolated session or the installed version differs, use the verified intermediate route below for unattended delivery. Select the route before submitting work.

For a direct composition, MXF OP1a accepts the expected private MXF and at most its matching .mxf.xmp metadata. Extra or unrelated media blocks delivery. On AME 27.0.1.6 both HEVC profiles returned NO_WRAPPER before encoding. Separate probes captured the delayed onBatchItemCreationFailed error for the short and display format names. AME rejected HEVC via scripting. Do not retry it as a direct preset on that build. Check the operation receipt first. When local software encoding is acceptable, use [HEVC delivery](../Workflows/Media/HEVC.md) with a verified ProRes 422 intermediate.

### Developer verification

The [media test](tests/direct-format.test.cjs) creates nine small local FFmpeg files and decodes them. Adobe stays closed. To qualify a new dedicated direct combination, use the [live driver](../../Development/tests/live-direct-formats.cjs) only with approval for a disposable job. It never grants directory access or closes an application. Use the active installation, hidden empty Premiere and AE sessions, and a closed encoder with an empty safe queue. Grant edit and export rights to a new, empty, physical job directory outside the toolbox named `sk-direct-` followed by 12 lowercase hexadecimal characters. Keep the same folder and sessions throughout.

1. From the toolbox root use the registered Node executable with `Development/tests/live-direct-formats.cjs --list` for installed presets. A missing process check means host availability is unknown.
2. Use `--prepare <absolute-job-directory>` once. It creates a two-second blue-to-red picture with a reference tone and a saved `Qualification.aep`.
3. Use `--run <absolute-job-directory> wav` for a single authorized trial. Supported fixture keys are `h264`, `hevc`, `hevc720`, `prores`, `mxf`, `avi`, `gif`, `wav`, `mp3` and `aiff`. A different profile requires another fresh encoder session. Leave an existing session intact until its queue is proven safe to retire.
4. For a pending or uncertain reply use `--status <absolute-job-directory> wav` with the original key. Never repeat the submission to resolve an uncertain result. The driver validates identity, decoded content and the journal before recording a qualification. If a check fails, preserve the job and inspect that operation. Remove only the temporary grant once all work is safely reconciled.

## Deliver an After Effects render

The tested path uses one running minimized Premiere host for its adapter and one running minimized AME host. It can operate from Premiere Home. It requires no open Premiere project for file transcodes. A closed or ambiguous encoder requires a separate startup or identity check.

1. Follow the [composition selection procedure](../Ae/README.md). Reuse the saved AEP, exact composition ID and a verified render receipt. Use the current Premiere session for the client plan. The target has the original AEP path and the sequence identifier returned for that composition, such as `AE-COMP-17`.
2. For a verified image sequence, use `local.media.pack-frames` as step `pack` to produce a new silent movie. For an existing verified movie, select its original absolute path and digest.
3. Send `me.export.transcode` with `sourcePath`, `sourceSha256`, `presetPath`, `presetSha256`, `outputPath` and the expected media properties. Within the same plan reference `{"fromStep":"pack","field":"outputPath"}` and `{"fromStep":"pack","field":"sha256"}` for the two source fields. A file transcode does not start any queued item.
4. Follow `me.export.status` or the shared operation ID. The decoded media must match the requested properties. A silent video can have no audio stream or a stream of zero-valued samples, depending on the selected preset. Check the contract before publishing. A wrong preset digest, wrong target or changed queue is a blocker. Never switch to a second submission while the first one is unresolved.

## Submit a Premiere sequence

Use the selected project path, sequence ID, preset path and a vacant filename outside the toolbox. The example is a two-second silent portrait export. Omit media properties the brief leaves open. Specify one separate operation ID and output path for each deliverable.

~~~json
{
  "action":"enqueue",
  "operationId":"portrait-preview-01",
  "target":{"projectPath":"D:\\Media\\Cut.prproj","sequenceId":"<sequence ID>"},
  "presetPath":"D:\\Presets\\Portrait.epr",
  "outputPath":"D:\\Exports\\Portrait.mp4",
  "range":{"kind":"in-out","start":2,"end":4},
  "expect":{"width":1080,"height":1920,"videoStreams":1,"audioStreams":0}
}
~~~

* Use `{"kind":"full"}` for the full sequence. The bridge snaps custom ranges to the sequence frame rate and checks restoration of the original marks.
* Use `action: "start"` with `/export` for direct rendering. Both routes verify the active project and sequence before reserving a destination. Optional `projectSha256`, `presetSha256` and `sessionId` bind a job to the chosen saved file, preset and Premiere session.
* AME submission requires positive clean state by default. If the host cannot expose its dirty flag, the response is `SAVED_REVISION_UNCONFIRMED`. Only a deliberate live-sequence handoff can opt into `requireSaved: false`, with an explicit warning in `source.warning`. Explicitly dirty projects cannot submit to AME. Direct export reads the live sequence and can opt into `requireSaved: true`.
* `startQueue: true` returns `AME_SHARED_QUEUE_UNSAFE` before submission. If AME is idle, use its own controls when the entire queue is ready to start. `cancel` cannot target an individual job and returns `AME_PER_JOB_CANCEL_UNAVAILABLE`. This adapter preserves all other queue items.
* The observed Premiere file hash identifies the disk version at preflight. It cannot freeze linked footage, collaborative changes or a subsequent Adobe edit. Inspect the intended shot and sound after rendering.

## Check status or recover

~~~json
{
  "action":"status",
  "operationId":"portrait-preview-01",
  "target":{"projectPath":"D:\\Media\\Cut.prproj","sequenceId":"<sequence ID>"}
}
~~~

Keep Premiere running for encoder callbacks. Startup and `resume` reattach observers to unfinished AME journals. A lost submission reply is reconciled by the original monitor, session, output and Adobe job ID. Reusing the same operation ID with a changed request is a conflict. An unprovable session or job stays interrupted. Never send another export through a second route while an earlier submission may still be active.

Progress polling backs off during outages and stalls and has no six-hour cutoff. `lastProgressAt` uses Unix milliseconds. A status observation times out after 15 seconds. Pending jobs show `stalled` after 1 minute submitting, 2 minutes submitted, 30 minutes queued, 15 minutes rendering or 30 minutes verifying. The observer records a change of state or error, avoiding idle heartbeat writes.

For long deliveries record the original project path, operation ID, expected destination and the next edit. In a client and mode that allow a one-time follow-up, use the estimated remaining duration. Resume with `adobe_operations` or `operations --action status --projectPath <project> --id <id>`. Schedule the next check only while work is still advancing. On a stall or interruption, inspect the matching receipt. Do not re-submit. A host without a scheduling feature can wait or resume from the receipt. The desktop job can continue without model calls. A local observer test covers state persistence and does not certify any particular client's scheduler.

The verifier checks staged duration and requested `width`, `height`, `videoStreams`, `audioStreams`, `audioChannels`, `fps`, `videoCodec`, `audioCodec`, and `hasAlpha` with ffprobe, then decodes all requested media streams using FFmpeg. Channels and codec refer to the first stream of that type. Alpha reports pixel format support. It does not measure transparent pixels, content identity, silence or loudness. Mismatches keep the original stage and report expected and observed properties. A hard link or Windows exclusive move publishes a verified file without replacing another file. The journal records SHA-256 before publication. Post-publication report failures are warnings. A changed completed file blocks successful replay.

Color metadata is reported as `colorSpace`, `colorPrimaries`, `colorTransfer` and `colorRange` for the first picture stream. Missing declarations are null. For a tag-sensitive job set only the required fields in `expect`, using ffprobe names such as `{"colorSpace":"bt709","colorPrimaries":"bt709","colorTransfer":"bt709","colorRange":"tv"}`. Missing or contradictory tags block publication when required. Metadata comparison cannot verify graded pixels. Compare frames using a stated reference color space. Preserve untagged material unless the user requests a transform.

## Verification scope

Run `node --test tests/*.test.cjs` and the registered Python interpreter with `-I -B tests/test_transfer.py`. Record actual Adobe results separately from timeouts, interrupted submissions and worker simulations. The standalone AME contract is documented in `standalone.schema.json`. The direct composition result only covers the documented build combination. Check each standalone or EncoderManager path against its own live evidence. A handoff without a job ID cannot establish completion.

## Isolated Windows After Effects renders

The After Effects adapter uses `aerender-supervisor.cjs` for isolated movies and image sequences. A detached local supervisor compiles `RenderJob.cs` with the Windows .NET Framework x64 compiler in the job's `SK Runtime/Media Encoder/renders` directory. Older records can remain under `Me/runtime/renders`. The live state file is replaced atomically. A temporary sharing violation must only retry the status read. If the state stays busy, use the same ID to inspect it later. The code does not resubmit the render.

The worker starts suspended. Assignment and membership in a new Windows Job Object are verified before resume. A failed assignment stops that owned suspended process. Child workers stay in the job. Losing the last supervisor handle terminates that job. Refreshing a bridge client leaves the supervisor independent. The process writes status changes under `Me/runtime/renders/<operation hash>` and checks a per-job cancellation flag. Avoid removing that directory during work or recovery.

Use the authenticated AE endpoint `POST /render-control` with `projectPath`, the original `operationId` and `action` set to `status` or `cancel`. The first response may be `cancelRequested`. Only the owned Windows job can be terminated. The supervisor checks that active process count reaches zero before releasing the handle. Each expected output is opened with no file sharing and OPEN_EXISTING. A blocked reader or writer leaves `checkingOutputs` pending. Missing, busy, denied and free are distinct states. Inspect unresolved permissions or writers without forcibly clearing the reservation. An exit code of zero still needs media validation in the AE adapter. The supervisor cannot prove visual completeness or reconcile every last-frame cancellation race. Incomplete files stay in the individual staging directory.

For Windows process tests from this directory in PowerShell, set `$env:SK_TEST_RENDER_JOB='1'` and run `node --test tests/supervisor.test.cjs`. The tests use temporary Node workers, never Adobe. They cover pre-resume cancellation, an immediate child, an independent parallel worker, a file held open after cancellation and a late cancellation after exit. Adobe helper containment, client refresh during actual rendering, supervisor loss, frame-sequence outputs and last-frame races still need a dedicated host test.
