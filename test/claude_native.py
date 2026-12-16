"""Exercise a real print-and-resume loop without a provider, sign-in or external MCP server."""
import datetime
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PLUGIN = Path(__file__).resolve().parents[1]
PREFIX = 'mcp__plugin_codebook_codebook__'
DESCRIPTION = 'The local Codex or Claude Code host reports cumulative usage for one monitored claim, even after interruption.'


class LocalHost(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, value, mime='application/json', status=200):
        data = json.dumps(value).encode() if mime == 'application/json' else value.encode()
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        obj = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path.startswith('/v1/messages'):
            return self.model(obj)
        if self.path != '/mcp':
            return self.reply({}, status=404)
        name = obj['method']
        if name.startswith('notifications/'):
            return self.reply('', mime='text/plain', status=202)
        if name == 'initialize':
            result = dict(protocolVersion=obj['params']['protocolVersion'], capabilities={'tools': {}},
                          serverInfo=dict(name='codebook', version='1'))
        elif name == 'tools/list':
            result = dict(tools=[dict(name=tool, description=DESCRIPTION if tool == 'report_native_usage' else tool,
                                     inputSchema=dict(type='object', properties=dict(run=dict(type='integer'), fence=dict(type='integer'))))
                                 for tool in ['claim_work', 'complete_work', 'report_native_usage']])
        elif name == 'tools/call':
            tool = obj['params']['name']
            args = obj['params']['arguments']
            self.server.calls.append((tool, args))
            data = dict(run=4, recorded=True, where='here', status='completed')
            if tool == 'claim_work':
                until = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=15)
                data = dict(run=4, where='here', agent_monitoring=True, reporting_version=2,
                            lease=dict(fence=7, expires_at=until.isoformat()), brief={})
                if self.server.native:
                    data.update(native_usage_version=1)
            result = dict(content=[dict(type='text', text=json.dumps(data))], structuredContent=data, isError=False)
        else:
            result = {}
        self.reply(dict(jsonrpc='2.0', id=obj['id'], result=result))

    def model(self, obj):
        self.server.requests += 1
        index = self.server.requests
        if index == 2 and self.server.interrupt:
            self.server.blocked.set()
            self.server.exit.wait(15)
            return
        args = dict(run=4) if index == 1 else dict(run=4, fence=7)
        name = 'claim_work' if index == 1 else 'complete_work'
        if index <= 2:
            block = dict(type='tool_use', name=PREFIX + name, id='toolu_' + str(index), input={})
            delta = dict(type='input_json_delta', partial_json=json.dumps(args))
            reason = 'tool_use'
        else:
            block = dict(type='text', text='')
            delta = dict(type='text_delta', text='finished')
            reason = 'end_turn'
        usage = dict(input_tokens=4, output_tokens=1, cache_read_input_tokens=10, cache_creation_input_tokens=6)
        message = dict(type='message', id='msg_' + str(index), content=[], role='assistant', model=obj['model'],
                       usage=usage, stop_reason=None, stop_sequence=None)
        def emit(kind, **kw):
            return f"event: {kind}\ndata: {json.dumps(dict(type=kind, **kw))}\n\n"
        data = emit('message_start', message=message) + emit('content_block_start', index=0, content_block=block)
        data += emit('content_block_delta', index=0, delta=delta) + emit('content_block_stop', index=0)
        data += emit('message_delta', delta=dict(stop_reason=reason, stop_sequence=None), usage=dict(output_tokens=3))
        data += emit('message_stop')
        self.send_response(200)
        self.send_header('request-id', 'req_' + str(index))
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data.encode())


def exercise(native, interrupt=None):
    with tempfile.TemporaryDirectory() as name, ThreadingHTTPServer(('127.0.0.1', 0), LocalHost) as server:
        home = Path(name).resolve()
        url = f'http://127.0.0.1:{server.server_port}'
        plugin = home / 'plugin'
        for part in ['hooks', 'agents', 'types', '.claude-plugin', 'skills/factory-manager/scripts']:
            shutil.copytree(PLUGIN / part, plugin / part)
        (plugin / '.mcp.json').write_text(json.dumps(dict(mcpServers=dict(codebook=dict(type='http', url=url+'/mcp')))))
        server.native, server.calls, server.requests = native, [], 0
        server.interrupt = interrupt
        server.blocked, server.exit = threading.Event(), threading.Event()
        runner = threading.Thread(target=server.serve_forever, daemon=True)
        runner.start()
        try:
            env = dict(HOME=str(home), PATH=os.environ['PATH'], CLAUDE_CONFIG_DIR=str(home / '.claude'),
                       ANTHROPIC_API_KEY='local-only', ANTHROPIC_BASE_URL=url, ENABLE_CLAUDEAI_MCP_SERVERS='false',
                       CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1', DISABLE_AUTOUPDATER='1',
                       HTTP_PROXY='http://127.0.0.1:1', HTTPS_PROXY='http://127.0.0.1:1', NO_PROXY='127.0.0.1')
            session = str(uuid.uuid4())
            for flag in ['--session-id', '--resume', '--resume']:
                cmd = ['claude', '-p', 'exercise', '--agent', 'codebook:factory-worker', '--plugin-dir', str(plugin),
                       '--allowedTools', PREFIX+'claim_work', PREFIX+'complete_work', flag, session, '--max-turns', '4']
                if flag == '--resume':
                    cmd = ['claude', '-p', 'resume only', '--agent', 'codebook:factory-worker', '--plugin-dir', str(plugin),
                           '--session-id' if interrupt else '--resume', str(uuid.uuid4()) if interrupt else session, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk',
                           '--tools', 'ToolSearch']
                with subprocess.Popen(cmd, env=env, cwd=home, stdin=subprocess.DEVNULL, text=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
                    try:
                        if interrupt and flag == '--session-id':
                            assert server.blocked.wait(12)
                            proc.send_signal(interrupt)
                        out, err = proc.communicate(timeout=20)
                        if not (interrupt and flag == '--session-id'):
                            assert proc.returncode == 0, 'Claude exited before the local fixture finished'
                    finally:
                        if proc.poll() is None:
                            proc.kill()
                        server.exit.set()
                if flag == '--session-id' and not interrupt:
                    initial = [k for k, _ in server.calls]
                    assert initial == ['claim_work', 'complete_work'] + (['report_native_usage'] if native else []), initial
                    if native:
                        assert server.calls[-1][1]['usage']['total_tokens'] == 46
            reports = [a for k, a in server.calls if k == 'report_native_usage']
            print('native', native, 'interrupt', interrupt, [r['usage']['total_tokens'] for r in reports])
            assert len(reports) == 1
            report, = reports
            count = 1 if interrupt else 2
            assert report['usage'] == dict(input_tokens=20*count, output_tokens=3*count,
                                           cached_tokens=10*count, total_tokens=23*count)
            assert report['activity']['requests']['count'] == count
            assert bool([a for k, a in server.calls if k == 'complete_work']) == (not interrupt)
            assert (report['run'], report['fence']) == (4, 7)
            assert not set(report) - {'usage', 'run', 'fence', 'measured_at', 'activity'}
        finally:
            server.shutdown()
            runner.join()


if __name__ == '__main__':
    exercise(True)
    exercise(False)
    exercise(True, signal.SIGKILL)
    exercise(True, signal.SIGINT)
