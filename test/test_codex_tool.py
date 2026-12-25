"""Transport tests without a factory, account or model turn."""
import io
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch

cli = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/codex-tool.py"))
dispatch, Hold = cli["dispatch"], cli["Hold"]
TOOL = {"name": "create_flag", "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}}}
SERVER = dict(name="codebook", serverInfo={"name": "codebook"}, authStatus="oAuth",
              httpUrl="https://app.codebook.work/mcp", runtimeStatus="connected", tools={"create_flag": TOOL})


class ToolTests(unittest.TestCase):
    def host(self, response=None, **changes):
        host = Mock(observer="observer")
        host.call.side_effect = [{"data": [{"name": "other"}], "nextCursor": "page2"},
                                 {"data": [dict(SERVER, **changes)]}, response]
        return host

    def test_read_only_discovery(self):
        for action, expected in (("list", ["create_flag"]), ("schema", TOOL)):
            host = self.host()
            self.assertEqual(dispatch(host, action, "create_flag", None), (expected, 0))
            self.assertEqual(host.call.call_count, 2)
            host.call.assert_called_with("mcpServerStatus/list", dict(threadId="observer", limit=100, cursor="page2"))

    def test_untrusted_or_unavailable_never_calls(self):
        for changes in (dict(httpUrl="https://example.org/mcp"), dict(serverInfo=None), dict(authStatus="unsupported"),
                        dict(runtimeStatus="failed"), dict(toolsError="failed"), dict(tools={}),
                        dict(tools={"create_flag": {"name": "other"}}), dict(name="other")):
            host = self.host(**changes)
            with self.assertRaises(Hold):
                dispatch(host, "call", "create_flag", {})
            self.assertEqual(host.call.call_count, 2)
        with self.assertRaises(Hold):
            dispatch(self.host(), "call", "stale", {})

    def test_live_schemas_in_one_request(self):
        host = self.host()
        self.assertEqual(dispatch(host, "schemas", None, None), ({"create_flag": TOOL}, 0))
        self.assertEqual(host.call.call_count, 2)

    @patch("time.sleep")
    def test_waits_only_for_discovery_and_writes_once(self, sleep):
        host = Mock(observer="observer")
        starting = dict(SERVER, serverInfo=None, runtimeStatus="starting", tools={})
        host.call.side_effect = [{"data": [starting]}, {"data": [SERVER]}, {"structuredContent": {"created": True}}]
        self.assertEqual(dispatch(host, "call", "create_flag", {"name": "example"}), ({"created": True}, 0))
        self.assertEqual([x.args[0] for x in host.call.call_args_list],
                         ["mcpServerStatus/list", "mcpServerStatus/list", "mcpServer/tool/call"])
        sleep.assert_called_once()
        host.call.reset_mock(side_effect=True)
        host.call.return_value = {"data": [starting]}
        with self.assertRaisesRegex(Hold, "starting"):
            dispatch(host, "call", "create_flag", {})
        self.assertLessEqual(host.call.call_count, 4)

    def test_discovery_does_not_repeat_a_failed_handshake(self):
        for error, expected in (("HTTP 429 SECRET", "limit"), ("handshake failed SECRET", "connect")):
            host = self.host(toolsError=error, runtimeStatus="starting", serverInfo=None)
            with self.assertRaisesRegex(Hold, expected) as caught:
                dispatch(host, "call", "create_flag", {})
            self.assertNotIn("SECRET", str(caught.exception))
            self.assertEqual(host.call.call_count, 2)

    def test_manager_keeps_tool_argument_names(self):
        host = object.__new__(cli["Host"])
        host.observer = "observer"
        host.call = Mock(return_value={"structuredContent": {"ok": True}})
        args = {"name": "example", "thread": "payload", "tool": "example"}
        self.assertTrue(host.tool("example", **args)["ok"])
        host.call.assert_called_once_with("mcpServer/tool/call", dict(threadId="observer", server="codebook",
                                                                      tool="example", arguments=args))

    def test_argument_name_and_refused_response(self):
        for failed in (True, False):
            data = {"ok": not failed}
            host = self.host(dict(isError=failed, structuredContent=data))
            args = {"name": "example"}
            self.assertEqual(dispatch(host, "call", "create_flag", args), (data, int(failed)))
            self.assertEqual(host.call.call_count, 3)
            host.call.assert_called_with("mcpServer/tool/call", dict(threadId="observer", server="codebook",
                                                                    tool="create_flag", arguments=args))

    def test_requires_an_unambiguous_object(self):
        for text in ('', '[]', 'null', '{"a":{"b":0,"b":1}}', '{"n":1e999}', '{"n":NaN}', '{}{}'):
            with self.assertRaises(Hold):
                cli["arguments"](io.StringIO(text))
        self.assertEqual(cli["arguments"](io.StringIO('{"a":false}')), {"a": False})
