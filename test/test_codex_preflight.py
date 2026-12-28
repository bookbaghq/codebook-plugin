"""Offline tests for release checks, MCP discovery and optional folder comparison."""
import contextlib
import io
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import Mock, patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/check-codex-tools.py"
check = runpy.run_path(str(SCRIPT))
release = check["codex_release"]
Hold = check["Hold"]
verify, folders = check["verify"], check["folders"]


def status(key, **changes):
    tools = {name: {"name": name, "inputSchema": {"properties": {k: {"type": v} for k, v in fields.items()}}}
             for name, fields in check["EXPECTED"][key].items()}
    if key == "codebook":
        shared = tools["write_skill"]["inputSchema"]["properties"]
        shared["action"]["enum"] = ["create", "publish"]
        shared["files"]["items"] = {"properties": {f: {"type": "string"} for f in ("path", "text", "before", "after")}}
        tools["edit_agent"]["inputSchema"]["properties"]["action"] = {"type": "string", "enum": ["update", "publish"]}
        for name in ("report_native_usage", "complete_work", "report_agent_job"):
            activity = tools[name]["inputSchema"]["properties"]["activity"]
            props = {k: {"type": v} for k, v in check["ACTIVITY_FIELDS"].items()}
            props["request_log"]["items"] = {"properties": {
                k: {"type": "integer"} for k in ("duration_ms", "first_token_ms")}}
            props["tool_timings"]["items"] = {"properties": {"duration_ms": {"type": "integer"}}}
            activity["properties"] = props
    return dict({"name": key, "serverInfo": {"name": key}, "authStatus": "oAuth", "runtimeStatus": "connected",
                 "httpUrl": check["cli"]["SERVERS"][key][1], "tools": tools}, **changes)


def host_for(*servers):
    host = Mock(observer="read-only-check")
    host.call.return_value = {"data": list(servers)}
    return host


class CatalogTests(unittest.TestCase):
    def test_pending_hook_signal_is_codebook_only_and_optional(self):
        row = dict(pluginId=release.HOOKS, enabled=True, isManaged=False, trustStatus="trusted")
        host = Mock()
        def pending(last):
            host.call.return_value = {"data": [{"errors": [], "hooks": [row]*4 + [last]}]}
            return check["pending_hooks"](host)
        self.assertFalse(pending(row))
        self.assertTrue(pending(dict(row, trustStatus="untrusted")))
        self.assertTrue(pending(dict(row, trustStatus="modified")))
        for change in ({"pluginId": "other"}, {"enabled": False}, {"isManaged": True}):
            self.assertFalse(pending(dict(row, trustStatus="modified", **change)))
        host.call.side_effect = Hold("unsupported")
        self.assertFalse(check["pending_hooks"](host))

    def test_standalone_skill_contract_is_checked_without_publishing(self):
        tools = status("codebook")["tools"]
        self.assertEqual(check["missing"]("codebook", tools), [])
        fields = tools["write_skill"]["inputSchema"]["properties"]
        fields["action"]["enum"].remove("create")
        del fields["files"]["items"]["properties"]["text"]
        del tools["workflow_skills"]["inputSchema"]["properties"]["file"]
        del tools["edit_agent"]["inputSchema"]["properties"]["add_file"]
        self.assertCountEqual(check["missing"]("codebook", tools), [
            "workflow_skills.file", "edit_agent.add_file", "write_skill.action.create", "write_skill.files.text"])

    def test_creation_approval_and_read_back_must_be_available(self):
        for server, names in [
            ("codebook", ("create_agent", "answer_question")),
            ("skillboard", ("find_skill", "open_skill", "new_skill", "suggest_change")),
        ]:
            for name in names:
                with self.subTest(tool=name):
                    tools = status(server)["tools"]
                    tools.pop(name, None)
                    self.assertEqual(check["missing"](server, tools), [name])

    def test_wrong_publication_argument_types_fail_without_invoking_tools(self):
        codebook, board = status("codebook"), status("skillboard")
        for server, name, key in [
            (codebook, "create_agent", "workflow"),
            (codebook, "answer_question", "approve"),
            (board, "open_skill", "skill"),
            (board, "suggest_change", "base"),
        ]:
            server["tools"][name]["inputSchema"]["properties"][key] = {"type": "object"}
        host = host_for(codebook, board)
        with self.assertRaises(Hold) as caught:
            verify(host)
        for arg in ("create_agent.workflow", "answer_question.approve", "open_skill.skill", "suggest_change.base"):
            self.assertIn(arg, str(caught.exception))
        self.assertNotIn("mcpServer/tool/call", [call.args[0] for call in host.call.call_args_list])

    def test_shared_file_edits_require_read_path_publish_action_and_claim_fields(self):
        tools = status("codebook")["tools"]
        self.assertEqual(check["missing"]("codebook", tools), [])
        del tools["agent"]["inputSchema"]["properties"]["file"]
        fields = tools["edit_agent"]["inputSchema"]["properties"]
        fields["action"]["enum"].remove("publish")
        del fields["fence"]
        fields["skill_version"]["type"] = "string"
        self.assertCountEqual(check["missing"]("codebook", tools),
                              ["agent.file", "edit_agent.fence", "edit_agent.skill_version", "edit_agent.action.publish"])

    def test_checks_both_directions_and_presence_not_order(self):
        expected = {"flag": ["name!", "run"], "old": []}
        actual = {"extra": {}, "flag": {"inputSchema": {"properties": {"name": {}, "story": {}}}}}
        self.assertEqual(check["compare_catalog"](expected, actual), [
            "new tool extra", "required status changed for flag.name", "missing flag.run",
            "new flag.story", "missing tool old"])
        same = {"flag": {"inputSchema": {"required": ["name"], "properties": {"run": {}, "name": {}}}}}
        self.assertEqual(check["compare_catalog"]({"flag": expected["flag"]}, same), [])

    def test_reviewbook_catalog_is_a_pair_and_validates_every_argument(self):
        base = {"change_factory_setting": ["factory!"]}
        setting = {"inputSchema": {"properties": {"factory": {}}, "required": ["factory"]}}
        tools = {"change_factory_setting": setting}
        def differences():
            return check["compare_catalog"](check["visible_catalog"](base, tools), tools)
        self.assertEqual(differences(), [])
        setting["inputSchema"]["properties"]["station"] = {}
        self.assertEqual(differences(), ["new change_factory_setting.station"])
        keys = ["factory", "tool", "run", "input"]
        tools["review_change"] = {"inputSchema": {"properties": dict.fromkeys(keys, {}), "required": keys}}
        self.assertEqual(differences(), [])
        keys.pop()
        del setting["inputSchema"]["properties"]["station"]
        self.assertEqual(differences(), ["missing change_factory_setting.station",
                                       "required status changed for review_change.input"])
        self.assertEqual(base, {"change_factory_setting": ["factory!"]})

    def test_optional_check_reuses_discovery_and_never_calls_a_tool(self):
        host = host_for(status("codebook"), status("skillboard"))
        reference = {key: list(fields) for key, fields in check["EXPECTED"]["codebook"].items()}
        with contextlib.redirect_stdout(io.StringIO()) as output:
            verify(host, reference)
        self.assertIn("PASS CodeBook catalog", output.getvalue())
        with self.assertRaisesRegex(Hold, "missing tool obsolete"):
            verify(host, {**reference, "obsolete": []})
        self.assertEqual([c.args[0] for c in host.call.call_args_list], ["mcpServerStatus/list"] * 4)


