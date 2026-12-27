from pathlib import Path
import runpy

guide = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/station_host.py"))["station_guidance"]
for receipt in (None, {}, {"reporting_version": 2}, {"agent_monitoring": True}):
    assert "Include verification" not in guide(receipt)
legacy = dict(agent_monitoring=True, reporting_version=2)
assert "Include verification" in guide(legacy) and "cases_queued" not in guide(legacy)
with_cases = guide(dict(legacy, verification_contract={"cases": True}))
for required in ("cases_queued", "1 to 64 ASCII", "._/@+-", "passed, failed, skipped or error", "whole milliseconds"):
    assert required in with_cases and required not in guide(legacy), required
capability = {"verification_contract": {"harness": True}}
for receipt in (legacy, capability, dict(legacy, verification_contract={"harness": False}), dict(legacy, **capability, reporting_version=1)):
    assert "verification.harness" not in guide(receipt)
hosted = guide(dict(legacy, **capability))
assert "verification.harness to agentsmith" in hosted and "activity.agent as codex" in hosted
native = dict(legacy, native_usage_version=1)
note = guide(native)
for phrase in ("cumulative", "interruption", "restart", "reconnect", "once", "replacement", "separate", "unknown", "never submit tokens"):
    assert phrase in note, phrase
for receipt in (legacy, dict(native, agent_monitoring=False), dict(native, reporting_version=1), dict(native, native_usage_version=2)):
    assert "cumulative" not in guide(receipt)
print("PASS Codex connected, legacy and disconnected station claims")
