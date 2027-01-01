[CmdletBinding()]
param(
 [switch]$InstallUxp,
 [ValidatePattern('^\d+\.\d+\.\d+$')][string]$UxpPackageVersion='0.5.11'
)

$ErrorActionPreference='Stop'
$taskSource=$PSScriptRoot
foreach ($asset in @('../shared/cep.js','panel.js','CSXS\manifest.xml')) {
    if (-not (Test-Path -LiteralPath (Join-Path $taskSource $asset) -PathType Leaf)) {
        throw "Missing panel asset $asset. Use the complete repository."
    }
}
$taskBootstrap=Join-Path $env:APPDATA 'Adobe\CEP\extensions\PremiereLocalBridge'
$taskManifestPath=Join-Path $taskSource 'CSXS\manifest.xml'
[xml]$taskManifest=Get-Content -LiteralPath $taskManifestPath -Raw
foreach($taskScriptPath in $taskManifest.SelectNodes('//Resources/ScriptPath')){
 [void]$taskScriptPath.ParentNode.RemoveChild($taskScriptPath)
}

if ($InstallUxp) {
 $taskPackage=Get-Item -LiteralPath (Join-Path $taskSource "packages\local.editwithai.sk.uxp_$($UxpPackageVersion)_premierepro.ccx")
 $taskCommonFiles=if($env:CommonProgramW6432){$env:CommonProgramW6432}else{$env:CommonProgramFiles}
 $taskUpia=Join-Path $taskCommonFiles 'Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe'
 if(-not(Test-Path -LiteralPath $taskUpia -PathType Leaf)){throw 'Adobe Unified Plugin Installer Agent not found'}
}