class DiscoveryTests(unittest.TestCase):
    def test_startup_uses_only_named_live_servers_without_starting_an_observer_thread(self):
        host = host_for(status("codebook", runtimeStatus=None), status("skillboard", runtimeStatus=None))
        host.observer = None
        with patch.dict(check["main"].__globals__, Host=Mock(return_value=host)), \
             patch.object(release, "check") as version, patch("sys.argv", [str(SCRIPT), "--ensure"]):
            self.assertEqual(check["main"](), 0)
        version.assert_called_once_with(True)
        host.open.assert_called_once_with(os.getcwd(), observe=False)
        self.assertEqual([c.args for c in host.call.call_args_list],
                         [("mcpServerStatus/list", {"serverName": key, "limit": 100}) for key in check["EXPECTED"]]
                         + [("hooks/list", {"cwds": [os.getcwd()]})])
        host.close.assert_called_once()

    def test_absent_runtime_state_requires_direct_discovery_and_verified_identity(self):
        for observer, changes in [("thread",{}), (None,{"authStatus":"unsupported"}),
                                  (None,{"serverInfo":None}), (None,{"runtimeStatus":"failed"})]:
            server = status("codebook", runtimeStatus=None)
            server.update(changes)
            host = host_for(server, status("skillboard"))
            host.observer = observer
            with self.assertRaises(Hold):
                verify(host)

    def test_auth_and_tools_only(self):
        host = host_for(status("codebook"), status("skillboard"))
        verify(host)
        self.assertEqual([m.args[0] for m in host.call.call_args_list], ["mcpServerStatus/list"] * 2)

    def test_missing_or_wrong_argument_refreshes_once_then_rechecks(self):
        for bad in [None, "string"]:
            cb, sb = status("codebook"), status("skillboard")
            prop = cb["tools"]["workflow_skills"]["inputSchema"]["properties"]
            if bad:
                prop["include_folders"]["type"] = bad
            else:
                del prop["include_folders"]
            host = host_for()
            page = {"data": [cb, sb]}
            host.call.side_effect = [page, page, {}, {"data": [status("codebook"), sb]}]
            verify(host)
            self.assertEqual(host.call.call_args_list[2].args, ("config/mcpServer/reload", None))
            self.assertEqual(host.call.call_count, 4)

    def test_missing_nested_measurement_refreshes_each_stale_activity_tool_once(self):
        for name in ("report_native_usage", "complete_work", "report_agent_job"):
            for field in ("first_token_ms", "edit_rejected", "duration_ms"):
                cb = status("codebook")
                props = cb["tools"][name]["inputSchema"]["properties"]["activity"]["properties"]
                if field == "edit_rejected":
                    del props[field]
                else:
                    group = "request_log" if field == "first_token_ms" else "tool_timings"
                    del props[group]["items"]["properties"][field]
                host = host_for(cb, status("skillboard"))
                with self.assertRaisesRegex(Hold, name + r"\.activity\..*" + field):
                    verify(host)
                methods = [m.args[0] for m in host.call.call_args_list]
                self.assertEqual(methods.count("config/mcpServer/reload"), 1)
                self.assertNotIn("mcpServer/tool/call", methods)

    def test_still_missing_is_reported_without_write(self):
        cb, sb = status("codebook"), status("skillboard")
        del sb["tools"]["move_skill_file"]
        del cb["tools"]["connect_workflow_skills"]["inputSchema"]["properties"]["target_factory_id"]
        host = host_for(cb, sb)
        with self.assertRaisesRegex(Hold, "connect_workflow_skills.target_factory_id.*move_skill_file"):
            verify(host)
        methods = [m.args[0] for m in host.call.call_args_list]
        self.assertEqual(methods.count("config/mcpServer/reload"), 1)
        self.assertNotIn("mcpServer/tool/call", methods)

    def test_bad_endpoint_identity_login_or_rate_limit_does_not_refresh_or_leak(self):
        for changes in ({"httpUrl":"https://example.org"}, {"serverInfo":{"name":"codebook"}},
                        {"authStatus":"unsupported"}, {"toolsError":"429 private-data"}):
            host = host_for(status("codebook"), status("skillboard", **changes))
            with self.assertRaises(Hold) as caught:
                verify(host)
            self.assertNotIn("private-data", str(caught.exception))
            self.assertEqual([m.args[0] for m in host.call.call_args_list], ["mcpServerStatus/list"] * 2)

    def test_skillboard_helper_routes_only_explicit_selection(self):
        self.assertEqual(check["cli"]["SERVERS"]["skillboard"], ("Skillboard", "https://app.skillboard.work/mcp"))
        run = check["cli"]["dispatch"]
        host = host_for(status("skillboard"))
        tools, code = run(host, "list", None, None, "skillboard")
        self.assertEqual(code, 0)
        self.assertIn("list_skill_folders", tools)
        with self.assertRaises(Hold):
            run(host, "schema", "move_skills", None)
        with self.assertRaises(Hold):
            check["read"](host, "skillboard", "move_skills", {})
        self.assertFalse(any(c.args[0] == "mcpServer/tool/call" for c in host.call.call_args_list))

    def test_shared_folder_is_checked_even_when_the_default_matches(self):
        tree = [{"id": "a"}, {"id": "b"}]
        workflow = {"folder_id": "a", "connected": True, "folders": tree}
        reads = [{"factories": [{"factory": "abc", "warehouse": {"name": "team"}}]},
                 {"workflows": [workflow], "folders": tree},
                 {"factories": [{"id": "one", "tree": tree[:1]}, {"id": "two", "tree": tree[1:]}]},
                 {"factory": {"tree": tree[:1]}}, {"factory": {"tree": tree[1:]}}]
        with patch.dict(folders.__globals__, read=Mock(side_effect=reads)) as scope:
            folders(None, "abc", "wf")
            self.assertEqual(scope["read"].call_args.args[-1], {"warehouse": "team", "factory": "two"})
        reads[-1] = {"factory": {"tree": []}}
        with patch.dict(folders.__globals__, read=Mock(side_effect=reads)):
            with self.assertRaisesRegex(Hold, "different folder"):
                folders(None, "abc", "wf")

    def test_folder_check_reads_only_in_the_selected_warehouse(self):
        for match in (True, False):
            host = host_for()
            cb = status("codebook")
            cb["tools"]["list_factories"] = {"name":"list_factories"}
            page = {"data": [cb, status("skillboard")]}
            tree = [{"id":"folder1"}]
            reads = [{"factories":[{"factory":"abc","warehouse":{"name":"team"}}]},
                     {"workflows":[{"folder_id":"folder1","connected":True}], "folders":tree},
                     {"factories":[{"id":"local","tree":tree}]},
                     {"factory":{"tree":tree if match else []}}]
            host.call.side_effect = [item for r in reads for item in (page, {"structuredContent":r})]
            if match:
                folders(host, "abc", "wf")
            else:
                with self.assertRaisesRegex(Hold, "different folder"):
                    folders(host, "abc", "wf")
            calls = [c.args[1] for c in host.call.call_args_list if c.args[0] == "mcpServer/tool/call"]
            self.assertEqual([c["tool"] for c in calls],
                             ["list_factories","workflow_skills","list_skill_folders","list_skill_folders"])
            self.assertTrue(calls[1]["arguments"]["include_folders"])
            self.assertEqual(calls[-1]["server"], "skillboard")
            self.assertEqual(calls[-1]["arguments"], {"warehouse":"team","factory":"local"})


