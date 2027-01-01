# Verifying a change

Use a fresh clone on Windows, outside any production media tree. [Run the base setup](../README.md#get-started) first. The core suite needs the registered local tools. For the numerical camera tests, run `setup.ps1 -SetupCameraEnv` with 64-bit Python 3.11. Leave Adobe closed for the offline suite.

## Why these files ship

The [qualification module](../The%20bridge/shared/qualification.cjs) checks the exact adapter, host build and test sources. In particular it reads [the linked-cut fixture](tests/live-build.cjs) and [the direct-format fixture](tests/live-direct-formats.cjs). Removing or modifying them can invalidate evidence for those operations. The rest of the tests let contributors exercise the bridge without using a real project.

## Offline suite

Open PowerShell at the repository root. Use a disposable copy of the checkout and a fresh shell. These settings isolate scratch data and local application records for this shell only. Test files generate synthetic clips, render frames and start loopback servers. A few tests need a physical directory on a local disk that supports hard links.

~~~powershell
$root = (Get-Location).Path
$node = "$root\Tools\In use\Node\node.exe"
$py = "$root\Tools\In use\Python\python.exe"
$camera = "$root\The bridge\Ae\env\Scripts\python.exe"
$work = Join-Path (Split-Path $root) ("sk-check-" + [guid]::NewGuid().ToString('N'))
$env:TEMP = $env:TMP = $env:TMPDIR = "$work\temp"
$env:LOCALAPPDATA = "$work\local"
$env:APPDATA = "$work\roaming"
$env:USERPROFILE = $env:HOME = "$work\user"
foreach ($dir in @($env:TEMP,$env:LOCALAPPDATA,$env:APPDATA,$env:USERPROFILE)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
}
$env:SK_TIME_BOX = $env:SK_TEST_BOX = $root
$env:SK_TEST_PYTHON = $py
$env:OPENBLAS_NUM_THREADS = '1'
$env:SK_TEST_RENDER_JOB = '1'
$env:Path = "$root\Tools\In use\Node;$root\Tools\In use\Python;$root\Tools\In use\FFmpeg\bin;$env:Path"

& $node 'Development/build-commands.cjs' --check
if ($LASTEXITCODE) { throw 'Action index differs from source' }
& $node 'The bridge/Mcp/probe.cjs'
if ($LASTEXITCODE) { throw 'MCP probe failed' }
& $node --test --test-concurrency=2 --test-reporter=spec 'The bridge/Pr/tests/*.test.cjs' 'The bridge/Ae/tests/*.test.cjs' 'The bridge/Me/tests/*.test.cjs' 'Development/tests/*.test.cjs'
if ($LASTEXITCODE) { throw 'Node suite failed' }

$dirs = 'The bridge/Pr/tests','The bridge/Ae/tests','The bridge/Me/tests','Development/tests'
foreach ($test in Get-ChildItem -Path $dirs -Filter 'test_*.py' -File) {
    $exe = if ($test.FullName.Contains('\Ae\tests\')) { $camera } else { $py }
    & $exe -I -B -X utf8 $test.FullName
    if ($LASTEXITCODE) { throw $test.Name }
}
~~~

Review the results and any skips. Close this test shell before using real editors. The render-job switch includes two local Windows process lifecycle checks. Use a separate local directory for every parallel run. Remove only your own test data after checking that no render or job is pending.

## Changes and live verification

- **Action contracts.** Check [schemas](../The%20bridge/shared/schemas) and the matching host adapter together. Regenerate the [index](../The%20bridge/COMMANDS.md) with `node Development/build-commands.cjs`. Test both MCP and the CLI. Verify the offline help and the actual operation on an eligible build.
- **Adobe integration.** Live drivers can open editors, save documents and start renders. Read the driver first. Use a separate test machine or Windows profile, explicit permission, synthetic media, no unsaved projects and an empty encoder queue. Never run every `live-*` script indiscriminately. Some drivers require compatible Adobe presets, a previous fixture or an explicit job folder.
- **Host checks.** Start with a new, empty session. Verify the editor version, panel identity, worker status where applicable and target project. Create and inspect a test project, save it, verify the file and close only that document. For a timing or export change, verify decoded frames and audio separately. Reconcile interrupted requests using the original operation ID.
- **Scope.** A successful test proves the tested combination. Review the [build matrix](../The%20bridge/shared/compatibility-matrix.json) and the [Media Encoder test procedure](../The%20bridge/Me/README.md) before qualifying another build.
- **Release hygiene.** Check the staged file list and a fresh source archive. Verify compiled packages against their source. Never include user profiles, logs, access grants, private media, credentials or local tool installations.