$taskFiles=@('registration.json','index.html','startup.html','CSXS\manifest.xml')
foreach ($relative in (@('','CSXS') + $taskFiles)) {
    $entry=if ($relative) {Join-Path $taskBootstrap $relative} else {$taskBootstrap}
    if ((Test-Path -LiteralPath $entry) -and ((Get-Item -LiteralPath $entry -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Refusing a redirected registration path $entry"
    }
}
if(Test-Path -LiteralPath $taskBootstrap){
 $taskRegistration=Join-Path $taskBootstrap 'registration.json'
 if(-not(Test-Path -LiteralPath $taskRegistration)){throw 'Unknown pre-existing extension directory; refusing overwrite'}
 if((Get-Content -LiteralPath $taskRegistration -Raw | ConvertFrom-Json).bridgeId -ne 'local.editwithai.premiere.bridge'){throw 'Unexpected extension identity'}
 $restore = Join-Path $env:LOCALAPPDATA ('EditWithAI\Pr\rollback\' + (Get-Date -Format 'yyyyMMdd-HHmmssfff'))
 New-Item -ItemType Directory -Path $restore -Force | Out-Null
 foreach ($relative in $taskFiles) {
  $prior=Join-Path $taskBootstrap $relative
  if (-not (Test-Path -LiteralPath $prior -PathType Leaf)) { continue }
  $saved=Join-Path $restore ('PremiereLocalBridge\' + $relative)
  [void][IO.Directory]::CreateDirectory((Split-Path -Parent $saved))
  Copy-Item -LiteralPath $prior -Destination $saved
  if ((Get-FileHash -LiteralPath $saved).Hash -ne (Get-FileHash -LiteralPath $prior).Hash) { throw 'Could not verify previous registration' }
 }
 Write-Output "Previous registration saved under $restore"
}
New-Item -ItemType Directory -Path (Join-Path $taskBootstrap 'CSXS') -Force | Out-Null
$taskUtf8=[Text.UTF8Encoding]::new($false)
$taskHtml=@'
<!doctype html><html><head><meta charset="utf-8"><title>SK</title></head><body style="background:#242424;color:#eee;font:14px sans-serif"><h3>SK</h3><p id="status">Starting...</p><p>Local connection for editing tools.</p><script>
(function(){
var record=function(){};
function fail(phase,message){record(phase,message);document.getElementById('status').textContent='Error: '+message;}
try{
 var loadModule=typeof require==='function'?require:window.cep_node.require;
 var path=loadModule('path'),fs=loadModule('fs'),url=loadModule('url');
 var bootFile=url.fileURLToPath(window.location.href);
 var bootDir=path.dirname(bootFile);
 var role=path.basename(bootFile)==='startup.html'?'startup':'panel';
 record=function(phase,message){
  try {
   var status={phase:phase,at:new Date().toISOString()};
   if(message)status.message=String(message).replace(/\b[0-9a-f]{32,}\b/gi,'[redacted]').slice(0,250);
   fs.writeFileSync(path.join(bootDir,role+'-status.json'),JSON.stringify(status),'utf8');
  }catch(ignore){}
 };
 window.PR_BRIDGE_DIAGNOSTIC=record;
 window.addEventListener('error',function(e){record('scriptError',e.message);});
 window.addEventListener('unhandledrejection',function(e){record('promiseRejected',e.reason&&e.reason.message);});
 record('bootstrap');
 var registration=JSON.parse(fs.readFileSync(path.join(bootDir,'registration.json'),'utf8').replace(/^\uFEFF/,''));
 window.PR_BRIDGE_ROOT=registration.source;
 window.PR_BRIDGE_STARTUP=registration.backgroundStartup===true;
 function load(name,loaded){
  var script=document.createElement('script');
  record('loading:'+name);
  script.src=url.pathToFileURL(path.join(registration.source,name)).href;
  script.onload=loaded;
  script.onerror=function(){fail('loadError','Could not load '+name);};
  document.body.appendChild(script);
 }
 load('../shared/cep.js',function(){load('panel.js');});
}catch(e){fail('bootstrapError',e.message);}
})();
</script></body></html>
'@
[IO.File]::WriteAllText((Join-Path $taskBootstrap 'index.html'),$taskHtml,$taskUtf8)
[IO.File]::WriteAllText((Join-Path $taskBootstrap 'startup.html'),$taskHtml,$taskUtf8)
$taskRegistrationJson=@{bridgeId='local.editwithai.premiere.bridge';source=$taskSource;backgroundStartup=$true} | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $taskBootstrap 'registration.json'),$taskRegistrationJson,$taskUtf8)
[IO.File]::WriteAllText((Join-Path $taskBootstrap 'CSXS\manifest.xml'),$taskManifest.OuterXml,$taskUtf8)
Write-Output 'Registered the SK CEP loader and normal startup event. Restart Premiere to load the registration.'

if ($InstallUxp) {
 $taskInstallOutput = & $taskUpia /install $taskPackage.FullName
 $taskInstallExit = $LASTEXITCODE
 $taskInstallOutput | Write-Output
 if (($taskInstallOutput -join [Environment]::NewLine) -match '(?i)failed to install,\s*status\s*=\s*(-\d+)') {
  $taskStatus = $Matches[1]
  if ($taskStatus -in @('-641','-642')) { throw "Adobe installer $taskStatus. Open Creative Cloud desktop and retry once it is ready." }
  if ($taskStatus -eq '-267') { throw "Adobe installer -267. Review the latest validation error in %APPDATA%\Adobe\UPI\Log\EMCL.log." }
  throw "Adobe UXP package installation returned status $taskStatus"
 }
 if ($taskInstallExit -ne 0) { throw "Adobe UXP package installation exited with code $taskInstallExit" }
 $taskRegistry = Join-Path $env:APPDATA 'Adobe\UXP\PluginsInfo\v1\premierepro.json'
 for ($taskAttempt=0; $taskAttempt -lt 12; $taskAttempt++) {
  $taskVerified = @()
  try {
   $taskLoaded = Get-Content -LiteralPath $taskRegistry -Raw | ConvertFrom-Json
   $taskVerified = @($taskLoaded.plugins | Where-Object { $_.pluginId -eq 'local.editwithai.sk.uxp' -and $_.versionString -eq $UxpPackageVersion -and $_.status -eq 'enabled' })
  } catch { }
  if ($taskVerified.Count -eq 1) { break }
  Start-Sleep -Milliseconds 500
 }
 if ($taskVerified.Count -ne 1) { throw "Adobe has not confirmed the enabled SK UXP package $UxpPackageVersion. Verify Creative Cloud before retrying." }
 Write-Output "Verified the installed SK UXP package $UxpPackageVersion. Check the live worker after opening Premiere."
}
