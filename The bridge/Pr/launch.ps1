[CmdletBinding()]
param(
    [string]$ProjectPath,
    [ValidatePattern('^20[0-9]{2}$')][string]$Version,
    [ValidateRange(1, 300)][int]$TimeoutSeconds = 90,
    [switch]$NoWait,
    [switch]$RequireUxp,
    [switch]$ShowWindow
)

$ErrorActionPreference = 'Stop'

if ($ProjectPath) {
    $project = Get-Item -LiteralPath $ProjectPath
    if ($project.PSIsContainer -or $project.Extension -ne '.prproj') { throw 'Expected an existing .prproj file' }
    $ProjectPath = $project.FullName
}

$toolbox = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$tools = Get-Content -Raw -LiteralPath (Join-Path $toolbox 'Tools\tools.json') | ConvertFrom-Json
$node = Join-Path $toolbox $tools.node
$discovery = Join-Path $PSScriptRoot '..\shared\adobe-discovery.cjs'
$selection = @($discovery, '--app', 'pr', '--select')
if ($Version) { $selection += @('--version', $Version) }
$raw = & $node @selection
if ($LASTEXITCODE -ne 0) { throw 'Premiere discovery failed. Check SK doctor for an incompatible or ambiguous active editor.' }
$choice = $raw | ConvertFrom-Json
$major = [int]($choice.version.Split('.')[0])
$Version = [string](2000 + $major)
$exe = (Get-Item -LiteralPath $choice.path).FullName
$running = @(Get-Process -Name 'Adobe Premiere Pro' -ErrorAction SilentlyContinue)
if ($running.Count -gt 1 -or ($running.Count -eq 1 -and ($running[0].Path -ne $exe -or $choice.pid -ne $running[0].Id)) -or ($running.Count -eq 0 -and $choice.pid)) {
    throw 'Active Premiere process changed during discovery. Retry after checking SK doctor.'
}
$started = $running.Count -eq 0
$quiet = $null
if (($started -or $ProjectPath) -and !$ShowWindow) {
    $guardArgs = @('-I','-B',(Join-Path $toolbox 'The bridge\shared\quiet_launch.py'),'pr','--version',$Version,'--timeout',$TimeoutSeconds)
    if ($ProjectPath) { $guardArgs += @('--project',$ProjectPath) }
    if ($NoWait) { $guardArgs += '--no-wait' }
    $quiet = & (Join-Path $toolbox $tools.python) @guardArgs | ConvertFrom-Json
    if (!$quiet.pid -or $quiet.status -eq 'error') { throw "Premiere launch failed. $($quiet.code) $($quiet.reason)" }
    $process = Get-Process -Id $quiet.pid
    if ($process.Path -ine $exe) { throw 'Premiere identity changed' }
    if ($quiet.blockingDialog -or !$quiet.hooksReleased -or $quiet.status -notin 'starting','success' -or !$quiet.minimized) {
        $quiet | ConvertTo-Json -Depth 6 -Compress
        exit 1
    }
} elseif ($started) {
    $launch = @{ FilePath = $exe; WorkingDirectory = (Split-Path $exe); WindowStyle = 'Normal'; PassThru = $true }
    if ($ProjectPath) { $launch.ArgumentList = '"' + $ProjectPath + '"' }
    $process = Start-Process @launch
} else {
    $process = $running[0]
}

$result = [ordered]@{
    status = if ($started) { 'starting' } else { 'alreadyRunning' }
    version = $Version
    processId = $process.Id
    projectPath = $ProjectPath
    coldLaunchFocusFree = $quiet.coldLaunchFocusFree
    guardReleased = $quiet.hooksReleased
    projectOpenFocusFree = $quiet.openFocusFree
    minimized = $quiet.minimized
    mainWindows = $quiet.mainWindows
    warning = $quiet.warning
}
if ($NoWait) {
    $result | ConvertTo-Json -Compress
    return
}

$sessionPath = Join-Path $env:LOCALAPPDATA 'EditWithAI\Pr\session.json'
$processStartedAt = ([DateTimeOffset]$process.StartTime).ToUnixTimeMilliseconds()
$clock = [Diagnostics.Stopwatch]::StartNew()
$condition = 'BRIDGE_NOT_CONNECTED'
while ($clock.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
    $process.Refresh()
    if ($process.HasExited) {
        $condition = 'PREMIERE_EXITED'
        break
    }
    try {
        $session = Get-Content -LiteralPath $sessionPath -Raw | ConvertFrom-Json
        $numericPort = $session.port -is [int] -or $session.port -is [long]
        if ($session.host -ne '127.0.0.1' -or -not $numericPort -or $session.port -lt 1 -or $session.port -gt 65535 -or $session.token -notmatch '^[0-9a-f]{64}$') { throw 'Invalid bridge session' }
        if (!$session.owner -or $session.owner.pid -ne $process.Id -or $session.owner.exePath -ine $exe -or
            [math]::Abs([double]$session.owner.startedAtMs - $processStartedAt) -gt 2) {
            throw 'Bridge belongs to another editor'
        }
        $uri = 'http://127.0.0.1:' + $session.port
        $request = @{ Headers = @{ Authorization = 'Bearer ' + $session.token }; TimeoutSec = 2; MaximumRedirection = 0 }
        $health = Invoke-RestMethod @request -Uri ($uri + '/health')
        if ($health.status -ne 'success' -or $health.appVersion -notmatch ('^' + $major + '(\.|$)')) { throw 'Unexpected bridge host' }

        $result.appVersion = $health.appVersion
        $result.uxpReady = $health.uxpReady -eq $true -and $health.uxpStartedAt -ge $processStartedAt
        $condition = 'UXP_NOT_CONNECTED'
        if (-not $RequireUxp -or $result.uxpReady) {
            $condition = 'PROJECT_NOT_ACTIVE'
            if ($ProjectPath) {
                $state = Invoke-RestMethod @request -Uri ($uri + '/state')
                $activePath = $state.state.project.path
                $condition = if (($activePath -replace '/', '\') -ne $ProjectPath) { 'PROJECT_NOT_ACTIVE' } else { $null }
            } else {
                $condition = $null
            }
        }

        if (-not $condition) {
            $result.status = 'ready'
            $result | ConvertTo-Json -Compress
            return
        }
    } catch {
        $condition = 'BRIDGE_NOT_CONNECTED'
    }
    Start-Sleep -Milliseconds 500
}

$result.status = 'error'
$result.code = $condition
$result | ConvertTo-Json -Compress
exit 1
