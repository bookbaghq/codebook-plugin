"""Exercise approval discovery through the signed proof transport without starting any live work."""
import base64
import hashlib
import copy
import fcntl
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import types
import unittest
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
manager = runpy.run_path(str(ROOT / 'scripts/codex-manager.py'))
bridge = manager['local_evalbook']
SCOPE = {'factory': 'bookbag', 'workflow': 'wf1'}
STORY = 'saved-story'
PROOF = 4
KEY = 'fp_' + 'a' * 32
PUBLIC_KEY = 'MCowBQYDK2VwAyEA' + 'A' * 43
HASH = hashlib.sha256(base64.urlsafe_b64decode(PUBLIC_KEY + '=')).hexdigest()
REPO = 'bookbaghq/fixture'
ACTION = {'kind': 'evalbook_local_command', 'proof_id': KEY, 'project_id': 12,
          'repository': REPO, 'url': bridge.ORIGIN}
QUEUED = {'proof': PROOF, 'finished': False, 'where': 'here', 'executor': 'evalbook',
          'repository': REPO, 'local_actions': [ACTION], 'commands': []}
DONE = {'proof': PROOF, 'finished': True, 'commands': [
    {'status': 'passed', 'verified': True, 'exit_code': 0, 'detail': 'private command output'}]}


class Host:
    def __init__(self, path):
        self.path = path
        self.calls = []
        self.pending = True
        self.result = copy.deepcopy(QUEUED)
        self.workflow = SCOPE['workflow']
        # None: authorize_proof_host is guarded, so CodeBook writes owner question 18 and answers OWNER_APPROVAL_REQUIRED.
        self.direct = None

    def tool(self, name, **args):
        self.calls.append((name, args))
        if name == 'local_proofs' and args == SCOPE:
            return {'proofs': [{'proof': PROOF, 'story': STORY}] if self.pending else []}
        if name == 'story_status' and args == {**SCOPE, 'story': STORY, 'limit': 1}:
            return {k: {k: v} for k, v in {**SCOPE, 'workflow': self.workflow, 'story': STORY}.items()}
        if name == 'proof_result' and args == {'story': STORY, 'proof': PROOF, 'factory': 'bookbag', 'wait_ms': 0}:
            return self.result
        if name == 'authorize_proof_host' and args == {'factory': SCOPE['factory'], 'devices': [{'proof_id': KEY, 'public_key': PUBLIC_KEY}]}:
            if self.direct is None:
                raise bridge.OwnerApproval('authorize_proof_host waits for the owner.', 18, {'tool': name, 'args': args})
            return copy.deepcopy(self.direct)
        if name == 'setup_guide':
            if args == {'checkout_offset': 0}:
                return {'saved_checkouts': [], 'next_checkout_offset': 1}
            if args == {'checkout_offset': 1}:
                return {'saved_checkouts': [{'repository': REPO, 'checkout_path': self.path}]}
        raise AssertionError((name, args))


