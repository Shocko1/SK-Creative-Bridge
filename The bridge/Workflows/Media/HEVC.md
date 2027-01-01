# Local HEVC delivery from a verified ProRes 422 export

Media Encoder 27.0.1.6 rejected the HEVC preset via composition scripting. Resolve an earlier operation before switching routes.

Use this explicit local option only when a software encode is acceptable. It does not use an Adobe preset or qualify the direct Media Encoder route. Never send a second export to work around a missing reply.

1. Check the completed ProRes receipt for the intended composition and delivery. Copy its absolute `outputPath` and `sha256`. The operator selects the receipt. The command compares its supplied digest with the file. It does not scan project history.
2. Choose a fresh MP4 name in the same external editing job. The parent must exist. SK must have read and export access. Keep input and output outside SK Runtime, SK Temporary, SK Checkpoints and SK Logs.
3. From the toolbox root, run the command below with the receipt values and the new file path.

~~~powershell
& '.\Tools\In use\Node\node.exe' '.\The bridge\Workflows\Media\hevc.cjs' $receipt.outputPath $receipt.sha256 'D:\Job\Delivery\Final-HEVC.mp4'
~~~

Input is a progressive SDR QuickTime ProRes 422 (`apcn`) MOV with even picture dimensions and one mono or stereo PCM track. FFmpeg uses libx265, CRF 20, medium, 8-bit 4:2:0, `hvc1` and AAC at 48 kHz / 192 kbps. It encodes the selected picture and sound only. No extra metadata, caption tracks or timecode are requested.

Success includes `verified: true`, `adobeDirect: false`, the output digest, stream details, decoded frame count and a job-local receipt. Repeating the same command checks the saved result and returns `replayed: true` without re-encoding. A mismatched digest, an unrelated job or an existing unowned output stops publication. For `LOCAL_HEVC_RECONCILE_FIRST`, inspect the matching record in `SK Runtime/Media Encoder/local-hevc` and the private stage before any further attempt. Keep the original MOV.


## Interrupted publication

Run the same command again with the same source, checksum and destination. A guarded ready receipt can finish publication without re-encoding. Recovery verifies the original reservation, private stage, file identity, digest, media streams and decoded frame count. A verified result returns `replayed: true` and `reconciled: true`. Recovery of a completed record with an outstanding reservation uses the same checks.

If you see `LOCAL_HEVC_BUSY`, a publisher already holds that destination. Let it finish. A receipt from a previous unguarded version, an ambiguous partial encode, a changed file or an unowned claim cannot authorize recovery. Keep the source, receipt, stage and destination intact for review. Never clear a reservation to force another encode.