class VersionTests(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        context = patch.dict(os.environ, CODEX_HOME=home.name)
        context.start()
        self.addCleanup(context.stop)
        self.current = ("root", "0.68.10")
        self.old = ("root", "0.68.9")

    def check_actions(self, sequence, wanted, ensure=True, failure=False):
        with patch.object(release, "published", return_value=self.current[1]), \
             patch.object(release, "installation", side_effect=sequence), \
             patch.object(release, "plugin") as plugin, contextlib.redirect_stdout(io.StringIO()):
            if failure:
                with self.assertRaises(release.ReleaseError):
                    release.check(ensure)
            else:
                self.assertEqual(release.check(ensure), self.current[1])
            self.assertEqual([c.args for c in plugin.call_args_list], wanted)

    def test_current_offline_check_no_downgrade_or_write_by_default(self):
        self.check_actions([self.current], [])
        self.check_actions([("root","0.69.0")], [], failure=True)
        self.check_actions([self.old], [], ensure=False, failure=True)
        self.check_actions([(None,None)], [], ensure=False, failure=True)

    def test_upgrade_rechecks_before_install_and_never_readds_an_updated_plugin(self):
        update = ("marketplace", "upgrade", "codebook")
        self.check_actions([self.old, self.old, self.current], [update])
        self.check_actions([self.old, self.old, self.old, self.current], [update, ("add",release.PLUGIN)])
        self.check_actions([self.old, self.old, self.old, self.old], [update, ("add",release.PLUGIN)], failure=True)

    def test_another_session_already_updated_while_waiting(self):
        self.check_actions([self.old, self.current], [])

    def test_missing_install_uses_only_official_marketplace(self):
        absent = (None,None)
        self.check_actions([absent, absent, ("root",None), ("root",None), self.current],
                           [("marketplace","add",release.REPO), ("marketplace","upgrade","codebook"),
                            ("add",release.PLUGIN)])

    def test_do_not_replace_pinned_custom_or_disabled(self):
        origin = {"sourceType":"git", "source":release.ORIGIN}
        disabled = {"pluginId":release.PLUGIN,"enabled":False,"version":"0.68.4"}
        for source, branch in [(dict(origin,ref="pinned"),"main"),(dict(origin,source="other"),"main"),
                               (origin,"release"),(origin,"main")]:
            market = dict(name="codebook",root="root",marketplaceSource=source)
            with patch.object(release, "plugin", side_effect=[{"marketplaces":[market]}, {"installed":[disabled]}]), \
                 patch.object(release, "run", return_value=branch), self.assertRaises(release.ReleaseError):
                release.check(True)

    def test_companion_only_updates_if_installed_and_changed(self):
        for version, install, add in [(None, False, False), (None, True, True),
                                      ("1.0.0", False, False), ("0.9.0", False, True)]:
            with self.subTest(version=version, install=install), patch.object(
                    release, "installation", side_effect=[("root", version), ("root", "1.0.0")]), patch.object(
                    release, "run", return_value='{"name":"codebook-hooks","version":"1.0.0"}'), patch.object(
                    release, "plugin") as plugin:
                release.ensure_hooks("root", install)
                self.assertEqual([call.args for call in plugin.call_args_list],
                                 [("add", release.HOOKS)] if add else [])

    def test_independent_discovery_even_when_marketplace_is_offline(self):
        with patch.object(release, "check", side_effect=release.ReleaseError("offline")), \
             patch.dict(check["main"].__globals__, Host=Mock(return_value=host_for(status("codebook"),status("skillboard")))), \
             patch("sys.argv", [str(SCRIPT)]), contextlib.redirect_stderr(io.StringIO()), \
             contextlib.redirect_stdout(io.StringIO()) as result:
            self.assertEqual(check["main"](),1)
            self.assertIn("PASS skillboard",result.getvalue())


if __name__ == "__main__":
    unittest.main()
