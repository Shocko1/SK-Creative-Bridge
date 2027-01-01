"""No real application settings or connections. Local workspace and config safety."""
from pathlib import Path
import unittest
from unittest.mock import patch
import tempfile
import sys
import os
import json

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'The bridge' / 'Mcp'))
import client_link as c


class FirstUse(unittest.TestCase):
    def setUp(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.home = Path(td.name).resolve()
        self.work = self.home / 'مونتاج & SK'
        self.work.mkdir()
        self.enterContext(patch.object(c, 'RUNTIME', Path(sys.executable)))
        self.enterContext(patch.object(c, 'probe', return_value={'status': 'success'}))
        self.enterContext(patch.dict(os.environ, {'CODEX_HOME': str(self.home / 'codex-test')}))
        self.enterContext(patch.object(Path, 'home', return_value=self.home))

    def link(self, name, apply=False):
        return c.connect(name, self.work, apply=apply)

    def test_three_clients_dry_run_install_once_preserve_entries(self):
        for name, rel in c.PATHS.items():
            file = self.work / rel
            file.parent.mkdir(parents=True, exist_ok=True)
            before = (b'# preserve me\n[mcp_servers.notes]\ncommand="sample"\n' if name == 'codex'
                      else b'{"comment":"local","mcpServers":{"notes":{"command":"sample"}}}')
            file.write_bytes(before)
            self.assertFalse(self.link(name)['linked'])
            self.assertEqual(file.read_bytes(), before)
            result = self.link(name, True)
            self.assertTrue(result['changed'])
            self.assertFalse(result['activeChatVerified'])
            raw = file.read_bytes()
            doc = c.document(name, raw)
            entries = c.entry(name, doc)
            self.assertEqual(entries['notes']['command'], 'sample')
            self.assertEqual(entries['sk'], c.descriptor(name))
            if name == 'codex':
                self.assertTrue(raw.startswith(before))
            else:
                self.assertEqual(doc['comment'], 'local')
            self.assertFalse(self.link(name, True)['changed'])
            self.assertEqual(raw, file.read_bytes())

    def test_recognize_existing_user_scope_without_duplicates(self):
        for name, user in [('codex', self.home/'codex-test/config.toml'), ('antigravity', self.home/'.gemini/config/mcp_config.json')]:
            user.parent.mkdir(parents=True, exist_ok=True)
            user.write_bytes(c.add(name, b''))
            self.assertEqual(self.link(name, True)['scope'], 'user')
            self.assertFalse((self.work / c.PATHS[name]).exists())

    def test_leave_conflicts_disabled_corruption_and_duplicates_intact(self):
        item = c.descriptor('claude')
        file = self.work / '.mcp.json'
        for raw in (b'{', b'{"mcpServers":1}', b'{"mcpServers":{},"mcpServers":{}}',
                    b'{"mcpServers":{"sk":{"command":"other"}}}',
                    json.dumps({'mcpServers':{'sk':dict(item, disabled=True)}}).encode(),
                    json.dumps({'mcpServers':{'SK':item}}).encode()):
            file.write_bytes(raw)
            with self.assertRaises(ValueError):
                self.link('claude', True)
            self.assertEqual(file.read_bytes(), raw)

    def test_fail_probe_and_concurrent_changes_do_not_edit_config(self):
        file = self.work / '.mcp.json'
        with patch.object(c, 'probe', side_effect=ValueError('MCP_HANDSHAKE_FAILED')):
            with self.assertRaisesRegex(ValueError, 'MCP_HANDSHAKE_FAILED'):
                self.link('claude', True)
            self.assertFalse(file.exists())
        file.write_bytes(b'{}')
        with self.assertRaisesRegex(ValueError, 'CONFIG_CHANGED'):
            c.write(file,b'',b'x')
        self.assertEqual(file.read_bytes(), b'{}')

    def test_skip_redirected_files_and_relative_workspaces(self):
        for path in (Path('relative'), Path(self.work.anchor)):
            with self.assertRaisesRegex(ValueError,'EXPLICIT_WORKSPACE_REQUIRED'):
                c.connect('codex',path)
        other = self.work/'test'
        other.write_bytes(b'{}')
        os.link(other, self.work/'.mcp.json')
        with self.assertRaisesRegex(ValueError,'CONFIG_FILE_UNSUPPORTED'):
            self.link('claude', True)
        self.assertEqual(other.read_bytes(), b'{}')

    def test_generic_never_changes_a_config(self):
        self.assertEqual(c.connect('generic')['entry']['mcpServers']['sk'], c.descriptor('generic'))
        with self.assertRaisesRegex(ValueError,'GENERIC_HOST'):
            c.connect('generic', self.work, True)
        self.assertEqual(list(self.work.iterdir()),[])


if __name__ == '__main__':
    unittest.main()
