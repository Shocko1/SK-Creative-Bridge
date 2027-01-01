"""Test-only fault immediately after a committed receipt. Does not terminate either host."""
import json, sys, importlib.util
from pathlib import Path

src, name, phase = sys.argv[1:]
spec = importlib.util.spec_from_file_location('transfer', src)
obj = importlib.util.module_from_spec(spec)
spec.loader.exec_module(obj)
plan = json.loads(Path(name).read_text(encoding='utf-8-sig'))
root = (obj.TOOLBOX / 'One time use things').resolve()
here = Path(name).resolve().parent
if (not plan['request'].get('testOnly') or here.parent != root or
        Path(plan['request']['target']['projectPath']).resolve().parent != here or
        Path(plan['request']['aepPath']).resolve().parent != here or
        phase not in ('group_verified','comp_imported_saved')):
    raise SystemExit('TEST_ONLY')
save = obj.persist
def interrupt(file, state, stage):
    save(file, state, stage)
    if stage == phase:
        raise ValueError('TEST_DISCONNECT')
obj.persist = interrupt
try:
    reply = obj.apply(plan, obj.load_client('Pr'), obj.load_client('Ae'))
except Exception as exc:
    reply = {'status':'error','code':str(exc)}
print(json.dumps(reply, ensure_ascii=True))
