# Premiere Pro bridge

Start with the [project setup](../../README.md). For editing, use the [shared MCP tools and command-line client](../Mcp/README.md). The [command index](../COMMANDS.md) lists accepted inputs. [Advanced editing](ADVANCED.md) covers speed changes, grouped cuts, proxy settings, effects, text, transcripts and markers.

## Connect and identify the target

The background Common Extensibility Platform (CEP) extension handles local requests and ExtendScript calls. The Unified Extensibility Platform (UXP) worker handles operations requiring newer Premiere APIs. The visible **SK** panel is optional. Its appearance depends on the saved Adobe workspace. A responsive CEP panel alone cannot confirm that the worker is connected.

1. Run `pr.host.launch` or use `.\launch.ps1 -RequireUxp` from this directory to check the worker during startup. To open an existing project with the launcher, pass `-ProjectPath` and the absolute path to a `.prproj` file. Save ongoing work before installing extensions or restarting Premiere.
2. Inspect `adobe_state`, then `pr.project.status`. Match the current session, project path, document and active sequence to the intended target. A missing response or path cannot establish that the editor is empty.
3. Read `pr.precision.capabilities` and the [build matrix](../shared/compatibility-matrix.json) for gated operations. Check the relevant preview on the installed version before writing.

If the Home view appears blank, inspect the reported workspace before sending an edit.

| Workspace | Next check |
|---|---|
| `empty` | Confirm Premiere reports zero open documents before opening or creating a project. |
| `projectWithoutSequence` | Inspect the project tree and activate the intended sequence. |
| `unsavedDocument` | Resolve the save location with the editor before switching. |
| `activeSequence` | Check the sequence ID, source availability and a composed frame. |
| `unknown` or timeout | Check the bridge connection and pending prompts. Pause mutations. |

For low-level diagnostics, `node client.cjs state` reads the current Premiere session. The loopback endpoint and credentials in `%LOCALAPPDATA%\EditWithAI\Pr\session.json` are private. Keep the file out of bug reports, job bundles and commits.

## Projects and recovery

- Use `pr.project.create` or `pr.project.open` with the exact target path. Read `pr.project.tree` for bin and item IDs and its revision before importing or moving media. Use `pr.library.inspect` to check sequence properties.
- Use `pr.sequence.create-empty` with a unique name and a locally available `presetPath` or compatible `sourcePath`. Supply `expectedSettings` to check frame dimensions, timebase and track counts. Verify the active sequence after `pr.sequence.activate`.
- Save with `pr.project.save` and confirm the intended file and revision. Use `pr.history.create` for a checkpoint of the saved file. `pr.history.list` and `pr.history.inspect` identify the checkpoint. `pr.history.restore` creates a sibling copy. Unsaved changes remain outside disk checkpoints.
- Assign a unique `operationId` to each write. After a disconnect, inspect the operation, current project and saved evidence. For a supported replay, retain the exact ID, target and input. A fresh ID can duplicate a write. Keep any unresolved lock or worker claim until you know the outcome.
- Preserve the job's `SK Runtime`, `SK Checkpoints` and `SK Logs` for recovery and diagnostics. Check save evidence and outstanding work before requesting `pr.project.close`.

## Insert a batch

Run `pr.batch.preflight` first. The following JSON is the action's `input`. Supply the current sequence target separately. Replace the example path with a permitted local source.

```json
{
  "destination": {"kind": "seconds", "seconds": 15},
  "clips": [{"sourcePath": "D:/Example/Source.mp4", "in": 2, "out": 7}],
  "markers": false
}
```

Review the result, then submit the same input and target to `pr.batch.insert` with a fresh operation ID. The example selects seconds 2 through 7 of the source for placement at sequence second 15. Source handles snap to source frames. Timeline positions and planned durations snap to sequence frames. Occupied destination ranges block batch insertion. Use `pr.timeline.place` for a supported overlay on selected tracks.

Other destination choices are a unique named marker, such as `{"kind":"marker","name":"Intro","offsetSeconds":0}`, or an append request, such as `{"kind":"append","expectedEnd":42.35}`. Replace the sample number with the current `appendEnd` from `pr.timeline.inspect`. It includes the last picture or sound item. Refresh the boundary on `STALE_APPEND_END`.

