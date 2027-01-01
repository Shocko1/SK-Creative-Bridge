param(
    [ValidateRange(2026,2099)][int]$Version,
    [string]$ProjectPath,
    [ValidateRange(0,300)][int]$WaitSeconds=90,
    [switch]$StatusOnly,
    [switch]$Visible
)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot)
$toolPaths = Get-Content -LiteralPath (Join-Path $root 'Tools\tools.json') -Raw | ConvertFrom-Json
$node=Join-Path $root $toolPaths.node
$selectionArgs=@('--app','ae','--select')
if($Version){$selectionArgs+=@('--version',$Version)}
$raw=& $node (Join-Path $root 'The bridge\shared\adobe-discovery.cjs') @selectionArgs
if($LASTEXITCODE -ne 0){exit 1}
$installation=$raw | ConvertFrom-Json
$exe=$installation.path
$Version=2000+[int]($installation.version.Split('.')[0])
# Discovery verifies the stable product, exact running session and 26.5 floor.
if (!$installation.eligible -or !$installation.processCheck -or $Version -lt 2026 -or $Version -gt 2099) { throw 'Unsupported or unverified After Effects installation' }
$quiet = $null
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "After Effects $Version is not installed." }
$python = Join-Path $root $toolPaths.python
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) { throw 'Registered Python runtime is unavailable.' }
$client = Join-Path $PSScriptRoot 'client.py'
if ($ProjectPath) {
    $ProjectPath = (Resolve-Path -LiteralPath $ProjectPath).Path
    if ([IO.Path]::GetExtension($ProjectPath) -ine '.aep') { throw 'Expected an existing .aep project.' }
}
function Get-AfterEffectsProcess {
    $candidates = @((Get-Process -Name AfterFX -ErrorAction SilentlyContinue) | Where-Object { $_.Path -ieq $exe })
    if (!$candidates.Count) { return @() }
    $helpers = @(Get-CimInstance Win32_Process -Filter "Name='AfterFX.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match '(?i)(?:^|\s)"?-(?:m|render|noui|watch(?:_?folder)?|aerender|headless)"?(?:\s|$)' } | Select-Object -ExpandProperty ProcessId)
    return @($candidates | Where-Object { $_.Id -notin $helpers })
}
function Read-AeBridge {
    $json = & $python -I -B $client state --version $Version --timeout 5
    if (-not $json) { return [pscustomobject]@{status='error';code='AE_STATE_UNAVAILABLE'} }
    return $json | ConvertFrom-Json
}
$started = $false
$processes = Get-AfterEffectsProcess
if (-not $StatusOnly -and -not $processes.Count -and !$installation.pid) {
    if(!$installation.processCheck){throw 'Cannot verify running After Effects editor identity'}
    $other=@(Get-Process -Name AfterFX -ErrorAction SilentlyContinue | Where-Object { $_.Id -notin $installation.sessions.pid })
    if($other.Count){throw 'After Effects process changed during discovery. Check status before launch.'}
    if ($Visible) {
        $params = @{FilePath=$exe;WorkingDirectory=(Split-Path $exe);WindowStyle='Normal';PassThru=$true}
        if ($ProjectPath) { $params.ArgumentList = '"' + $ProjectPath + '"' }
        $launch = Start-Process @params
    } else {
        $guardArgs = @('-I','-B',(Join-Path $root 'The bridge\shared\quiet_launch.py'),'ae','--version',$Version)
        if ($WaitSeconds) { $guardArgs += @('--timeout',$WaitSeconds) } else { $guardArgs += '--no-wait' }
        if ($ProjectPath) { $guardArgs += @('--project',$ProjectPath) }
        $quiet = & $python @guardArgs | ConvertFrom-Json
        if (!$quiet.pid -or $quiet.status -eq 'error') { throw "After Effects launch failed. $($quiet.code) $($quiet.reason)" }
        if ($quiet.blockingDialog -or !$quiet.hooksReleased -or $quiet.status -notin 'starting','success' -or !$quiet.minimized) {
            $quiet | ConvertTo-Json -Depth 6 -Compress
            exit 1
        }
        $launch = Get-Process -Id $quiet.pid
        if ($launch.Path -ine $exe) { throw 'After Effects identity changed' }
        if ($WaitSeconds -eq 0 -and $quiet.status -eq 'starting') {
            $quiet | ConvertTo-Json -Depth 6 -Compress
            return
        }
    }
    $started = $true
}
if (!$StatusOnly -and !$Visible -and !$started -and $ProjectPath -and $installation.pid) {
    $quiet = & $python -I -B (Join-Path $root 'The bridge\shared\quiet_launch.py') ae --version $Version --project $ProjectPath | ConvertFrom-Json
    if ($quiet.pid -ne $installation.pid -or $quiet.status -ne 'success' -or !$quiet.hooksReleased -or !$quiet.minimized) {
        $quiet | ConvertTo-Json -Depth 6 -Compress
        exit 1
    }
}
$deadline = [DateTime]::UtcNow.AddSeconds($WaitSeconds)
do {
    $processes = Get-AfterEffectsProcess
    $state = Read-AeBridge
    if ($processes.Count -and $state.status -eq 'success' -and ($StatusOnly -or $state.readiness -ne 'busy' -or $state.operation)) {
        if ($ProjectPath -and $state.projectPath -ine $ProjectPath) {
            @{status='error';code='PROJECT_TARGET_MISMATCH';version=$Version;state=$state} | ConvertTo-Json -Depth 8 -Compress
            exit 1
        }
        if ($quiet) {
            $state | Add-Member -NotePropertyName coldLaunchFocusFree -NotePropertyValue $quiet.coldLaunchFocusFree
            $state | Add-Member -NotePropertyName guardReleased -NotePropertyValue $quiet.hooksReleased
            $state | Add-Member -NotePropertyName projectOpenFocusFree -NotePropertyValue $quiet.openFocusFree
            $state | Add-Member -NotePropertyName minimized -NotePropertyValue $quiet.minimized
        }
        $state | ConvertTo-Json -Depth 8 -Compress
        if ($state.readiness -eq 'needsFileAccess') { exit 1 }
        exit 0
    }
    if ($StatusOnly -or [DateTime]::UtcNow -ge $deadline) { break }
    Start-Sleep -Seconds 1
} while ($true)

$readiness = 'appClosed'
if ($processes.Count) {
    $young = @($processes | Where-Object { $_.StartTime -gt [DateTime]::Now.AddSeconds(-30) })
    $readiness = if ($young.Count) { 'starting' } else { 'bridgeDisconnected' }
} elseif ($started -and -not $launch.HasExited) {
    $readiness = 'starting'
} elseif ($started) {
    $readiness = 'launchExited'
}
if ($state.readiness -eq 'hostUnavailable' -or ($state.readiness -eq 'busy' -and -not $state.operation)) {
    $readiness = 'hostUnavailable'
}
$code = if ($state.readiness -eq 'busy' -and -not $state.operation) { 'AE_HOST_EVAL_NOT_READY' } else { $state.code }
@{status='error';version=$Version;readiness=$readiness;processIds=@($processes.Id);code=$code} |
    ConvertTo-Json -Depth 8 -Compress
exit 1
