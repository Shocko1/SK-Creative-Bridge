# Premiere advanced editing

For routine cuts, begin with the [Premiere guide](README.md). Use the [command index](../COMMANDS.md) for action inputs and [the build matrix](../shared/compatibility-matrix.json) for version checks. These operations require a matching host, project and sequence.

## Read, preview, apply

1. Bind a saved local project and its active sequence. Read `pr.advanced.inspect` with `{"mode":"timeline"}` for clip IDs, exact tick strings, native links, locks and transitions. Track, component and parameter indices start at 0.
2. Call `pr.advanced.preview` with an `edit` object. Check the returned plan and `eligible`. Inspect the proposed IDs before a grouped edit. Use `return: "details"` only when you need the full result.
3. Call `pr.advanced.apply` on that same target with the identical input plus the returned `previewRevision`. Give the write a unique operation ID. Plans expire on change. A project edit takes a checkpoint, checks the target again, applies the change and checks it before and after saving.
4. If a response is uncertain, inspect the operation and checkpoint before continuing. A completed receipt is historical evidence. Refresh the current timeline before planning another edit. Never try another ID to repeat a write whose outcome is unknown.

The following preview input rolls a cut by 2 frames.

```json
{"edit":{"mode":"roll","nodeIds":["000f4244","000f4246"],"frames":2}}
```

Replace these example IDs with the two adjacent video clip IDs from the current inspect result. The bridge follows actual links and rejects a partial linked group. Do not add audio IDs to this roll.

## Timeline modes

| Mode | Fields inside `edit` | Effect and restrictions |
|---|---|---|
| `speed` | `nodeId`, `rate`, `reversed`, optional `maintainAudioPitch`, `useQE` | Apply one constant speed and direction to a linked group. Preview the available method and source range before applying. |
| `roll` | `nodeIds`, `frames` | Move the cut between 2 adjacent items on one track. Positive values move it right. |
| `slide` | `nodeIds`, `frames` | Select 3 adjacent items left to right. Move the center item intact and adjust both neighbors. |
| `ripple-trim` | `nodeId`, `edge`, `frames` | Adjust duration and shift downstream items. Positive extends. For `start`, the in point moves earlier while the timeline start stays fixed. For `end`, the out point moves later. |
| `close-gaps` | `startTicks`, `endTicks` | Close one exact whole-frame empty interval across every lane. Query the next gap again after the shift. |
| `link`, `unlink` | `nodeIds` | Link unlinked items on distinct tracks with at most 1 video item. Unlink only a complete native group. |
| `clip` | `nodeId`, `name` and/or `enabled` | Rename or toggle a timeline instance. |
| `nest` | `nodeIds`, `name` | Nest a complete region, including selected overlays and linked peers. Select every item intersecting that time span. A fresh temporary clone can supply marks for an unmarked partial region. Check the returned nested master and number of clips. |
| `multicam-angles` | `nodeIds`, `name` | Build a separate editable subsequence of synchronized stacked angles sharing identical video extents. It stays a regular sequence. |
| `switch-angle` | `nodeIds`, `nodeId` | Supply synchronized video IDs, then choose one of them to enable. Other listed angles are disabled. Audio is unchanged. |
| `track-name` | `type`, `track`, `name` | Rename a video or audio track. |
| `label` | `nodeId`, `label` | Change the project item's label, 0 through 15. This affects the source shared by instances. |

Roll and slide require the same linked track layout and adjacent cuts on each corresponding lane. Those cuts may be offset between lanes. Timing edits require sufficient media handles and reject unsupported rates, locked tracks and intersecting transitions. Ripple and gap edits refuse to split links, cross unrelated clips or silently move protected markers or captions. A grouped plan supports up to 900 timeline items, 200 selected IDs and 500 timing changes, subject to payload limits.

Use `pr.advanced.inspect` mode `multicam` with a clip `nodeId` to check a native multicamera master. Stacked-angle edits do not switch the active angle of a native multicamera master.

A partial nest preserves the original In and Out marks. If the host cannot safely create and remove a disposable working copy and marks are clear, stop before overwriting the sequence. For a layered nest, the bridge verifies a matching child for every selected source, verifies the destination overwrite and then removes the remaining selected instances on upper lanes without ripple. Missing tracks, changed identities, unselected overlaps, affected markers or captions and incompatible transitions block this workflow.

## Constant speed and reverse

