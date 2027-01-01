# Local media workflows

For software HEVC delivery from a verified ProRes 422 intermediate see [HEVC delivery](HEVC.md).

Use the project's authorized job folder. Keep the source unchanged and write new files beneath the job. For a rate change involving sound see [Derived retimes](Retime.md). For an editable picture with Premiere audio left in place see [Dynamic Link](../Dynamic%20Link/README.md).

## Generate a proxy and optionally attach it

The proxy is a smaller Apple ProRes Proxy movie. It reduces decoding work without moving the original. This tool uses local FFmpeg, the current SK project grants and the installed Premiere adapter. It requires source read and output export access. Attaching also requires an authorized, saved Premiere project, a unique master item and edit access.

1. Choose the master using `pr.library.list-media`. Confirm the master path, project/document/session identity, permissions and absence of an unrelated proxy with `pr.library.proxy-status`. Do not change a shared master without permission for all affected sequences.
2. Put a plan like the one below inside the job folder. Use the real physical source and a fresh absolute MOV destination. Create the destination folder first. Choose a divisor of 2, 3, 4, 6 or 8. Check the exact preview dimensions.
3. Run the command with local Node. Choose `create` to produce only the file. Choose `attach` with the additional fields below to generate or verify the file and link it to the selected master. Preserve the same operation ID across recovery. If a send was deferred, inspect its status before using `resume: true`. Reconcile an uncertain dispatch first.
4. Inspect the proxy path on the intended master. Use Premiere's proxy display control separately. Verify that the online original is still available before final delivery.

~~~json
{"mode":"preview","sourcePath":"D:\\Job\\shot.mp4","outputPath":"D:\\Job\\Proxies\\shot.mov","den":2}
~~~

~~~powershell
$sk = '<path-to-repo>'
& "$sk\Tools\In use\Node\node.exe" "$sk\The bridge\Workflows\Media\proxy.cjs" "D:\Job\proxy.json"
~~~

Attachment fields in the same plan:

~~~json
{"mode":"attach","operationId":"job3-master2-proxy","itemGuid":"<master GUID>","target":{"projectPath":"D:\\Job\\Edit.prproj","documentId":"<document ID>","sessionId":"<Premiere session ID>"}}
~~~

SK checks source and output digests, physical paths, duration, decoded picture timestamps including variable frame rates, timecode, aspect, orientation, audio streams and channel layouts. The JSON receipt beside the proxy proves which master produced it. A changed source, an unrelated existing file, unsupported topology, a nonmatching timestamp or an existing different proxy stops the operation. The verified file may still exist after an attachment failure. Keep the receipt for reuse. Publication uses a same-folder hard link on a supporting filesystem. A successful file generation alone never proves that Premiere attached it.
