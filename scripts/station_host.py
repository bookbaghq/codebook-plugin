"""Codex host adapter. The claim is the only source of station authority."""
def station_guidance(receipt):
    receipt = receipt or {}
    guidance = ("Use brief.run_here.execution and the frozen CodeBook skill. Use the authorized host sandbox and clean "
                "up even on failure. Report missing capabilities to the manager for a distinct retest. "
                "Never submit a test report directly to TokenFox. ")
    if receipt.get("agent_monitoring") is not True:
        return guidance + "Leave monitoring fields out. "
    guidance += 'Include activity {"agent":"codex"} and the model ID if known. The supervisor supplies measured counters. '
    if receipt.get("reporting_version") == 2:
        if receipt.get("native_usage_version") == 1:
            guidance += ("The supervisor automatically reports cumulative usage for confirmed requests, even after "
                         "interruption. It retries after restart or reconnect. CodeBook counts each request once across resume and "
                         "completion. A replacement claim counts separately. Leave missing readings unknown and never "
                         "submit tokens manually. Start authorized local helpers from this worker and wait for them "
                         "before completing. The meter includes helpers and estimates supported subscription costs. "
                         "Record the exact PR URL as a pull_request artifact on its publishing run. ")
        guidance += ("Include verification on complete_work only for checks measured on a clean commit. "
                     "Use the full commit_sha and numeric checks with type, status and metrics. Omit logs and source. ")
        contract = receipt.get("verification_contract") or {}
        if contract.get("harness") is True:
            guidance += ("Set verification.harness to agentsmith for returned AgentSmith checks or codex for your own. "
                         "Keep activity.agent as codex for the station session. ")
        if contract.get("cases") is True:
            guidance += ("Include sanitized cases, tester, plan and where_ran. Check verification_queued, cases_queued "
                         "and story_status reports separately from the test outcome. "
                         "For case names, suites, plan and tester use stable labels of 1 to 64 ASCII characters. Start with a letter or digit. The remaining characters can also include spaces and ._/@+-. Use distinct short IDs for long test titles and keep the mapping in the report. Never include private data. Case status must be passed, failed, skipped or error. Use whole milliseconds for duration_ms. ")
    return guidance