Run `pr.precision.inspect-speed` with the video `nodeId`. Check `clipSpeed`, `timeRemap` and `nativeProbe`. The probe reads the matching QE lane. The default operation depends on [Premiere ClipSpeed support](https://github.com/AdobeDocs/uxp-premiere-pro-samples/blob/main/sample-panels/premiere-api/src/sequence.ts) in the running application. A worker update cannot add a missing host API.

Preview with `{"edit":{"mode":"speed","nodeId":"<video>","rate":2,"reversed":false,"maintainAudioPitch":true}}`. For reverse-only use the original rate and `reversed:true`. Apply only if `eligible` is true. The rate is a multiplier between 0.01 and 100. A rate of 2 doubles the speed. The new duration must be a whole number of sequence frames. The complete linked group must be unlocked, enabled, aligned to identical time bounds, drawn from one master and clear of transitions and other clips at the new end. The bridge verifies exact source bounds, links, direction, length, speed and unaffected items before and after saving. The pitch option is a request to Premiere. Check the audio separately.

Variable ramps and freeze frames require their own timing plan. Existing animated Time Remap keys block the constant-speed operation. When ClipSpeed is unavailable, the default preview reports ineligibility.

### Linked picture and sound with QE

Setting `useQE: true` explicitly selects an undocumented Premiere interface. The bridge checks the build rules and both tracks’ native method signatures. Eligible rates range from `0.1×` through `10×` and must yield a whole number of frames. Forward `1×` is a no-op and is refused. Reverse `1×` is supported when the preview succeeds. This route fixes the timeline start, disables pitch preservation and leaves subsequent items in place. For a ramp or freeze, consult the [retiming workflow](../Workflows/Media/Retime.md).

1. Use one saved, writable local project. Include its `documentId`, `projectPath`, active `sequenceId` and current `sessionId` in the target. Run `pr.advanced.inspect` with `{"mode":"timeline"}` and select the video ID.
2. Choose a full, forward 1× source with one linked video clip and one mono or stereo audio clip. Both must start at source In 0 and end at the original media duration. Use an online source without an attached proxy. The bridge checks stream timestamps and lengths, frame count and the sequence frame rate using `ffprobe`. A trimmed, merged, nested or multicamera source, unverified timing, a transition, a lock or an animated remap blocks the edit.
3. Preview one of the following inputs. Require `eligible:true`, `plan.adapter:"qe-linked-speed"` and the proposed duration. Apply the identical input with the returned `previewRevision` and a fresh operation ID.

This example requests 2× forward playback.

```json
{"edit":{"mode":"speed","nodeId":"<video>","rate":2,"reversed":false,"maintainAudioPitch":false,"useQE":true}}
```

This example requests 1× reverse playback.

```json
{"edit":{"mode":"speed","nodeId":"<video>","rate":1,"reversed":true,"maintainAudioPitch":false,"useQE":true}}
```

The bridge takes a checkpoint, changes the picture and checks the complete timeline. If the linked audio is still unchanged, it locates the audio again and updates that item once. A partial edit can remain in memory if either call fails. Stop on `uncertain` and inspect the operation and checkpoint before saving or retrying.

Check picture and sound together in `readback`. The bridge verifies their identities, direction, native rates, source limits, linked membership, start and end ticks, as well as unaffected clips. At slow rates, the host may report the original source limit as `outPointTicks`. The [speed verifier](src/clip-speed.cjs) handles those representations and checks the duration against the rate.

Render a short section and listen to it. Check that recognizable picture and audio events land together and in the right order. A successful timeline check alone cannot establish rendered timing or pitch.

## Proxy and audio

Read `pr.advanced.proxy-status` first. To change playback, send `pr.advanced.set-proxy` with boolean `expected` and `enabled`. The switch applies to Premiere as a whole. Restore the prior value after temporary use with a fresh operation ID and the currently expected value. Attaching and verifying a proxy file is a separate `pr.library.attach-proxy` operation.

`pr.batch.insert` accepts audio-only as well as audiovisual media. It checks mono, stereo and identified 5.1 or 5.1(side) streams. Stream count and channel count differ. Preserve the source channel layout unless a remap is requested. For a single 5.1 stream, use `"audio":{"trackCount":1,"channelMap":[1,0,2,3,5,4]}` inside the batch input. Each output channel takes its source from the corresponding zero-based entry. A 6-entry permutation with one stream creates a separate PCM24 media file under the editing job's **SK Media / Channel Maps**. Keep that file with the project as a source asset. A standalone input produces a WAV. An input with synchronized video uses a MOV with copied video when the codec is supported. Unsupported offsets or changed video metadata stop the operation. A decoded channel digest must match the requested order before insertion. Inspect `channelRouting` for the paths and digest. This check covers the inserted source file. Check track routing and exported audio separately. Stereo stream mapping uses the existing Premiere interpretation controls and can affect other instances.

For an audio transition use `pr.audio-transition.preview` followed by `pr.audio-transition.add`, or `preview-remove` followed by `remove`. Bind the returned revision. Use `nodeId`, `edge`, `frames`, optional `adjacentNodeId` and the exact `transitionName` of `Constant Power`, `Constant Gain` or `Exponential Fade`. Availability depends on the host and the selected edge.

## Effects, text and transcripts

Check that the bundled UXP worker has connected. Use the relevant inspect mode before applying an edit, then read the result back from Premiere. Some hosts expose a parameter for reading only.

- Inspect `effects` with a `nodeId`. Save selected non-intrinsic components in application order with `pr.advanced.save-chain` and `nodeId`, `indices`, `outputPath`. Use a new job-local JSON file. The recipe records effect identities, controls, supported values, relative keyframe ticks and interpolation. Unknown units or versions remain null. This format is specific to SK.
- To append a recipe, preview and apply `{"edit":{"mode":"apply-chain","nodeId":"<destination>"},"sourcePath":"D:/Edits/style.json"}`. Inspect geometry differences and unreadable controls. Set `allowDifferentGeometry` or `allowMissingControls` inside `edit` only if approved. Keys must fit the destination.
- For `reorder-effects`, supply `nodeId` and an `order` permutation of a consecutive non-intrinsic group by index. For indices 2 and 3, pass `[3,2]` to swap these effects while retaining the following chain. Middle insertion requires an available component insertion action. For `bypass-effect`, supply `nodeId`, `componentIndex` and boolean `bypass`. The effect must expose a static Bypass control.
- Inspect `text` with `nodeId`, `componentIndex` and `propertyIndex`. Use the same fields inside the `text` edit plus any supported changes to `text`, `fontName`, `fontSize`, `bold`, `italic`, `allCaps` or `smallCaps`. The control must expose a static typed text value. Some native graphics and caption items do not expose this value. For mixed styling, inspect first. Premiere collapses formatting on replacement. Only with explicit approval to lose run styling, send `collapseStyles:true` alongside `text` and omit style changes.
- Inspect `transcript` with `nodeId` and optional `locale`. To import, set `edit.mode` to `transcript`, include the source clip `nodeId`, and pass the Premiere-format JSON file as `input.sourcePath`. Use Adobe's [Premiere transcript schema](https://github.com/AdobeDocs/uxp-premiere-pro-samples/blob/main/sample-panels/premiere-api/assets/transcript_format_spec.json). Include language, speakers, segments, timings and word metadata. Check returned words after the write. Import affects the source. Preserve the original transcript. Replacing it requires explicit `replaceTranscript: true`, `canReplace:true` and a matching readback from the parsed segments before any write. A successful transaction without matching saved words remains unconfirmed. Do not retry an uncertain import. Inspect the source again, review its checkpoint and keep the original JSON available.

## Markers and settings

Use `pr.markers.add` with `name` and `startTicks`. Add a `nodeId` to interpret the time within a straight, forward, normal-speed source occurrence. The resulting marker belongs to the sequence. Optional `values` include `comments`, `colorIndex` from 0 to 7, `durationTicks`, and `markerType` of Comment, Chapter, Segmentation or WebLink. WebLink requires an HTTP(S) `url` and accepts `frameTarget`.

To target a source marker, use `"scope":"source"` and `"sourceItemId":"<master>"` on **every** marker request, including list, findOne, add, preview and apply. The master ID is the clip's `master` in the advanced timeline inventory. Omit `nodeId`. Times now refer directly to that source, bounded by its current Out. The source marker can appear in other occurrences of that master. A changed source path or Out invalidates a pending preview. Sequence scope remains the default.

Use `pr.markers.preview-change` then `pr.markers.change`. Supply `mode` of `update` or `remove` with `guid`. An update can change name, start, end or duration and marker properties. Choose either `endTicks` or `durationTicks`. For `clear`, provide `fromTicks` inclusive and `toTicks` exclusive with an optional `colorIndex`.

Read `pr.library.inspect` and check `sequence.settingsSupport.writable`, `unavailable` and `paired` before `pr.library.update-settings`. A writable field has matching host controls. The host can still reject an unsupported value, so require the saved readback. In addition to frame dimensions, rate, pixel aspect and zero point, available fields can include `maximumBitDepth`, `maxRenderQuality`, `compositeInLinearColor`, `editingMode`, `previewCodec`, `previewFileFormat`, paired `previewWidth` and `previewHeight`, `videoFieldType`, `audioDisplayFormat` and `videoDisplayFormat`. Use values supported by this host and read them back. Display format values are numeric codes. On builds using `TimeDisplay`, the worker reads and sets its `type`. Linear compositing is a separate choice from working color space.
