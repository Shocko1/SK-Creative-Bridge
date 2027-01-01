# Windows owner verification for the two installed CEP startup adapters.
# Receive endpoint data through stdin. Never include a session secret in a command line or a diagnostic.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidateSet('pr','ae')][string]$App,
      [Parameter(Mandatory=$true)][ValidateSet('inspect','publish','release')][string]$Action,
      [Parameter(Mandatory=$true)][int]$AdapterId)
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)

function Get-SKTimeMs([datetime]$Time){return ([DateTimeOffset]$Time.ToUniversalTime()).ToUnixTimeMilliseconds()}
function Get-SKParent([int]$Number){
    if($Number -le 0){throw 'EDITOR_IDENTITY_MISSING'}
    $item=Get-CimInstance -ClassName Win32_Process -Property Name,ProcessId,ParentProcessId,ExecutablePath,CreationDate,SessionId -Filter "ProcessId=$Number" -ErrorAction Stop
    if(!$item -or !$item.ExecutablePath -or !$item.CreationDate){throw 'EDITOR_IDENTITY_MISSING'}
    return $item
}
function Get-SKEditorOwner {
    $appName=if($App -eq 'pr'){'Adobe Premiere Pro.exe'}else{'AfterFX.exe'}
    $adapter=Get-SKParent $AdapterId
    $entry=$adapter
    for($i=0;$i -lt 6;$i++){
        if($entry.Name -ieq $appName){break}
        if($entry.Name -ine 'CEPHtmlEngine.exe'){throw 'ADAPTER_IDENTITY_UNVERIFIED'}
        $parent=Get-SKParent $entry.ParentProcessId
        if($entry.SessionId -ne $parent.SessionId -or $parent.CreationDate -gt $entry.CreationDate){throw 'ADAPTER_PARENT_CHANGED'}
        $entry=$parent
    }
    $folder=[IO.Path]::GetDirectoryName($entry.ExecutablePath)
    if($entry.Name -ine $appName -or !$adapter.ExecutablePath.StartsWith(($folder+'\'),[StringComparison]::OrdinalIgnoreCase)){
        throw 'EDITOR_IDENTITY_MISMATCH'
    }
    $version=(Get-Item -LiteralPath $entry.ExecutablePath).VersionInfo
    $build=($version.FileMajorPart,$version.FileMinorPart,$version.FileBuildPart,$version.FilePrivatePart -join '.')
    if($version.IsPreRelease -or $version.CompanyName -notmatch 'Adobe' -or ($entry.ExecutablePath+' '+$version.FileVersion+' '+$version.ProductName) -match 'beta|preview|pre[- ]?release' -or
       [version]$build -lt [version]'26.5'){throw 'UNSUPPORTED_EDITOR_BUILD'}
    if($App -eq 'ae'){
        # Only inspect the already-bound After Effects process. Never print its command line.
        $line=(Get-CimInstance -ClassName Win32_Process -Property CommandLine -Filter "ProcessId=$($entry.ProcessId)").CommandLine
        if(!$line -or $line -match '(?i)(?:^|\s)"?-(?:m|render|noui|watch(?:_?folder)?|aerender|headless)"?(?:\s|$)'){throw 'EDITOR_ROLE_UNVERIFIED'}
    }
    [pscustomobject]@{app=$App;pid=[int]$entry.ProcessId;exePath=$entry.ExecutablePath;startedAtMs=Get-SKTimeMs $entry.CreationDate;build=$build;
        adapterId=$AdapterId;adapterPath=$adapter.ExecutablePath;adapterStartedAtMs=Get-SKTimeMs $adapter.CreationDate;windowsSession=[int]$entry.SessionId}
}

function Test-SKOwnerLive($Existing){
    if(!$Existing -or !($Existing.pid -as [int]) -or [int]$Existing.pid -le 0){throw 'SESSION_RECORD_INVALID'}
    $prev=Get-CimInstance -ClassName Win32_Process -Property ProcessId,ExecutablePath,CreationDate -Filter "ProcessId=$([int]$Existing.pid)" -ErrorAction Stop
    if(!$prev){return $false}
    if(!$Existing.owner){return $true}
    if(!$prev.ExecutablePath -or !$prev.CreationDate){throw 'PREVIOUS_OWNER_UNVERIFIED'}
    if((Get-SKTimeMs $prev.CreationDate) -ne $Existing.owner.adapterStartedAtMs -or
       $prev.ExecutablePath -ine $Existing.owner.adapterPath){return $false}
    return $true
}

function Invoke-SKRegistration {
    $owner=$null
    if($Action -ne 'release'){$owner=Get-SKEditorOwner}
    if($Action -eq 'inspect'){return @{ok=$true;owner=$owner}}
    $session=[Console]::In.ReadToEnd() |ConvertFrom-Json
    if([int]$session.pid -ne $AdapterId -or $session.host -cne '127.0.0.1' -or $session.token -cnotmatch '^[0-9a-f]{64}$' -or
       [int]$session.port -lt 1 -or [int]$session.port -gt 65535){throw 'SESSION_RECORD_INVALID'}
    if($owner -and $session.appVersion){
        $expected=([string]$session.appVersion).Replace('x','.')
        if($owner.build -ne $expected -and !$owner.build.StartsWith(($expected+'.'),[StringComparison]::Ordinal)){throw 'EDITOR_VERSION_MISMATCH'}
    }
    $sub=if($App -eq 'pr'){'Pr'}else{'Ae'}
    $base=Join-Path $env:LOCALAPPDATA 'EditWithAI'
    $dir=Join-Path $base $sub
    $path=Join-Path $dir 'session.json'
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $lock=[Threading.Mutex]::new($false,('Local\SK-Adobe-'+$sub+'-'+$sid))
    $held=$false
    try{
        try{$held=$lock.WaitOne(5000)}catch [Threading.AbandonedMutexException]{$held=$true}
        if(!$held){throw 'EDITOR_REGISTRATION_BUSY'}
        foreach($item in @($base,$dir,$path)){
            if((Test-Path -LiteralPath $item) -and ((Get-Item -LiteralPath $item -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){
                throw 'SESSION_PATH_CHANGED'
            }
        }
        $old=$null
        if([IO.File]::Exists($path)){$old=[IO.File]::ReadAllText($path)|ConvertFrom-Json}
        if($Action -eq 'release'){
            $mine=$old -and $old.token -ceq $session.token -and $old.pid -eq $AdapterId -and $old.port -eq $session.port
            if($mine){[IO.File]::Delete($path)}
            return @{ok=$true;released=[bool]$mine}
        }
        if($old -and (Test-SKOwnerLive $old)){throw 'ANOTHER_EDITOR_REGISTERED'}
        $current=Get-SKParent $AdapterId
        if((Get-SKTimeMs $current.CreationDate) -ne $owner.adapterStartedAtMs -or $current.ExecutablePath -ine $owner.adapterPath){throw 'ADAPTER_PARENT_CHANGED'}
        $session |Add-Member -NotePropertyName owner -NotePropertyValue $owner
        [void][IO.Directory]::CreateDirectory($dir)
        $temp=Join-Path $dir ('session.'+[guid]::NewGuid().ToString('N')+'.tmp')
        $data=[Text.Encoding]::UTF8.GetBytes(($session|ConvertTo-Json -Depth 5 -Compress))
        try{
            $handle=[IO.File]::Open($temp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
            try{$handle.Write($data,0,$data.Length);$handle.Flush($true)}finally{$handle.Dispose()}
            if([IO.File]::Exists($path)){[IO.File]::Replace($temp,$path,[System.Management.Automation.Language.NullString]::Value)}
            else{[IO.File]::Move($temp,$path)}
        }finally{if([IO.File]::Exists($temp)){[IO.File]::Delete($temp)}}
        return @{ok=$true;owner=$owner}
    }finally{if($held){$lock.ReleaseMutex()};$lock.Dispose()}
}
try{Invoke-SKRegistration | ConvertTo-Json -Depth 5 -Compress}
catch{
    $code=$_.Exception.Message
    if($code -cnotmatch '^[A-Z_]+$'){$code='SESSION_REGISTRATION_UNAVAILABLE'}
    @{ok=$false;code=$code}|ConvertTo-Json -Compress
}
