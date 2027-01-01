param([int]$HostProcess,[int]$ClientProcess,[string]$Trial)
$ErrorActionPreference = 'Stop'
if ((Split-Path -Leaf $Trial) -notmatch '^benchmark-[a-zA-Z0-9]+$') { throw 'Trial directory required' }
$sample = [ordered]@{samples=0;premiereWorkingSetPeakMiB=0;gpuTotalUsedPeakMiB=$null;gpuTotalMiB=$null;driver=$null}
$gpu = Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'
while ($true) {
    $p = Get-Process -Id $HostProcess
    if ($p.ProcessName -ne 'Adobe Premiere Pro') { throw 'Unexpected editor PID' }
    $sample.premiereWorkingSetPeakMiB = [Math]::Max([double]$sample.premiereWorkingSetPeakMiB,[Math]::Round($p.WorkingSet64/1MB,1))
    $sample.samples++
    if (Test-Path -LiteralPath $gpu) {
        $info = & $gpu --query-gpu=memory.used,memory.total,driver_version --format=csv,noheader,nounits | Select-Object -First 1
        if ($info -match '^(\d+),\s*(\d+),\s*([\d.]+)') {
            $sample.gpuTotalUsedPeakMiB = [Math]::Max([int]$sample.gpuTotalUsedPeakMiB,[int]$Matches[1])
            $sample.gpuTotalMiB = [int]$Matches[2]
            $sample.driver = $Matches[3]
        }
    }
    if ((Test-Path -LiteralPath (Join-Path $Trial 'finished.flag')) -or !(Get-Process -Id $ClientProcess -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 1250
}
$sample | ConvertTo-Json -Compress