The insertion engine accepts 1–500 clips per request. It groups native calls into chunks of up to 10 clips and 64 KiB. At chunk boundaries it saves after 50 changed clips or 45 seconds, whichever threshold is reached first, and saves at completion. A slow host call can extend the interval. After partial success, reconcile the saved position, media inventory and actual timeline before resuming.

## Edit an existing timeline

Read `pr.timeline.inspect` in pages. Use the current revision, clip `nodeId` values, track indices starting at 0 and the exact tick strings returned by Premiere. Inspect again when another edit changes the sequence.

| Goal | Actions and checks |
|---|---|
| Cut a linked pair | Inspect `pr.linked.inspect`. Preview with `pr.linked.preview` at an interior whole-frame position in `ticks`. Send `pr.linked.cut` with the same node, time and returned `previewRevision`. Check both link groups and retained neighbors. |
| Leave a gap | Use `pr.items.preview-remove` with `mode: "leave-gap"`. Check the selected IDs and surviving linked peers. Pass the preview revision and any `preservePeerIds` to `pr.items.remove`. |
| Close the deleted range | Use `pr.items.preview-ripple-delete` then `pr.items.ripple-delete` with every linked member. Check shifted items, sync locks, markers, captions and transitions. |
| Move or trim | Use `pr.geometry.trim` with the revision and operations. Separate moves from source-handle changes. Include all linked members and preserve relative offsets. |
| Move between tracks | Use `pr.tracks.inspect` then `pr.tracks.move` with the revision and `{"nodeId":"<id>","toTrack":1}` entries in `operations`. Use existing compatible tracks. Check locks, collisions and transitions. |
| Edit a parameter | Discover identities with `pr.parameters.inspect` before `pr.edit.set`. Match component and property indices and names. Inspect any existing keys before changing animation. |
| Use a graphic or effect | Inspect exposed controls and supported value types. Supply a locally available template for motion graphics. `pr.effects.saved-preset-status` only checks availability by name. |

## Audio and captions

Batch inserts respect the current Premiere source interpretation. For selected tracks, the optional `audio` object accepts a stream count and per-track settings. Check channel layout and the resulting mix separately. [Proxy and audio](ADVANCED.md#proxy-and-audio) explains stereo mapping, discrete 5.1 routing and transitions.

1. Select an audio clip and call `pr.audio.preview-duck` with positive `reductionDb`. Supply approved tick intervals or a different `dialogueTrack`. Track-based detection uses clip boundaries and includes silence within clips.
2. Review the proposed keys and conflicts with existing automation. Apply with `pr.audio.duck-audio` using the same inputs, target and returned `previewRevision`.
3. Inspect the saved keys and measure the delivery with `local.media.inspect-mix`. Listen to transitions and dialogue in context.

For `pr.captions.insert`, supply the approved subtitle `sourcePath`, a local `reviewPath` and the current `revision`. The [caption utility](../../Tools/Project/analysis/captions.cjs) records approved wording, source mapping and timing evidence. Regenerate the review and subtitle digest after changing the edit. Check timing against the actual audio and inspect the rendered text.

## Preview and export

- Request composed images with `pr.frames.preview`. Keep output names unique and check dimensions, decoded pixels and playhead restoration. The worker processes up to 12 frames per native batch.
- Use `pr.export.start` with a local Adobe `.epr` preset, an unused production output path and `range` set to `{"kind":"full"}` or a supported frame-aligned In/Out range. Check expected dimensions and stream counts. Preserve the returned job identifier for `pr.export.status`.
- For a long render, schedule one follow-up near the expected finish if the client supports it. Check the same job and schedule another one-time check only while needed. Inspect the verified file before delivery. Preserve the staged output if publication is interrupted.
- See the [Dynamic Link workflow](../Workflows/Dynamic%20Link/README.md) for linked compositions and the [Media Encoder guide](../Me/README.md) for preset selection, queue state and delivery checks.

## Contributor checks

See [development and tests](../../Development/README.md). Run offline checks separately from tests that control Premiere. Use disposable media and an empty test session for live changes. Verify the saved result after reopening, including both audio and picture when the edit affects timing.
