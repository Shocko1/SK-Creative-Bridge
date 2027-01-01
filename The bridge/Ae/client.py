"""Standard-library client for the authenticated local After Effects bridge."""
import argparse
import json
import os
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request

RUNTIME = pathlib.Path(os.environ["LOCALAPPDATA"]) / "EditWithAI" / "Ae"
import importlib.util
_SHARED = pathlib.Path(__file__).resolve().parent.parent / "shared"
_SPEC = importlib.util.spec_from_file_location("sk_wire_client", _SHARED / "wire_client.py")
_wire = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_wire)
COMMANDS = json.loads((_SHARED / "legacy-routes.json").read_text(encoding="utf-8"))["ae"]


def request(command, payload=None, *, version=None, wait=True, timeout=300):
    major = str(version)[-2:] if version else None
    session_file = RUNTIME / "session.json"
    if not session_file.is_file():
        return {"status": "error", "code": "AE_BRIDGE_NOT_READY", "readiness": "bridgeDisconnected"}
    session = json.loads(session_file.read_text(encoding="utf-8-sig"))
    version_matches = not major or str(session.get("appVersion", "")).split(".", 1)[0] == major
    if not version_matches:
        return {"status": "error", "code": "INCOMPATIBLE_RUNNING_EDITOR"}
    if (
        session.get("host") != "127.0.0.1"
        or type(session.get("port")) is not int
        or not 0 < session["port"] < 65536
        or not isinstance(session.get("token"), str)
        or not version_matches
    ):
        raise ValueError("Invalid local session")
    data = None
    if command == "operation":
        command += "?" + urllib.parse.urlencode({"operationId": payload})
    elif payload is not None:
        data = json.dumps(payload).encode("utf-8")
        if not wait:
            command += "?wait=false"
    url = f"http://127.0.0.1:{session['port']}/{command}"
    headers = {"Authorization": "Bearer " + _wire.token_for(session,"/"+command,payload if data is not None else None), "Content-Type": "application/json"}
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        return json.load(error)
    except TimeoutError:
        return {"status": "error", "code": "AE_REQUEST_TIMEOUT", "readiness": "busy"}
    except (urllib.error.URLError, ConnectionError):
        return {"status": "error", "code": "AE_CONNECTION_UNAVAILABLE", "readiness": "bridgeDisconnected"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=COMMANDS)
    parser.add_argument("argument", nargs="?", help="Operation ID or request JSON file")
    parser.add_argument("--version", type=int)
    parser.add_argument("--async", dest="background", action="store_true", help="Return after accepting a tracked operation")
    parser.add_argument("--timeout", type=float, default=300)
    args = parser.parse_intermixed_args()
    if args.version is not None and not (26 <= args.version <= 99 or 2026 <= args.version <= 2099):
        parser.error("Expected a stable host major or year from 26 / 2026 onward")
    if args.command not in ("state", "refresh") and not args.argument:
        parser.error("command requires an operation ID or request JSON file")
    payload = args.argument if args.command == "operation" else None
    if args.command == "refresh" and not args.argument:
        payload = {}
    elif args.command not in ("state", "operation"):
        payload = json.loads(pathlib.Path(args.argument).read_text(encoding="utf-8-sig"))
    result = request(args.command, payload, version=args.version, wait=not args.background, timeout=args.timeout)
    print(json.dumps(result, ensure_ascii=True))
    sys.exit(0 if result.get("status") in ("success", "accepted") else 1)
