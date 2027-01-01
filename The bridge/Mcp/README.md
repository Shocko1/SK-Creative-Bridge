# SK over MCP and CLI

Both interfaces run the same typed actions. The [first-use checklist](First-use.md) covers opt-in configuration, missing tools and client reloads. The chat host starts a local Node child using the [standard input and output transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). The private Adobe adapters use their own connections on the local machine. Leave session credentials in the user profile. Never attach them to requests or plans.

| MCP tool | CLI verb | Typical use |
| --- | --- | --- |
| `adobe_state` | `state` | Determine active app, session, project, sequence and pending client work. |
| `adobe_help` | `help` | Look up a topic or the fields and working shape of one action. |
| `adobe_execute` | `execute` | Execute a short action or a plan. Hand off large plans by reference. |
| `adobe_operations` | `operations` | Check, wait, page or reconcile by the original operation ID. |

Compare `client.version` in state to [package.json](package.json) and check `client.catalog`. For a running client that predates this installation see the [upgrade check](First-use.md#upgrade-check). Check the separate [Premiere UXP manifest](../Pr/uxp/manifest.json) before using an updated panel. A host can stay connected to the previous worker until reloaded.

## Choose the smallest useful request

Check state and choose the required IDs in chat. Use a local script for repetitive calculations and file-based plans. Use either interface for the next operation on the same job. Keep the same ID if the response may be lost. A small operation can finish in a single call.

Use `return: "summary"` for routine work and `return: "details"` for proof, controls or troubleshooting. With no explicit selection, a small single read can include the result. Page larger reads and keep detailed outputs in the job. The agent decides when evidence warrants more detail.

## PowerShell

~~~powershell
$root = '<path-to-repo>'
$node = "$root\Tools\In use\Node\node.exe"
$cli = "$root\The bridge\shared\cli.cjs"
& $node $cli state --app all
& $node $cli help --app pr --topic project
& $node $cli help --action pr.project.import-media
& $node $cli help --app pr --topic markers --capabilities --limit 5
~~~

For an already authorized job, use the existing folder grant. For a new authorized job use its actual directory. A separate media library can receive read access alone. Check current permissions first. Never grant a whole drive, the toolbox or the shared library.

~~~powershell
$job = 'D:\Edits\Example'
& $node $cli grant $job read,edit,export
$file = Join-Path $job 'plan.json'
& $node $cli execute --file $file --preview --summary
& $node $cli execute --file $file --details
$sha = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
@{planFile=$file;planSha256=$sha;return='summary'} | ConvertTo-Json -Compress
~~~

The last line prints a compact MCP request for the identical local plan. Write a fresh file for a different edit. File references bind to the SHA-256 of the exact bytes. A path containing spaces is a single argument. The registered MCP schema is version 2.

~~~json
{
  "schemaVersion": 2,
  "operationId": "job-001",
  "target": {"projectPath":"D:/Edits/Example/Cut.prproj"},
  "action":"local.media.probe",
  "input":{"sourcePath":"D:/Edits/Example/source.mp4"},
  "return":"details"
}
~~~

## Action checks

Ask `adobe_help` for one action, or run `help --action pr.project.import-media` on the CLI. Check `adapter`, `previewMethod`, `historyCapture` and `availability`. An unverified build still needs a preflight. For a quick offline description pass `live: false` or `--offline`. A validated request alone cannot establish the result of an edit.

For a coverage review add `capabilities: true` to a help request. Use `app`, `topic`, `offset` and `limit` to narrow the page. Each entry shows access, keyframe support, expected viewer or selection use, disk effects, window risks, the current blocker and known build evidence. The default topic view stays small. The optional native adapter request is `POST /capabilities` with `{"catalog":true,"app":"pr","limit":10}` through the authorized client. Use `app: "me"` on the Premiere adapter for encoder actions.

The cache holds only example templates keyed by server version, catalog, app build and action. Every live page checks the host again. A row marked `live-fixture` refers to specific cases on that build. For actions with multiple modes, check the exact mode and native controls in a preview. `lastVerifiedAt` records a dated acceptance entry where available. A missing date means the retained evidence did not establish it. Empty host state and an unavailable host are different. Check `openProjects` for Premiere tabs when available, confirm the active project and refresh identifiers after switching.

### What preview proves

| Evidence | Scope |
| --- | --- |
| `native-preview` | A host preview or preflight checked the supplied request. |
| `live-readback` | A targeted host read checked current state, such as the timeline revision. |
| `identity-only` | The current project and applicable IDs matched. Change details come from the request. |
| `input-only` | Only local validation and an estimate were possible. |

Check `last.previewEvidence` in a summary or `result.verification` in details. Preview cannot prove a later save or simulate a complete render. A lost preview can be reconciled in `phase: "preview"` without looking up the applying operation.

### Local clients

The [Node SDK](../shared/sdk.cjs) and [Python adapter](../shared/bridge_client.py) expose the same named methods in `methods`. Use [the generated names](schemas/bindings.json) only when building a local integration. Node dispatches in the current process. Python submits one complete plan per CLI process. Build batches for repetitive work and keep large results in job files.

~~~javascript
// From the toolbox root, with target taken from an authorized live state.
const sk = require('./The bridge/shared/sdk.cjs');
const receipt = await sk.methods.pr_markers_find_one({name:'Intro'}, {target});
~~~

The CLI accepts a single JSON document on standard input or an authorized local JSON file. Keep the same operation ID across all clients. The 16 MiB limit applies to both CLI document sources. A file reference passed through MCP requires its exact SHA-256.

## Operation-specific recovery

For an edit that needs a reversible saved pair, save the project first. Bind the project path and current session. Set `captureHistory: true` in the execute request or add `--capture-history` to the CLI call. Keep the operation to one project and end an After Effects edit with `ae.project.save`. Capture adds two project copies. Inspect `history.before`, `history.after`, `history.changed` and any `history.code` in the result. An incomplete pair cannot be used for undo and redo.

To recover the saved state before or after that operation, use `adobe_operations` with `action` set to `undo` or `redo`, the original `id` and its exact `projectPath`. Use `checkpoint-restore` for the saved before-copy if the operation was interrupted. The first call previews the destination. Check `restoredPath`, `projectAdvanced` and `plan`. When the owner requests the recovery, repeat those arguments with `confirm` equal to that plan digest. Reinspect the preview if anything changes.

~~~powershell
& $node $cli operations --action undo --id job-001 --projectPath "$job\Cut.prproj"
~~~

The bridge verifies a separate sibling file and leaves the original and the editor's Undo stack untouched. The [Premiere transaction interface](https://github.com/adobe/premierepro-types/blob/main/src/premierepro.d.ts#L2944-L2956) accepts an undo label. The label cannot prove who owns the current top entry after other work. SK returns `nativeUndo: false` and the verified project hashes. Reopen the recovery copy only when intended. Checkpoints capture project files. They cannot reverse changes to external media, installed templates, export files or queues.

## Work and recovery

- One editor per plan. Premiere and its Media Encoder adapter share a session. Cross-editor work such as Dynamic Link uses the [coordinator](../Workflows/Dynamic%20Link/README.md). Rebind the target after document switches.
- Inline plans accept 2,000 steps. A local file can contain up to 100,000 steps and 16 MiB. Each dispatched step is limited to 1 MiB. Native insertion takes at most 500 clips per request, reduced only when the size limit requires. Use `{"fromStep":"pack","field":"outputPath"}` for a previous scalar. No arbitrary code is accepted.
- Preview validates access and input. Batch insertion and selected AE actions have additional host checks. Preview never guarantees that the editor or all source files will be unchanged later. A plan can finish partially. Check `stage`, `count`, `last` and `problem`.
- Request `attachedOnly: true` or use `--attached` to defer known window transitions, explicit saves and rendered frame requests. Explicit `pr.host.launch`, `ae.host.launch` and `me.host.launch` with `strict: true` reuse only a suitable minimized process. Check the actual connection afterward.
- To continue an attached-only deferral after the user permits a possible interruption, verify the live project and read the original receipt. It must be `partial` with `problem.dispatched: false` and no unresolved native step. Submit the same ID, target, actions and inputs with `resumeWithWindows: true` in the MCP request, or `execute --file plan.json --resume-with-windows` in the CLI. This single call still checks fullscreen use, recent input, editor identity, dialogs and minimization. An explicit `input.strict: true` remains strict. Keep the one-time permission outside plan files. A missing receipt, uncertain send or changed request blocks execution. Repeating the successful call returns its recorded result.
- For a pending delivery keep the local observer running. When supported and permitted, schedule one return near the estimated finish. Inspect the same job and arrange one more check only if needed. Never schedule a recurring loop. Otherwise use one long wait when available. A status read never submits the job again. Review any unknown outcome against the original receipt. A historical success describes the recorded request. Inspect current project state before editing further.
- If the client disconnects after verified steps, reconcile the current operation first. Resume the exact request with `resume: true` only if the remaining work can be established. Keep a new ID for a new edit. Stop on ambiguous ownership, changes to a saved project or a failed verification. See [record locations](../../README.md#data-and-recovery).

~~~powershell
& $node $cli operations --action status --id job-001
& $node $cli operations --action wait --waitMs 10000 --id job-001
& $node $cli operations --action reconcile --id job-001
~~~

Use `revoke` with the authorized directory only when removing its grant is intended. A developer can use `operations --action audit-applying` to examine old work. Routine sessions skip that audit.

[Registered actions](../COMMANDS.md) · [Codex example](config.example.toml) · [Other clients](mcp.example.json)
