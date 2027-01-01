"""Python adapter. Submit one plan per call, including for long batches."""
import json
from pathlib import Path
import subprocess
import shutil

HERE = Path(__file__).resolve().parent
NODE = HERE.parents[1] / 'Tools' / 'In use' / 'Node' / 'node.exe'

def call(command, **params):
    if command not in ('state','help','execute','operations'):
        raise ValueError('INVALID_COMMAND')
    binary = str(NODE) if NODE.is_file() else shutil.which('node')
    result = subprocess.run([binary, str(HERE/'cli.cjs'), command, '--stdin'],
        input=json.dumps(params,ensure_ascii=False), encoding='utf-8', capture_output=True,
        creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    if not result.stdout:
        raise RuntimeError('SK_NO_RESPONSE')
    return json.loads(result.stdout)

def state(**params):
    return call('state', **params)

def help_action(**params):
    return call('help', **params)

def execute(**params):
    return call('execute', **params)

def operations(**params):
    return call('operations', **params)


def capabilities(**params):
    return call('help', **{**params, 'capabilities': True})


def _entry(action):
    def request(input=None, **options):
        if any(k in options for k in ('action', 'steps', 'planFile', 'planSha256')):
            raise ValueError('AMBIGUOUS_ACTION')
        return execute(action=action, input={} if input is None else input, **options)
    request.__doc__ = 'Run ' + action + ' using one registered input and named execute options.'
    return request


_index = HERE.parent / 'Mcp/schemas/bindings.json'
methods = {name: _entry(action) for name, action in json.loads(_index.read_text(encoding='utf-8')).items()}
for _name, _method in methods.items():
    if not _name.isidentifier() or _name in globals() or _name.startswith('_'):
        raise ValueError('ACTION_BINDING_CONFLICT')
    _method.__name__ = _name
    globals()[_name] = _method
