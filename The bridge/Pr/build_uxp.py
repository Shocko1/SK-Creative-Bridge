"""Build and check only the local Premiere SK extension sources."""
from pathlib import Path
import hashlib
import json
import re
import zipfile
import os
import tempfile


def build(folder):
    source = folder / 'uxp'
    manifest = json.loads((source / 'manifest.json').read_text(encoding='utf-8'))
    version = manifest['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version) or manifest['id'] != 'local.editwithai.sk.uxp':
        raise ValueError('UNEXPECTED_PLUGIN')
    # Adobe UPI 2027 rejects names shorter than three UTF-16 code units (-267).
    raw_name = manifest['name']
    visible_name = raw_name.replace('\u200b', '').strip()
    if not 3 <= len(raw_name) <= 45:
        raise ValueError('INVALID_UPI_NAME_LENGTH')
    if (visible_name not in ('SK', 'SK Bridge') or manifest['host']['app'] != 'premierepro'
            or manifest['host']['data']['loadEvent'] != 'startup'
            or manifest['entrypoints'][0]['id'] != 'status-sk'
            or not manifest['entrypoints'][0]['label']['default'].startswith('Check SK')
            or "workerVersion='"+version+"'" not in (source / 'worker.js').read_text(encoding='utf-8')):
        raise ValueError('MANIFEST_MISMATCH')
    perms = manifest['requiredPermissions']
    domains = perms['network']['domains']
    if (perms.get('localFileSystem') != 'plugin' or not domains or
            any(not re.fullmatch(r'(?:ws|http)://(?:127\.0\.0\.1|localhost)(?::5632[1-5])?/(?:uxp-ws)?', name) for name in domains)):
        raise ValueError('UNEXPECTED_PERMISSIONS')
    files = sorted(source.iterdir())
    if any(not f.is_file() or f.resolve() != f.absolute() or f.suffix not in ['.js','.html','.json'] for f in files):
        raise ValueError('UNEXPECTED_BUNDLE_ENTRY')
    destination = folder / 'packages'
    if destination.resolve() != destination.absolute():
        raise ValueError('UNSAFE_PACKAGE_DIRECTORY')
    destination.mkdir(exist_ok=True)
    final = destination / (manifest['id']+'_'+version+'_premierepro.ccx')
    with tempfile.NamedTemporaryFile(dir=destination, suffix='.zip', delete=False) as fd:
        temp = Path(fd.name)
    try:
        with zipfile.ZipFile(temp, 'w', zipfile.ZIP_DEFLATED) as pack:
            for f in files:
                pack.writestr(zipfile.ZipInfo(f.name, (2026,1,1,0,0,0)), f.read_bytes(),
                              compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        with zipfile.ZipFile(temp, 'r') as pack:
            if (pack.testzip() or pack.namelist()!=[f.name for f in files] or
                    any(pack.read(f.name)!=f.read_bytes() for f in files)):
                raise ValueError('PACKAGE_INVALID')
        if final.exists():
            if final.read_bytes()!=temp.read_bytes():
                raise ValueError('BUMP_VERSION_BEFORE_REBUILD')
        else:
            os.rename(temp, final)
        return dict(name=manifest['name'], version=version, path=str(final),
                    files=len(files), sha256=hashlib.sha256(final.read_bytes()).hexdigest())
    finally:
        temp.unlink(missing_ok=True)


if __name__ == '__main__':
    print(json.dumps(build(Path(__file__).resolve().parent)))
