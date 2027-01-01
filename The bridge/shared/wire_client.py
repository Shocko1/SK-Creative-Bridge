"""Select a scoped credential from the current private SK session."""
import re


def token_for(session, endpoint, payload=None):
    if 'scopeVersion' not in session:
        return session['token']  # existing host loaded before the adapter upgrade
    rules = session.get('scopeRules')
    if session['scopeVersion'] != 1 or not isinstance(rules, dict):
        raise ValueError("INVALID_SESSION_SCOPE")
    action = payload.get('action', '') if isinstance(payload, dict) else ''
    base = endpoint.split('?')[0] + ' '
    key = base if rules.get(base) == 'export' else base + (action if isinstance(action, str) else '')
    scope = 'read' if payload is None else rules.get(key, 'edit')
    token = session[{'read': 'token', 'edit': 'editToken', 'export': 'exportToken'}[scope]]
    if not isinstance(token, str) or not re.fullmatch(r'[0-9a-f]{64}', token):
        raise ValueError("INVALID_SESSION_SCOPE")
    return token