class LocalProof(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = self.temp.name
        subprocess.run(['git', 'init', '-q', self.path], check=True)
        subprocess.run(['git', '-C', self.path, 'remote', 'add', 'origin', 'https://github.com/' + REPO + '.git'], check=True)
        self.host = Host(self.path)
        self.records, self.saved = {}, []
        self.notices = MagicMock()
        self.addCleanup(patch.stopall)
        patch.object(bridge, 'node_program', return_value='/node').start()
        self.environment = patch.dict(os.environ, {'EVALBOOK_API_KEY': '', 'EVALBOOK_API_KEY_FILE': ''}).start()

    def drain(self, retry=False):
        return bridge.drain(self.host, SCOPE, {'cwd': '/'}, self.records, lambda x: self.saved.append(copy.deepcopy(x)),
                            manager['scoped_story_status'], retry=retry, notify=self.notices)

    @patch.dict(os.environ, {'EVALBOOK_API_KEY': 'fixture'})
    def test_external_approval_discovered_once_signed_by_evalbook(self):
        def execute(node, step, path, mode):
            self.assertEqual((node, step, path), ('/node', (KEY, '12', REPO, bridge.ORIGIN, ''), os.path.realpath(self.path)))
            self.assertEqual(self.saved[-1]['4']['attempts'][KEY], 'started')
            self.assertEqual(mode, 'bearer')
            self.host.result = copy.deepcopy(DONE)
            return subprocess.CompletedProcess([], 0)
        with patch.object(bridge, 'runtime'), patch.object(bridge, 'invoke', side_effect=execute) as called:
            self.drain()
            self.assertEqual(self.records['4']['commands'], [{'status': 'passed', 'verified': True, 'exit_code': 0}])
            self.assertNotIn('hold', self.records['4'])
            self.assertTrue(self.records['4']['finished'])
            self.host.pending = False
            self.drain(retry=True)
            self.assertEqual(called.call_count, 1)
            self.notices.assert_not_called()
            self.assertTrue(self.records['4']['finished'])
        self.assertEqual([name for name, _ in self.host.calls], ['local_proofs','story_status','proof_result',
                         'setup_guide','setup_guide','proof_result','local_proofs'])

    def test_hold_recovers_without_duplicate_notice_or_submission(self):
        credentials = Path(self.path) / 'evalbook-credential'
        credentials.write_text('fixture')
        os.environ['EVALBOOK_API_KEY_FILE'] = str(credentials)
        with patch.object(bridge, 'runtime', side_effect=bridge.Prerequisite('Start Docker.')), patch.object(bridge, 'invoke') as exe:
            self.drain()
            self.drain()
            self.notices.assert_called_once_with()
            exe.assert_not_called()
        with patch.object(bridge, 'runtime'), patch.object(bridge, 'invoke', return_value=subprocess.CompletedProcess([], 0)) as exe:
            self.drain()
            self.drain(retry=True)
            self.assertEqual(self.records['4']['attempts'][KEY], 'submitted')
            self.assertNotIn('hold', self.records['4'])
            exe.assert_called_once()
            self.host.pending = False
            self.host.result = copy.deepcopy(DONE)
            self.drain()
            self.assertTrue(self.records['4']['finished'])

    def test_invalid_receipts_and_foreign_workflow_never_execute(self):
        cases = [
            {'executor': 'claude'}, {'where':'cloud'}, {'proof':123},
            {'local_actions':[{**ACTION, 'url': 'https://somewhere.invalid'}]},
            {'local_actions':[{**ACTION, 'repository': 'different/checkout'}]},
            {'local_actions':[{**ACTION, 'kind':'shell_command'}]},
            {'local_actions':[{**ACTION, 'program': {'url':bridge.ORIGIN + '/api/v1/runner/program','sha256':'A'*64}}]},
            {'local_actions':[{**ACTION, 'program': {'url':bridge.ORIGIN + '/api/v1/runner/program','sha256':'a'*63}}]},
            {'local_actions':[{**ACTION, 'program': {'url':bridge.ORIGIN + '/api/v1/runner/other','sha256':'a'*64}}]},
            {'local_actions':[{**ACTION, 'program': {'url':bridge.ORIGIN + '/api/v1/runner/program'}}]},
        ]
        with patch.object(bridge, 'runtime') as rt, patch.object(bridge, 'invoke') as exe:
            for change in cases:
                self.records = {}
                self.host.result = {**QUEUED, **change}
                self.drain()
            self.host.result = copy.deepcopy(QUEUED)
            self.host.workflow = 'different'
            self.drain()
            self.host.workflow = SCOPE['workflow']
            subprocess.run(['git','-C',self.path,'remote','set-url','origin','https://github.com/other/repo.git'],check=True)
            self.drain()
            rt.assert_not_called()
            exe.assert_not_called()

    @patch.dict(os.environ, {'EVALBOOK_API_KEY': 'fixture'})
    def test_declared_runner_program_is_passed_through_without_a_plugin_pin(self):
        # A runner release the plugin has never seen: the launcher verifies its SHA-256 against these bytes.
        digest = 'd9be8f5832aa3c4f590c62d77df6c393a8f4a3d90d13916922a76415ca065e77'
        program = {'url': bridge.ORIGIN + '/api/v1/runner/program', 'sha256': digest}
        self.host.result = {**QUEUED, 'local_actions': [{**ACTION, 'program': program}]}
        with patch.object(bridge, 'runtime'), patch.object(bridge, 'invoke', return_value=subprocess.CompletedProcess([], 0)) as exe:
            self.drain()
        exe.assert_called_once()
        self.assertEqual(exe.call_args[0][1], (KEY, '12', REPO, bridge.ORIGIN, digest))
        self.assertEqual(self.records['4']['attempts'][KEY], 'submitted')
        self.assertNotIn('hold', self.records['4'])

    def test_launcher_scrubs_secrets_and_process_driver(self):
        variables = {'NODE_OPTIONS': '--require bad', 'EVALBOOK_RUNNER_ALLOW_PROCESS_DRIVER': '1',
                     'EVALBOOK_API_KEY': 'fixture', 'EVALBOOK_API_KEY_FILE': 'fixture-file'}
        for mode in ('challenge', 'device', 'bearer'):
            with self.subTest(mode=mode), patch.dict(os.environ, variables), patch.object(bridge.subprocess, 'run') as launch:
                bridge.invoke('/node', (KEY, '12', REPO, bridge.ORIGIN, ''), self.path, mode)
                args, context = launch.call_args
                self.assertEqual(args[0], ['/node', str(bridge.RUNNER), bridge.ORIGIN, KEY, '12', self.path, '', mode])
                self.assertEqual(context['cwd'], '/')
                self.assertNotIn('NODE_OPTIONS', context['env'])
                self.assertNotIn('EVALBOOK_RUNNER_ALLOW_PROCESS_DRIVER', context['env'])
                self.assertEqual(context['env'].get('EVALBOOK_API_KEY'), 'fixture' if mode == 'bearer' else None)
                self.assertNotIn('EVALBOOK_API_KEY_FILE', context['env'])
        for digest, mode, expected in [('Z'*64, 'device', 20), ('0'*63, 'device', 20), ('', 'arbitrary', 22)]:
            result = subprocess.run(['node', str(bridge.RUNNER), bridge.ORIGIN, KEY, '12', self.path, digest, mode])
            self.assertEqual(result.returncode, expected)

    def authorize_calls(self):
        return [n for n, _ in self.host.calls].count('authorize_proof_host')

    def test_owner_question_resumes_same_key_and_returns_only_signed_receipt(self):
        modes = []
        def runner(node, step, path, mode):
            self.assertEqual((node, step, path), ('/node', (KEY, '12', REPO, bridge.ORIGIN, ''), os.path.realpath(self.path)))
            modes.append(mode)
            if mode == 'challenge':
                return subprocess.CompletedProcess([], 0, stdout=PUBLIC_KEY)
            self.assertEqual(mode, 'device')
            self.assertEqual(self.saved[-1]['4']['attempts'][KEY], 'started')
            self.host.result = copy.deepcopy(DONE)
            return subprocess.CompletedProcess([], 0)
        with patch.object(bridge, 'runtime') as engine, patch.object(bridge, 'invoke', side_effect=runner):
            self.drain()
            self.assertEqual(self.records['4']['devices'][KEY], {'status': 'asked', 'question': 18, 'public_key': PUBLIC_KEY})
            self.assertIn('CodeBook question 18', self.records['4']['hold'])
            self.drain()
            self.assertEqual(modes, ['challenge'])
            engine.assert_not_called()
            self.notices.assert_called_once_with()
            # The owner's yes ran authorize_proof_host as them; a new process reloads the recorded question.
            self.records = copy.deepcopy(self.saved[-1])
            with patch.dict(os.environ, {'EVALBOOK_API_KEY': 'subsequently-configured'}):
                self.drain()
            self.assertEqual(modes, ['challenge'])
            self.drain(retry=True)
            self.assertEqual(modes, ['challenge','challenge','device'])
            self.assertTrue(self.records['4']['finished'])
            self.assertTrue(self.records['4']['commands'][0]['verified'])
            self.assertEqual(self.authorize_calls(), 1)
            engine.assert_called_once()

    def test_missing_or_empty_credential_falls_back_to_chat(self):
        path = Path(self.path) / 'credential'
        with patch.dict(os.environ, {'EVALBOOK_API_KEY': '  ', 'EVALBOOK_API_KEY_FILE': str(path)}):
            self.assertIsNone(bridge.bearer_source())
            path.write_text(' \n')
            with patch.object(bridge, 'runtime') as engine, patch.object(bridge, 'invoke', return_value=subprocess.CompletedProcess([],0,stdout=PUBLIC_KEY)) as run:
                self.drain()
                self.assertEqual(run.call_args.args[-1], 'challenge')
                self.assertEqual(self.records['4']['devices'][KEY]['status'], 'asked')
                engine.assert_not_called()
            path.write_text('fixture')
            self.assertEqual(bridge.bearer_source(), 'EVALBOOK_API_KEY_FILE')

    def test_declined_device_is_never_asked_again_across_restart_and_changed_credentials(self):
        # Upgrade an old client which tried browser enrollment but never got a claim.
        self.records['4'] = {'story': STORY, 'attempts': {KEY:'held'}, 'hold':'Confirm device abc in EvalBook.'}
        with patch.object(bridge, 'runtime') as engine, patch.object(bridge, 'invoke', return_value=subprocess.CompletedProcess([],0,stdout=PUBLIC_KEY)) as runner:
            self.drain()
            # The owner answers no: nothing changes in CodeBook, and this host never calls authorize_proof_host again.
            self.drain()
            self.records = copy.deepcopy(self.saved[-1])
            with patch.dict(os.environ, {'EVALBOOK_API_KEY': 'later'}):
                self.drain()
            self.assertEqual(self.records['4']['devices'][KEY]['status'], 'asked')
            self.assertEqual(self.records['4']['attempts'], {})
            self.assertEqual(self.authorize_calls(), 1)
            engine.assert_not_called()
            runner.assert_called_once()
        # An explicit operator retry runs the same key; EvalBook refuses a device the owner never allowed.
        with patch.object(bridge, 'runtime') as engine, patch.object(bridge, 'invoke', side_effect=[
                subprocess.CompletedProcess([],0,stdout=PUBLIC_KEY), subprocess.CompletedProcess([],22)]):
            self.drain(retry=True)
            self.assertEqual(self.records['4']['attempts'][KEY], 'held')
            self.assertEqual(self.authorize_calls(), 1)

    def test_mismatched_answer_or_changed_local_key_never_executes(self):
        with patch.object(bridge, 'runtime') as engine, patch.object(bridge, 'invoke', return_value=subprocess.CompletedProcess([],0,stdout=PUBLIC_KEY)) as runner:
            for mismatch in [{'devices': []}, {'devices': [{'proof_id': 'fp_'+'b'*32, 'authorized': True}]},
                             {'devices': [{'proof_id': KEY, 'authorized': True}, {'proof_id': KEY, 'authorized': True}]}, {}]:
                self.records = {}
                self.host.direct = mismatch
                self.drain()
                self.assertIn('decision', self.records['4']['hold'])
            self.records = {}
            self.host.direct = {'devices': [{'proof_id': KEY, 'authorized': False, 'reason': 'not waiting'}]}
            self.drain()
            self.assertEqual(self.records['4']['devices'][KEY]['status'], 'stale')
            self.drain(retry=True)
            self.records = {}
            self.host.direct = {'devices': [{'proof_id': KEY, 'authorized': True}]}
            self.drain()
            self.assertEqual(self.records['4']['devices'][KEY]['status'], 'approved')
            self.records['4']['attempts'] = {}
            runner.return_value = subprocess.CompletedProcess([],0,stdout='MCowBQYDK2VwAyEA'+'B'*43)
            self.drain(retry=True)
            self.assertIn('changed', self.records['4']['hold'])
            engine.assert_called_once()

    def test_shared_collector_lock_prevents_competing_managers(self):
        with (Path(self.path)/'proofs.lock').open('a+') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            self.assertEqual(manager['collect_proofs'](Path(self.path),SCOPE,{}),{'running':True})
        supervisor = types.SimpleNamespace(folder=Path(self.path), next_proof_read=0, proof_process=None,
                                          config=SCOPE, host=self.host)
        with patch('subprocess.Popen') as launch:
            manager['Manager'].observe_local_proofs(supervisor)
            self.assertEqual(launch.call_args.args[0][2:], ['proofs','--factory','bookbag','--workflow','wf1'])
            self.assertEqual(self.host.calls, [('local_proofs',SCOPE)])

    def test_starts_only_existing_selected_local_vm_and_bounds_retry(self):
        attempted = []
        endpoint = 'ssh://core@127.0.0.1:2222/run/user/501/podman/podman.sock'
        def fake(args, **kwargs):
            _, *cmd = args
            if cmd == ['--version']: code, out = 0, 'v22.0.0'
            elif cmd == ['info']: code, out = 1, ''
            elif cmd[:3] == ['system','connection','list']: code, out = 0, 'selected true ' + endpoint
            elif cmd[:2] == ['machine','inspect'] and cmd[-1] == 'selected': code, out = 0, 'selected stopped 2222'
            elif cmd == ['machine','start','selected']: attempted.append(cmd); code, out = 1, ''
            else: self.fail(f'unexpected {cmd}')
            return subprocess.CompletedProcess(args,code,stdout=out)
        group = {}
        saves = []
        with patch.object(bridge.shutil, 'which', side_effect=lambda name, path: '/'+name if name in ('podman','node') else None), \
                patch.object(bridge.subprocess, 'run', side_effect=fake):
            for _ in range(2):
                with self.assertRaisesRegex(bridge.Prerequisite,'selected Podman VM'):
                    bridge.runtime(group,lambda:saves.append(copy.deepcopy(group)),False)
            self.assertEqual(len(attempted),1)
            self.assertEqual(saves,[{'vm_start':'selected'}])
            with self.assertRaises(bridge.Prerequisite):
                bridge.runtime(group,lambda:None,True)
            self.assertEqual(len(attempted),2)
            endpoint = 'ssh://core@remote.example:2222/sock'
            self.assertIsNone(bridge.selected_vm('/podman',{}))
            endpoint = 'ssh://core@127.0.0.1:3333/sock'
            self.assertIsNone(bridge.selected_vm('/podman',{}))


if __name__ == '__main__':
    unittest.main()
