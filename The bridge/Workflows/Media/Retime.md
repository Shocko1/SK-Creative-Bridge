# Retiming one local video shot

Use this workflow for an approved speed change when the editor needs rendered media, such as a speed ramp with matching audio. If the user wants editable Premiere timing, check the native speed operation first. This helper creates a separate QuickTime movie. It never starts Adobe, modifies the source, imports a file, moves another clip or ripples a sequence.

## Preview, create and check

1. Use the existing project folder and a fresh output name in a writable media subfolder. The JSON plan and input need SK read access. The existing output directory needs SK export access. Follow the project grant instructions in the root README. Never grant access to an entire drive.
2. Write a small UTF-8 JSON plan inside that project, for example `D:\Video 1\retime-preview.json`. Time values are seconds relative to the source file and the end is exclusive.

~~~json
{
  "mode": "preview",
  "kind": "ramp",
  "sourcePath": "D:\\Video 1\\Media\\drive.mp4",
  "outputPath": "D:\\Video 1\\Derived\\drive-ramp-01.mov",
  "startSeconds": 10,
  "endSeconds": 14,
  "rate": 0.5,
  "endRate": 1.5,
  "fps": "30000/1001",
  "preservePitch": true
}
~~~

3. Run the preview once. It probes the input and hashes the source, settings and destination. It creates no media. Check `status`, `planSha256`, `seconds`, `frames`, `channels` and the destination before proceeding. A preview reads the entire source for integrity.

~~~powershell
Set-Location -LiteralPath '<path-to-repo>'
$node = '.\Tools\In use\Node\node.exe'
$helper = '.\The bridge\Workflows\Media\retime.cjs'
& $node $helper 'D:\Video 1\retime-preview.json'
~~~

4. For an authorized render, save a second JSON plan with the same fields. Replace `"mode": "preview"` with `"mode": "create"` and add `"confirm": "<the returned planSha256>"`. Run the command once.

~~~powershell
& $node $helper 'D:\Video 1\retime-create.json'
~~~

5. Require `status=success` and `verified=true` for a new movie, or `reused=true` for a matching file. Check the shot boundaries, cue sync and the transition by ear and eye. Import only the verified movie into the intended project using the normal bridge workflow. Recheck sequence target, intended duration, linked audio and overlap before editing. Keep the original accessible.

The movie has a sibling `.mov.sk-retime.json` receipt. Repeating the same plan reuses the file only when the plan and the full destination hash still match. `RETIME_PLAN_CHANGED` requires a new preview. `OUTPUT_EXISTS` means the destination or its receipt already exists without matching evidence. Inspect both, then choose a fresh name when appropriate. Never overwrite an earlier result. If the process stops, inspect the receipt and the exact job's `.sk-retime-...` directory before retrying. Avoid concurrent creates for one destination.

## Choosing the operation

| `kind` | Timing fields | Picture and sound |
| --- | --- | --- |
| `speed` | `rate` required | A factor of 2 plays twice as fast. A factor of 0.5 doubles duration. |
| `reverse` | Optional `rate`, default 1 | Plays the selected range backwards including all audio tracks. |
| `hold` | `startSeconds` and positive `holdSeconds` | Repeats the first decoded frame at or after the requested point. Retains silent audio tracks when present. Omit rate, end, and pitch fields. |
| `ramp` | `rate` and different `endRate` | Speed changes linearly over output time. The video and audio follow the same curve. |

- Use positive rates between 0.125 and 8. The default range starts at 0 and runs to the end of the video. A ramp's ideal duration equals twice the selected source duration divided by the sum of the two speeds. The output rounds to the nearest whole frame. The returned rates include the corresponding small adjustment to fit the shot.
- The default frame rate comes from the source's average frame rate. Supply `fps` as a string such as `"30"` or `"24000/1001"` for precise sequence matching, especially for variable frame rate input. The output has a fixed rate in the range 1–240. Slow motion repeats frames. Fast motion skips frames.
- `preservePitch` defaults to `true`. Set it to `false` to let pitch rise or fall with speed. The [Rubber Band audio filter](https://ffmpeg.org/ffmpeg-filters.html#rubberband) follows the ramp in small steps, with at most 5,000 control points per track. Audio is padded or trimmed to the output sample count. Extreme rates, short cuts and percussive sounds merit a listening check. Silence is intentional on a hold.
- FFmpeg reads one local, upright, progressive, opaque SDR video with even dimensions and zero or more mono, stereo or identified 5.1 tracks. Use MOV, MP4, M4V, MXF, MKV, WebM, AVI, M2TS or MTS input. Prepare rotated, interlaced, HDR or alpha footage separately. A shot with no audio stays silent with no audio stream. Subtitles, chapters, source timecode and additional metadata are excluded.
- Output uses ProRes 422, 10-bit 4:2:2 video and separate 48 kHz, 24-bit PCM audio streams. Leave adequate local free space. The helper checks decoded timestamps, frame count, duration, geometry, audio layout and sample counts. These checks establish structural timing. They do not grade artistic quality.
- The [reverse filter](https://ffmpeg.org/ffmpeg-filters.html#reverse) buffers frames. The helper splits large ranges into backwards video pieces, which may need roughly twice the movie's disk space during assembly. `SPLIT_REVERSE_AUDIO_RANGE` asks for shorter shots because the estimated decoded reverse audio exceeds 512 MiB. Assemble those pieces in reverse order. For timing-critical audio or unusual variable-rate sources, check the joins.

The CLI needs the installed FFmpeg and FFprobe from `Tools/tools.json`, including `prores_ks`, `rubberband` and file-based filter graph support. Media stays on the local machine.
