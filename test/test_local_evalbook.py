"""Exercise approval discovery through the signed proof transport without starting any live work."""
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

    def tool(self, name, **args):
        self.calls.append((name, args))
        if name == 'local_proofs' and args == SCOPE:
            return {'proofs': [{'proof': PROOF, 'story': STORY}] if self.pending else []}
        if name == 'story_status' and args == {**SCOPE, 'story': STORY, 'limit': 1}:
            return {k: {k: v} for k, v in {**SCOPE, 'workflow': self.workflow, 'story': STORY}.items()}
        if name == 'proof_result' and args == {'story': STORY, 'proof': PROOF, 'factory': 'bookbag', 'wait_ms': 0}:
            return self.result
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

    def drain(self, retry=False):
        return bridge.drain(self.host, SCOPE, {'cwd': '/'}, self.records, lambda x: self.saved.append(copy.deepcopy(x)),
                            manager['scoped_story_status'], retry=retry, notify=self.notices)

    def test_external_approval_discovered_once_signed_by_evalbook(self):
        def execute(node, step, path, on_device):
            self.assertEqual((node, step, path), ('/node', (KEY, '12', REPO, bridge.ORIGIN, ''), os.path.realpath(self.path)))
            self.assertEqual(self.saved[-1]['4']['attempts'][KEY], 'started')
            on_device('abc1234567')
            self.host.result = copy.deepcopy(DONE)
            return 0
        with patch.object(bridge, 'runtime', return_value='/node'), patch.object(bridge, 'execute', side_effect=execute) as called:
            self.drain()
            self.assertEqual(self.records['4']['commands'], [{'status': 'passed', 'verified': True, 'exit_code': 0}])
            self.assertNotIn('hold', self.records['4'])
            self.assertTrue(self.records['4']['finished'])
            self.host.pending = False
            self.drain(retry=True)
            self.assertEqual(called.call_count, 1)
            self.assertEqual(self.notices.call_count, 1)
            self.assertTrue(self.records['4']['finished'])
        self.assertEqual([name for name, _ in self.host.calls], ['local_proofs','story_status','proof_result',
                         'setup_guide','setup_guide','proof_result','local_proofs'])

    def test_hold_recovers_without_duplicate_notice_or_submission(self):
        with patch.object(bridge, 'runtime', side_effect=bridge.Prerequisite('Start Docker.')), patch.object(bridge, 'execute') as exe:
            self.drain()
            self.drain()
            self.notices.assert_called_once_with()
            exe.assert_not_called()
        with patch.object(bridge, 'runtime', return_value='/node'), patch.object(bridge, 'execute', return_value=0) as exe:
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
            {'local_actions':[{**ACTION, 'program': {'url':bridge.ORIGIN + '/api/v1/runner/program','sha256':'a'*64}}]},
        ]
        with patch.object(bridge, 'runtime') as rt, patch.object(bridge, 'execute') as exe:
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

    def test_launcher_scrubs_process_driver_and_node_preloads(self):
        proc = MagicMock()
        proc.__enter__.return_value = proc
        proc.stdout = ['private runner output\n', 'device 0123456789\n', 'device 0123456789 extra\n']
        proc.wait.return_value = 0
        notify = MagicMock()
        with patch.dict(os.environ, {'NODE_OPTIONS':'--require bad','EVALBOOK_RUNNER_ALLOW_PROCESS_DRIVER':'1'}), \
                patch.object(bridge.subprocess,'Popen',return_value=proc) as launch:
            rc = bridge.execute('/node',(KEY,'12',REPO,bridge.ORIGIN,''), self.path, notify)
        self.assertEqual(rc, 0)
        notify.assert_called_once_with('0123456789')
        args, context = launch.call_args
        self.assertEqual(args[0], ['/node', str(bridge.RUNNER), bridge.ORIGIN,KEY,'12',self.path,''])
        self.assertEqual(context['cwd'], '/')
        self.assertNotIn('NODE_OPTIONS',context['env'])
        self.assertNotIn('EVALBOOK_RUNNER_ALLOW_PROCESS_DRIVER',context['env'])
        mismatched = subprocess.run(['node',str(bridge.RUNNER),bridge.ORIGIN,KEY,'12',self.path,'0'*64])
        self.assertEqual(mismatched.returncode,20)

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
