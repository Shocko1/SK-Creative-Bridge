param([string]$Python, [string]$Wheelhouse, [switch]$CheckOnly)
$ErrorActionPreference='Stop'
$root=Split-Path (Split-Path $PSScriptRoot)
if (!$Python) {
    $registry=Get-Content -LiteralPath (Join-Path $root 'Tools\tools.json') -Raw | ConvertFrom-Json
    $Python=Join-Path $root $registry.python
}
$Python=(Resolve-Path -LiteralPath $Python).Path
$envPath=Join-Path $PSScriptRoot 'env'
$exe=Join-Path $envPath 'Scripts\python.exe'
$lock=Join-Path $PSScriptRoot 'requirements-camera.lock.txt'
if((Test-Path -LiteralPath $envPath) -and ((Get-Item -LiteralPath $envPath).Attributes -band [IO.FileAttributes]::ReparsePoint)){
    throw 'Refusing a redirected camera environment'
}
& $Python -I -B -X utf8 -c "import struct,sys;assert sys.version_info[:2]==(3,11) and struct.calcsize('P')==8 and sys.prefix==sys.base_prefix"
if($LASTEXITCODE){throw 'Expected the shared 64-bit Python 3.11 base interpreter'}
if(!(Test-Path -LiteralPath $exe -PathType Leaf)){
    if($CheckOnly){throw 'CAMERA_ENV_MISSING'}
    if((Test-Path -LiteralPath $envPath) -and (Get-ChildItem -Force -LiteralPath $envPath)){throw 'Unknown incomplete camera environment'}
    & $Python -I -B -X utf8 -m venv $envPath
    if($LASTEXITCODE){throw 'CAMERA_ENV_CREATION_FAILED'}
}
& $exe -I -B -X utf8 -c "import sys,pathlib as p;assert p.Path(sys.prefix).resolve()==p.Path(sys.argv[1]).resolve() and p.Path(sys._base_executable).samefile(sys.argv[2]);assert 'include-system-site-packages = false' in (p.Path(sys.prefix)/'pyvenv.cfg').read_text().lower()" $envPath $Python
if($LASTEXITCODE){throw 'CAMERA_ENV_BASE_MISMATCH'}
if(!$CheckOnly){
    $sourceArgs=@('--index-url','https://pypi.org/simple')
    if($Wheelhouse){$sourceArgs=@('--no-index','--find-links',(Resolve-Path -LiteralPath $Wheelhouse).Path)}
    & $exe -I -B -X utf8 -m pip --isolated --disable-pip-version-check --no-color --no-cache-dir install --no-input --require-hashes --only-binary=:all: --no-deps @sourceArgs -r $lock
    if($LASTEXITCODE){throw 'CAMERA_PACKAGE_INSTALL_FAILED'}
}
& $exe -I -B -X utf8 -m pip --isolated --disable-pip-version-check check
if($LASTEXITCODE){throw 'CAMERA_PACKAGE_CONFLICT'}
& $exe -I -B -X utf8 (Join-Path $PSScriptRoot 'tests\camera_env.py')
if($LASTEXITCODE){throw 'CAMERA_ENV_TEST_FAILED'}
