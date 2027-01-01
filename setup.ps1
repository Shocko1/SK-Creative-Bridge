<#
.SYNOPSIS
    Configures local runtime links (Node.js, Python, FFmpeg), installs MCP dependencies,
    and optionally registers the SK Adobe Premiere Pro and After Effects extensions on Windows.

.DESCRIPTION
    Run from the repository root in Windows PowerShell:
      # 1. Bind Node, Python, FFmpeg + install MCP server dependencies + run health checks:
      .\setup.ps1

      # 2. Also enable Adobe CEP unsigned extension loading (PlayerDebugMode=1) and install extensions
      #    for whichever supported Adobe apps (Premiere Pro 26.5+ / After Effects 26.5+) are installed:
      .\setup.ps1 -EnableCepDebug -InstallExtensions

      # 3. Point to a custom folder containing portable Node / Python / FFmpeg subdirectories:
      .\setup.ps1 -ToolsRoot "D:\MyTools" -EnableCepDebug -InstallExtensions
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$ToolsRoot,
    [string]$NodeDir,
    [string]$PythonDir,
    [string]$FfmpegDir,
    [switch]$EnableCepDebug,
    [switch]$InstallExtensions,
    [switch]$SetupCameraEnv
)

$ErrorActionPreference = 'Stop'
$RepoRoot = $PSScriptRoot
$InUse = Join-Path $RepoRoot 'Tools\In use'
if (-not $PSCmdlet.ShouldProcess($RepoRoot, 'Prepare SK tools, local working folders, dependencies and selected optional components')) {
    return
}

# A downloaded tree should never redirect setup writes into unrelated folders.
# Validate the parent before checking any of its children, including dangling links.
function Assert-LocalSetupDirectory {
    param([string]$Directory)
    $parent = Split-Path -Parent $Directory
    if (-not [IO.Directory]::Exists($parent)) { return }
    $leaf = Split-Path -Leaf $Directory
    $matchesFound = [IO.Directory]::GetFileSystemEntries($parent, $leaf)
    foreach ($entry in $matchesFound) {
        $attributes = [IO.File]::GetAttributes($entry)
        if (($attributes -band [IO.FileAttributes]::ReparsePoint) -or
            -not ($attributes -band [IO.FileAttributes]::Directory)) {
            throw "Expected a physical directory at $entry. Nothing there was changed."
        }
    }
}

$workFolders = @('One time use things', 'logs', 'logs\Errors', 'logs\Issues', 'logs\Reports')
Assert-LocalSetupDirectory $RepoRoot
foreach ($relative in (@('Tools', 'Tools\In use', 'The bridge', 'The bridge\Mcp', 'The bridge\Mcp\node_modules') + $workFolders)) {
    Assert-LocalSetupDirectory (Join-Path $RepoRoot $relative)
}

function Find-ToolFolder {
    param([string]$Folder, [string]$ExeName)
    foreach ($p in @($Folder, (Join-Path $Folder 'bin'))) {
        if (Test-Path -LiteralPath (Join-Path $p $ExeName) -PathType Leaf) {
            return (Get-Item -LiteralPath $p -Force).FullName
        }
    }
}

function Resolve-ToolDirectory {
    param([string]$ExplicitDir, [string]$SubName, [string]$ExeName)
    if ($ExplicitDir) {
        $p = Find-ToolFolder $ExplicitDir $ExeName
        if ($p) { return $p }
        throw "Could not find $ExeName inside $ExplicitDir or its bin directory."
    }
    if ($ToolsRoot) {
        $p = Find-ToolFolder (Join-Path $ToolsRoot $SubName) $ExeName
        if ($p) { return $p }
    }
    $p = Find-ToolFolder (Join-Path $InUse $SubName) $ExeName
    if ($p) { return $p }
    $cmd = Get-Command -Name $ExeName -CommandType Application -All -ErrorAction SilentlyContinue | Where-Object {
        $_.Source -and ($_.Source -notlike '*\WindowsApps\*')
    } | Select-Object -First 1
    if ($cmd) { return (Split-Path -Parent $cmd.Source) }
    throw "Required tool '$ExeName' was not found. Install $SubName (or pass -$($SubName)Dir / -ToolsRoot) and re-run setup.ps1."
}

