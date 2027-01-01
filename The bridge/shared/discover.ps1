$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$products = @{
    pr = @('Adobe Premiere Pro','Adobe Premiere Pro.exe')
    ae = @('Adobe After Effects','AfterFX.exe')
    me = @('Adobe Media Encoder','Adobe Media Encoder.exe')
}
$roots = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady } | ForEach-Object {
    Join-Path $_.Name 'Program Files\Adobe'
    Join-Path $_.Name 'Adobe'
})
$uninstall = @(Get-ItemProperty -Path 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'Adobe*' -and $_.InstallLocation })
$filter = "Name='AfterFX.exe' OR Name='Adobe Premiere Pro.exe' OR Name='Adobe Media Encoder.exe'"
$processes = @()
$processCheck = $true
try {$processes = @(Get-CimInstance Win32_Process -Filter $filter -ErrorAction Stop)}
catch {
    $processCheck = $false
    $processes = @(Get-Process 'AfterFX','Adobe Premiere Pro','Adobe Media Encoder' -ErrorAction SilentlyContinue | ForEach-Object {
        [pscustomobject]@{Name="$($_.Name).exe"; ExecutablePath=$_.Path; ProcessId=$_.Id; CreationDate=$_.StartTime}
    })
}
$items = foreach ($app in $products.Keys) {
    $label,$exe = $products[$app]
    $paths = @()
    foreach ($root in $roots) {
        foreach ($dir in (Get-ChildItem -LiteralPath $root -Directory -Filter "$label*" -ErrorAction SilentlyContinue)) {
            $paths += $dir.FullName
        }
    }
    foreach ($reg in @('HKLM','HKCU')) {
        $base = "$reg" + ':\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\'
        $key = Get-Item -LiteralPath ($base + $exe) -ErrorAction SilentlyContinue
        if ($key -and $key.GetValue('')) { $paths += Split-Path -Parent ($key.GetValue('').Trim('"')) }
        $productKey=$reg + ':\SOFTWARE\Adobe\' + ($label -replace '^Adobe ','')
        foreach ($versionKey in (Get-ChildItem -LiteralPath $productKey -ErrorAction SilentlyContinue)) {
            if ($versionKey.PSChildName -notmatch '^\d+(?:\.\d+)*$') { continue }
            foreach($field in 'InstallPath','ApplicationPath','InstallLocation','SequencePresetsPath','PluginInstallPath'){
                $location=[string]$versionKey.GetValue($field)
                if ($location -notmatch '^[A-Za-z]:[\\/]') {continue}
                $location=$location.TrimEnd('\','/')
                if ($location -match '\\[^\\]+\.exe$') { $location=Split-Path -Parent $location }
                elseif ($field -in 'SequencePresetsPath','PluginInstallPath') {
                    $location=$location -replace '(?i)\\(?:Settings\\SequencePresets|Plug-ins\\Common|Plug-ins)$',''
                }
                $paths += $location
            }
        }
    }
    foreach ($record in ($uninstall | Where-Object { $_.DisplayName -like "$label*" })) {
        $paths += $record.InstallLocation
    }
    $live = @($processes | Where-Object { $_.Name -eq $exe })
    foreach ($proc in $live) { if ($proc.ExecutablePath) { $paths += Split-Path -Parent $proc.ExecutablePath } }
    $visited = @{}
    foreach ($dir in $paths) {
        if ($dir -notmatch '^[A-Za-z]:[\\/]') { continue }
        foreach ($sub in @($exe, "Support Files\$exe")) {
            $file = Get-Item -LiteralPath (Join-Path $dir $sub) -ErrorAction SilentlyContinue
            if (!$file -or $visited[$file.FullName]) { continue }
            $visited[$file.FullName] = $true
            $v = $file.VersionInfo
            $sessions = @(foreach ($proc in $live) {
                if ($proc.ExecutablePath -ne $file.FullName) {continue}
                $helper = ($proc.CommandLine -match '(?i)(?:^|\s)"?-(?:m|render|noui|watch(?:_?folder)?|aerender|headless)"?(?:\s|$)')
                [pscustomobject]@{ pid=$proc.ProcessId; helper=$helper; started=[string]$proc.CreationDate; startedAtMs=if($proc.CreationDate){([DateTimeOffset]$proc.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds()}else{$null}; roleKnown=[bool]$proc.CommandLine }
            })
            [pscustomobject]@{app=$app; path=$file.FullName; product=$v.ProductName; company=$v.CompanyName; version=($v.FileMajorPart,$v.FileMinorPart,$v.FileBuildPart,$v.FilePrivatePart -join '.'); raw=$v.ProductVersion; prerelease=$v.IsPreRelease; sessions=$sessions; processCheck=$processCheck; unidentified=@($live | Where-Object { !$_.ExecutablePath }).Count}
        }
    }
}
ConvertTo-Json -InputObject @($items) -Compress -Depth 5
