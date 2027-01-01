"""Check or add one workspace-scoped, local stdio MCP entry. Explicit writes only."""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tomllib

HERE = Path(__file__).resolve().parent
BASE = HERE.parents[1]
RUNTIME = BASE / 'Tools' / 'In use' / 'Node' / 'node.exe'
SERVER = HERE / 'server.cjs'
PATHS = {'codex': '.codex/config.toml', 'claude': '.mcp.json', 'antigravity': '.agents/mcp_config.json'}


def descriptor(host):
    item = {'command': str(RUNTIME), 'args': [str(SERVER)]}
    if host == 'claude':
        item['type'] = 'stdio'
    return item


def no_duplicates(pairs):
    data = {}
    for k, v in pairs:
        if k in data:
            raise ValueError('DUPLICATE_CONFIG_KEY')
        data[k] = v
    return data


def document(host, data):
    body = data.decode('utf-8-sig')
    if host == 'codex':
        return tomllib.loads(body)
    if not body.strip():
        return {}
    return json.loads(body, object_pairs_hook=no_duplicates,
                      parse_constant=lambda _: (_ for _ in ()).throw(ValueError('INVALID_NUMBER')))


def entry(host, doc):
    key = 'mcp_servers' if host == 'codex' else 'mcpServers'
    if not isinstance(doc, dict) or not isinstance(doc.get(key, {}), dict):
        raise ValueError('CONFIG_FORMAT_NOT_SUPPORTED')
    return doc.get(key, {})


def same(item):
    if not isinstance(item, dict) or item.get('type', 'stdio') != 'stdio' or 'url' in item or 'serverUrl' in item:
        return False
    args = item.get('args')
    return (isinstance(args, list) and len(args) == 1 and isinstance(args[0], str) and
            isinstance(item.get('command'), str) and Path(args[0]) == SERVER and Path(item['command']) == RUNTIME)


def existing(host, data):
    servers = entry(host, document(host, data))
    names = [k for k in servers if k.casefold() == 'sk']
    if not names:
        return None
    if names != ['sk'] or not same(servers['sk']):
        raise ValueError('SK_NAME_CONFLICT')
    item = servers['sk']
    if item.get('disabled') is True or item.get('enabled') is False or item.get('isDisabled') is True:
        raise ValueError('SK_DISABLED_BY_USER')
    return True


def add(host, data):
    if existing(host, data):
        return data
    doc = document(host, data)
    if host == 'codex':
        desc = descriptor(host)
        tail = '\n[mcp_servers.sk]\ncommand = ' + json.dumps(desc['command'], ensure_ascii=False)
        tail += '\nargs = ' + json.dumps(desc['args'], ensure_ascii=False) + '\n'
        result = data + tail.encode()
    else:
        doc.setdefault('mcpServers', {})['sk'] = descriptor(host)
        result = (json.dumps(doc, ensure_ascii=False, indent=2) + '\n').encode()
    if not existing(host, result):
        raise ValueError('CONFIG_VERIFICATION_FAILED')
    return result


def read(file):
    if file.resolve() != file.absolute() or file.is_symlink():
        raise ValueError('LINKED_CONFIG_NOT_MODIFIED')
    if not file.exists():
        return b''
    if not file.is_file() or file.stat().st_size > 4 * 1024 * 1024 or file.stat().st_nlink > 1:
        raise ValueError('CONFIG_FILE_UNSUPPORTED')
    return file.read_bytes()


def write(file, before, result):
    if before == result:
        return
    file.parent.mkdir(parents=True, exist_ok=True)
    existed = file.exists()
    if read(file) != before:
        raise ValueError('CONFIG_CHANGED')
    scratch = file.with_name('.sk-config-' + secrets.token_hex(8) + '.tmp')
    try:
        fd = os.open(scratch, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0), 0o600)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(result)
            stream.flush()
            os.fsync(stream.fileno())
        if file.exists() != existed or read(file) != before:
            raise ValueError('CONFIG_CHANGED')
        if existed:
            os.replace(scratch, file)
        else:
            os.rename(scratch, file)
        if read(file) != result:
            raise ValueError('WRITE_VERIFICATION_FAILED')
    finally:
        scratch.unlink(missing_ok=True)


def probe():
    run = subprocess.run([RUNTIME, HERE / 'probe.cjs'], stdin=subprocess.DEVNULL, capture_output=True,
                         timeout=30, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if run.returncode:
        raise ValueError('MCP_HANDSHAKE_FAILED')
    return json.loads(run.stdout)


def connect(host, workspace=None, apply=False, verify=False, check_user=True):
    if not RUNTIME.is_file() or not SERVER.is_file():
        raise ValueError('LOCAL_SERVER_FILES_MISSING')
    result = dict(status='success', client=host, changed=False, activeChatVerified=False)
    if host == 'generic':
        if apply:
            raise ValueError('GENERIC_HOST_NEEDS_ITS_OWN_CONFIGURATION')
        if verify:
            result['probe'] = probe()
        return dict(result, entry={'mcpServers': {'sk': descriptor(host)}})
    if not workspace or not workspace.is_absolute() or not workspace.is_dir() or workspace.parent == workspace or workspace.resolve() != workspace.absolute():
        raise ValueError('EXPLICIT_WORKSPACE_REQUIRED')
    config = workspace / PATHS[host]
    raw = read(config)
    if existing(host, raw):
        if verify:
            result['probe'] = probe()
        return dict(result, scope='workspace', linked=True, file=str(config))
    if check_user and host in ('codex', 'antigravity'):
        user_file = (Path(os.environ.get('CODEX_HOME', Path.home() / '.codex')) / 'config.toml' if host == 'codex'
                     else Path.home() / '.gemini/config/mcp_config.json')
        if user_file != config and existing(host, read(user_file)):
            if verify:
                result['probe'] = probe()
            return dict(result, scope='user', linked=True)
    updated = add(host, raw)
    if verify or apply:
        result['probe'] = probe()
    if apply:
        write(config, raw, updated)
        if not existing(host, read(config)):
            raise ValueError('WRITE_VERIFICATION_FAILED')
        result['changed'] = True
    return dict(result, scope='workspace', file=str(config), linked=apply)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('host', choices=[*PATHS, 'generic'])
    p.add_argument('--workspace', type=Path, help='Workspace open in the selected client')
    p.add_argument('--apply', action='store_true', help='Add only a missing sk entry to this workspace')
    p.add_argument('--verify', action='store_true', help='Independently launch and check the local MCP server')
    try:
        args = p.parse_args()
        result = connect(args.host, args.workspace, args.apply, args.verify)
    except Exception as error:
        code = str(error)
        if not code.isupper() or not code.replace('_', '').isalpha() or len(code) > 64:
            code = 'CONFIG_UNREADABLE' if isinstance(error, (ValueError, UnicodeError)) else 'CLIENT_LINK_FAILED'
        result = dict(status='error', code=code, activeChatVerified=False)
    print(json.dumps(result))
    return 0 if result['status'] == 'success' else 1


if __name__ == '__main__':
    sys.exit(main())
