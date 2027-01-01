param([switch]$PanelOnly,[switch]$DockedFallback)
$ErrorActionPreference='Stop'
$taskSource=$PSScriptRoot
foreach ($asset in @('../shared/cep.js','panel.js','CSXS\manifest.xml')) {
    if (-not (Test-Path -LiteralPath (Join-Path $taskSource $asset) -PathType Leaf)) {
        throw "Missing panel asset $asset. Use the complete repository."
    }
}
$taskBootstrap=Join-Path $env:APPDATA 'Adobe\CEP\extensions\SKAfterEffects'
$taskId='local.editwithai.aftereffects.bridge'
if(Test-Path -LiteralPath $taskBootstrap){$taskReg=Join-Path $taskBootstrap 'registration.json';if(-not(Test-Path -LiteralPath $taskReg) -or (Get-Content -LiteralPath $taskReg -Raw|ConvertFrom-Json).bridgeId -ne $taskId){throw 'Unknown extension directory; refusing overwrite'}}
$root=Split-Path (Split-Path $PSScriptRoot)
$taskStartupPaths=@()
if(!$PanelOnly){
    $registry=Get-Content -Raw -LiteralPath (Join-Path $root 'Tools\tools.json') | ConvertFrom-Json
    $node=Join-Path $root $registry.node
    $hosts=& $node (Join-Path $root 'The bridge\shared\adobe-discovery.cjs') --app ae
    if ($LASTEXITCODE -ne 0) {throw 'After Effects discovery failed'}
    $matching=@(($hosts|ConvertFrom-Json) | Where-Object { $_.eligible })
    if (!$matching.Count) {throw 'No supported After Effects installation found'}
    foreach ($hostEntry in $matching) {
        $versionParts=$hostEntry.version.Split('.')
        $settingsVersion=$versionParts[0]+'.'+$versionParts[1]
        $file=Join-Path $env:APPDATA "Adobe\After Effects\$settingsVersion\Scripts\Startup\SKAfterEffectsStartup.jsx"
        if ((Test-Path -LiteralPath $file) -and ((Get-Content -LiteralPath $file -TotalCount 1) -notmatch 'local\.editwithai\.aftereffects\.bridge')){
            throw "Unknown startup script. Refusing overwrite of $file"
        }
        if ($taskStartupPaths -notcontains $file) {$taskStartupPaths+=$file}
    }
}
# Only the managed bootstrap and known Startup file are part of a registration.
$taskRollback=Join-Path $env:LOCALAPPDATA ('EditWithAI\Ae\rollback\'+[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fffffff'))
$files=@('registration.json','CSXS\manifest.xml','index.html','startup.html') | ForEach-Object { Join-Path $taskBootstrap $_ }
$backups=@()
foreach($file in ($files+$taskStartupPaths)){
    foreach($candidate in @($file,(Split-Path $file),$taskBootstrap)){
        if((Test-Path -LiteralPath $candidate) -and ((Get-Item -LiteralPath $candidate).Attributes -band [IO.FileAttributes]::ReparsePoint)){
            throw "Refusing a redirected registration file $candidate"
        }
    }
    if(!(Test-Path -LiteralPath $file -PathType Leaf)){continue}
    New-Item -ItemType Directory -Path $taskRollback -Force | Out-Null
    $saved=Join-Path $taskRollback ($backups.Count.ToString()+'.bak')
    Copy-Item -LiteralPath $file -Destination $saved
    $hash=(Get-FileHash -LiteralPath $saved).Hash
    if ($hash -ne (Get-FileHash -LiteralPath $file).Hash) {throw 'Could not verify previous registration'}
    $backups+=[pscustomobject]@{source=$saved;destination=$file;sha256=$hash}
}
if($backups.Count){
    ConvertTo-Json -InputObject $backups -Depth 4 | Set-Content -LiteralPath (Join-Path $taskRollback 'files.json') -Encoding UTF8
    Write-Output "Registration backup saved in $taskRollback"
}
$taskManifest=Get-Content -LiteralPath (Join-Path $taskSource 'CSXS\manifest.xml') -Raw
[xml]$parsed=$taskManifest
if($parsed.ExtensionManifest.ExtensionBundleId -ne $taskId){throw 'Invalid AE manifest'}
if($DockedFallback){
    foreach($entry in @($parsed.SelectNodes("//Extension[@Id='$taskId.startup']"))){[void]$entry.ParentNode.RemoveChild($entry)}
    $taskManifest=$parsed.OuterXml
}
$taskHtml=@'
<!doctype html><html><head><meta charset="utf-8"><title>SK</title></head><body style="background:#242424;color:#eee;font:14px sans-serif"><h3>SK</h3><p id="status">Starting...</p><script>(function(){try{var path=require('path'),fs=require('fs'),url=require('url'),reg=JSON.parse(fs.readFileSync(path.join(__dirname,'registration.json'),'utf8').replace(/^\uFEFF/,''));window.AE_BRIDGE_ROOT=reg.source;var sdk=document.createElement('script');sdk.src=url.pathToFileURL(path.join(reg.source,'../shared/cep.js')).href;sdk.onload=function(){var panel=document.createElement('script');panel.src=url.pathToFileURL(path.join(reg.source,'panel.js')).href;document.body.appendChild(panel);};document.body.appendChild(sdk);}catch(e){document.getElementById('status').textContent='Error: '+e.message;}})();</script></body></html>
'@
if($DockedFallback){$taskHtml=$taskHtml.Replace('window.AE_BRIDGE_ROOT=', 'window.AE_DOCKED_FALLBACK=true;window.AE_BRIDGE_ROOT=')}
$updates=[ordered]@{}
$updates[$files[0]]=(@{bridgeId=$taskId;source=$taskSource;mode=if($DockedFallback){'docked'}else{'background'}}|ConvertTo-Json)
$updates[$files[2]]=$taskHtml
$updates[$files[3]]=$taskHtml
$updates[$files[1]]=$taskManifest
foreach($taskStartup in $taskStartupPaths){$updates[$taskStartup]=[IO.File]::ReadAllText((Join-Path $taskSource 'startup.jsx'))}
function Write-SkRegistrationFile([string]$Destination,[byte[]]$Bytes){
    [void][IO.Directory]::CreateDirectory((Split-Path $Destination))
    $temp=$Destination+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
    try{
        [IO.File]::WriteAllBytes($temp,$Bytes)
        if(Test-Path -LiteralPath $Destination){[IO.File]::Replace($temp,$Destination,[System.Management.Automation.Language.NullString]::Value)}
        else{[IO.File]::Move($temp,$Destination)}
    }finally{if(Test-Path -LiteralPath $temp){Remove-Item -LiteralPath $temp}}
}
$done=@()
$encoding=[Text.UTF8Encoding]::new($false)
try{
    foreach($file in $updates.Keys){
        $previous=@($backups|Where-Object destination -eq $file)
        if(Test-Path -LiteralPath $file){
            if($previous.Count -ne 1 -or (Get-FileHash -LiteralPath $file).Hash -ne $previous[0].sha256){throw 'Registration changed during install'}
        }elseif($previous.Count){throw 'Registration disappeared during install'}
        Write-SkRegistrationFile $file ($encoding.GetBytes($updates[$file]))
        $done+=$file
        if([IO.File]::ReadAllText($file) -cne $updates[$file]){throw "Registration verification failed $file"}
    }
}catch{
    foreach($file in $done){
        if([IO.File]::ReadAllText($file) -cne $updates[$file]){continue}
        $previous=@($backups|Where-Object destination -eq $file)
        if($previous.Count -eq 1){Write-SkRegistrationFile $file ([IO.File]::ReadAllBytes($previous[0].source))}
        else{Remove-Item -LiteralPath $file}
    }
    throw
}
Write-Output 'SK registered. Restart After Effects to load the registration. No security preferences changed.'