function Set-DirectoryJunction {
    param([string]$LinkPath, [string]$TargetDir, [switch]$CheckOnly)
    $target = (Get-Item -LiteralPath $TargetDir -Force).FullName
    $link = [IO.Path]::GetFullPath($LinkPath)
    if (Test-Path -LiteralPath $link) {
        $item = Get-Item -LiteralPath $link -Force
        # A second run can discover the existing entry as its own input. Never
        # remove it or point it back at itself. Leave user-managed links intact.
        if ($item.PSIsContainer -and $item.FullName -ieq $target) { return }
        if ($item.PSIsContainer -and $item.LinkType -eq 'Junction' -and @($item.Target) -icontains $target) { return }
        throw "Existing entry at $link does not match $target. Check Tools\In use manually. No entry was replaced."
    }
    if ($target.StartsWith($link + '\',[StringComparison]::OrdinalIgnoreCase) -or
        $link.StartsWith($target.TrimEnd('\') + '\',[StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing a circular runtime junction between $link and $target."
    }
    if (-not $CheckOnly) {
        New-Item -ItemType Directory -Path (Split-Path -Parent $link) -Force | Out-Null
        New-Item -ItemType Junction -Path $link -Target $target | Out-Null
    }
}

Write-Host '1. Resolving required local tools (Node.js, Python, FFmpeg)...'
$resolvedNode = Resolve-ToolDirectory -ExplicitDir $NodeDir -SubName 'Node' -ExeName 'node.exe'
$resolvedPython = Resolve-ToolDirectory -ExplicitDir $PythonDir -SubName 'Python' -ExeName 'python.exe'
$resolvedFfmpeg = Resolve-ToolDirectory -ExplicitDir $FfmpegDir -SubName 'FFmpeg' -ExeName 'ffmpeg.exe'
if (-not (Test-Path -LiteralPath (Join-Path $resolvedFfmpeg 'ffprobe.exe') -PathType Leaf)) {
    throw "ffprobe.exe must be present alongside ffmpeg.exe in $resolvedFfmpeg."
}

$nodeExe = Join-Path $resolvedNode 'node.exe'
$npmCmd = Join-Path $resolvedNode 'npm.cmd'
$pyExe = Join-Path $resolvedPython 'python.exe'

$nodeMajor = & $nodeExe -p "process.versions.node.split('.')[0]"
if ($LASTEXITCODE -ne 0 -or [int]$nodeMajor -lt 22) { throw 'Node.js 22 or newer is required.' }

& $pyExe -I -B -c "import sys,struct; sys.exit(0 if sys.version_info >= (3,11) and struct.calcsize('P')==8 else 1)"
if ($LASTEXITCODE -ne 0) { throw 'Python 3.11 or newer (64-bit) is required.' }
if ($SetupCameraEnv) {
    & $pyExe -I -B -c "import sys; sys.exit(0 if sys.version_info[:2]==(3,11) and sys.prefix==sys.base_prefix else 1)"
    if ($LASTEXITCODE -ne 0) { throw 'The optional camera environment requires a 64-bit Python 3.11 base interpreter.' }
}

# The public registry always uses FFmpeg\bin, even with a flat PATH install.
$ffRoot = Join-Path $InUse 'FFmpeg'
$ffLink = Join-Path $ffRoot 'bin'
if ((Test-Path -LiteralPath $ffRoot) -and ((Get-Item -LiteralPath $ffRoot -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    # Existing installations can point the parent to the whole FFmpeg package.
    # Never create a new child through a junction to someone else's directory.
    if (-not (Test-Path -LiteralPath (Join-Path $ffLink 'ffmpeg.exe') -PathType Leaf)) {
        throw "Existing FFmpeg link does not provide bin\ffmpeg.exe. Check $ffRoot manually."
    }
    if ((Split-Path -Leaf $resolvedFfmpeg) -ieq 'bin') {
        $ffLink = $ffRoot
        $resolvedFfmpeg = Split-Path -Parent $resolvedFfmpeg
    } else {
        throw "Existing FFmpeg package link conflicts with the flat installation at $resolvedFfmpeg."
    }
}
$links = @(
    @{ LinkPath = (Join-Path $InUse 'Node'); TargetDir = $resolvedNode }
    @{ LinkPath = (Join-Path $InUse 'Python'); TargetDir = $resolvedPython }
    @{ LinkPath = $ffLink; TargetDir = $resolvedFfmpeg }
)
foreach ($entry in $links) { Set-DirectoryJunction @entry -CheckOnly }
foreach ($entry in $links) { Set-DirectoryJunction @entry }

$nodeExe = Join-Path $InUse 'Node\node.exe'
$pyExe = Join-Path $InUse 'Python\python.exe'
Write-Host "   Node.js : $resolvedNode ($(& $nodeExe -v))"
Write-Host "   Python  : $resolvedPython ($(& $pyExe --version))"
Write-Host "   FFmpeg  : $resolvedFfmpeg"

Write-Host '2. Installing MCP server dependencies (The bridge\Mcp)...'
$mcpRoot = Join-Path $RepoRoot 'The bridge\Mcp'
$deps = (Get-Content -LiteralPath (Join-Path $mcpRoot 'package.json') -Raw | ConvertFrom-Json).dependencies
$needsInstall = $false
foreach ($dependency in $deps.PSObject.Properties) {
    $manifest = Join-Path $mcpRoot ("node_modules\" + $dependency.Name + '\package.json')
    if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { $needsInstall = $true; break }
    $version = (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).version
    if ($version -ne $dependency.Value) { $needsInstall = $true; break }
}
if ($needsInstall) {
    if (-not (Test-Path -LiteralPath $npmCmd -PathType Leaf)) {
        throw "npm.cmd not found in $resolvedNode. Install Node with npm or run 'npm ci --ignore-scripts' inside 'The bridge\Mcp'."
    }
    Push-Location -LiteralPath $mcpRoot
    try {
        & $npmCmd ci --ignore-scripts --no-fund --no-audit
        if ($LASTEXITCODE -ne 0) { throw 'npm ci failed in The bridge\Mcp' }
    } finally {
        Pop-Location
    }
}

foreach ($relative in $workFolders) {
    $folder = Join-Path $RepoRoot $relative
    Assert-LocalSetupDirectory $folder
    [void][IO.Directory]::CreateDirectory($folder)
}

Write-Host '3. Checking Adobe CEP unsigned extension flag (PlayerDebugMode)...'
foreach ($csxs in @('CSXS.11', 'CSXS.12')) {
    $regPath = "HKCU:\Software\Adobe\$csxs"
    $val = $null
    if (Test-Path -LiteralPath $regPath) {
        $val = (Get-ItemProperty -LiteralPath $regPath -Name 'PlayerDebugMode' -ErrorAction SilentlyContinue).PlayerDebugMode
    }
    if ($val -ne '1') {
        if ($EnableCepDebug) {
            # Registry New-Item -Force can replace every value on an existing key.
            # Preserve unrelated Adobe values and change only the requested flag.
            foreach ($key in @('HKCU:\Software\Adobe', $regPath)) {
                if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key | Out-Null }
            }
            Write-Warning "This allows unsigned CEP panels for the current Windows user under $csxs."
            Set-ItemProperty -LiteralPath $regPath -Name 'PlayerDebugMode' -Value '1' -Type String
            Write-Host "   Enabled PlayerDebugMode=1 under $regPath"
        } else {
            Write-Warning "$regPath PlayerDebugMode is not set to 1. Re-run with -EnableCepDebug (or set it manually) so Adobe loads local CEP panels."
        }
    } else {
        Write-Host "   $regPath PlayerDebugMode=1 (OK)"
    }
}

$discovered = & $nodeExe (Join-Path $RepoRoot 'The bridge\shared\adobe-discovery.cjs') | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Adobe discovery failed.' }
$eligiblePr = @($discovered | Where-Object { $_.app -eq 'pr' -and $_.eligible })
$eligibleAe = @($discovered | Where-Object { $_.app -eq 'ae' -and $_.eligible })
$eligibleMe = @($discovered | Where-Object { $_.app -eq 'me' -and $_.eligible })
Write-Host ("4. Detected eligible Adobe hosts (26.5+): Premiere={0}, AfterEffects={1}, MediaEncoder={2}" -f $eligiblePr.Count, $eligibleAe.Count, $eligibleMe.Count)

if ($InstallExtensions) {
    if ($eligiblePr.Count -gt 0) {
        Write-Host '   Installing Premiere Pro CEP + UXP 0.5.11 bridge...'
        & (Join-Path $RepoRoot 'The bridge\Pr\install.ps1') -InstallUxp -UxpPackageVersion '0.5.11'
    } else {
        Write-Host '   Skipping Premiere Pro extension install (no eligible Premiere 26.5+ detected).'
    }
    if ($eligibleAe.Count -gt 0) {
        Write-Host '   Installing After Effects CEP + Startup bridge...'
        & (Join-Path $RepoRoot 'The bridge\Ae\install.ps1')
        Write-Host '   Reminder: In After Effects, ensure Edit > Preferences > Scripting & Expressions > Allow Scripts to Write Files and Access Network is enabled.'
    } else {
        Write-Host '   Skipping After Effects extension install (no eligible After Effects 26.5+ detected).'
    }
}

if ($SetupCameraEnv) {
    Write-Host '5. Building After Effects 3D Camera / Motion Python 3.11 virtual environment...'
    & (Join-Path $RepoRoot 'The bridge\Ae\setup-camera.ps1')
}

Write-Host '6. Running SK read-only health & MCP stdio probe...'
& $nodeExe (Join-Path $RepoRoot 'The bridge\shared\cli.cjs') doctor --summary --audit
if ($LASTEXITCODE -ne 0) { throw 'Bridge diagnostics failed. Inspect the output above.' }
& $nodeExe (Join-Path $RepoRoot 'The bridge\Mcp\probe.cjs') all
if ($LASTEXITCODE -ne 0) { throw 'Local MCP handshake failed. Inspect the output above.' }

$serverPath = Join-Path $RepoRoot 'The bridge\Mcp\server.cjs'
Write-Host ''
Write-Host '=== MCP Client Configuration ==='
Write-Host "Node command : $nodeExe"
Write-Host "MCP server   : $serverPath"
Write-Host 'To inspect a generic client configuration and verify the local server from the repository root:'
Write-Host '& ".\Tools\In use\Python\python.exe" -I -B ".\The bridge\Mcp\client_link.py" generic --verify'
Write-Host 'For client-specific setup, see The bridge\Mcp\First-use.md.'
