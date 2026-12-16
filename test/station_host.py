from pathlib import Path
import runpy

guide = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/station_host.py"))["station_guidance"]
for receipt in (None, {}, {"reporting_version": 2}, {"agent_monitoring": True}):
    assert "Include verification" not in guide(receipt)
legacy = dict(agent_monitoring=True, reporting_version=2)
assert "Include verification" in guide(legacy) and "cases_queued" not in guide(legacy)
assert "cases_queued" in guide(dict(legacy, verification_contract={"cases": True}))
print("PASS Codex connected, legacy and disconnected station claims")
