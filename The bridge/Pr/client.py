"""Provider-independent stdlib client; run using the project's Python runtime."""
import os,pathlib,json,sys,urllib.request,urllib.error
import importlib.util
_SHARED = pathlib.Path(__file__).resolve().parent.parent / "shared"
_SPEC = importlib.util.spec_from_file_location("sk_wire_client", _SHARED / "wire_client.py")
_wire = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_wire)
COMMANDS = json.loads((_SHARED / "legacy-routes.json").read_text(encoding="utf-8"))["pr"]

def request(endpoint,payload=None):
 session=json.loads((pathlib.Path(os.environ['LOCALAPPDATA'])/'EditWithAI/Pr/session.json').read_text(encoding='utf-8'))
 if session.get('host')!='127.0.0.1' or not isinstance(session.get('port'),int) or not 0<session['port']<65536:raise ValueError('Invalid local session')
 data=None if payload is None else json.dumps(payload,ensure_ascii=False).encode('utf-8')
 req=urllib.request.Request(f"http://127.0.0.1:{session['port']}{endpoint}",data=data,headers={'Authorization':'Bearer '+_wire.token_for(session,endpoint,payload),'Content-Type':'application/json'})
 try:
  with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req,timeout=300) as response:return json.load(response)
 except urllib.error.HTTPError as e:return json.load(e)
if __name__=='__main__':
 try:
  command=sys.argv[1]
  if command in ('state','health'):result=request('/'+command)
  elif command=='refresh':result=request('/refresh',{})
  elif command in COMMANDS and len(sys.argv)==3:result=request('/'+command,json.loads(pathlib.Path(sys.argv[2]).read_text(encoding='utf-8-sig')))
  else:raise ValueError('Usage: client.py state | batch plan.json | inspect target.json')
  print(json.dumps(result,ensure_ascii=False));sys.exit(0 if result.get('status') in ['success','pending'] else 1)
 except Exception as e:print(str(e),file=sys.stderr);sys.exit(1)
