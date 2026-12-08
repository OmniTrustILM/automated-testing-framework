"""Reading what the report's earlier steps left: status.json (fetch.py, unpack.py) and the night's JUnit report.

Shared by card.py, index.py and verdict.py. fetch.py does not import it: fetch.py is pinned by its hash and holds the
secrets, so it stays self-contained.
"""
import json
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

JUNIT = "test-results/dev-timestamping-junit.xml"
MAX_JUNIT = 20 * 1024 * 1024
NO_STATUS = {"state": "report-error", "reason": "the report failed before it could read the night"}


@dataclass
class Case:
    file: str
    title: str
    status: str  # passed | failed | skipped
    skip_reason: str


def load_status(work: Path) -> dict:
    try:
        status = json.loads((Path(work) / "status.json").read_text())
    except (OSError, ValueError):
        return dict(NO_STATUS)
    if not isinstance(status, dict) or not isinstance(status.get("state"), str):
        return dict(NO_STATUS)
    return status


def read_junit(path: Path) -> list[Case] | None:
    """None when the report is absent, too large, declares a DOCTYPE (entities) or does not parse."""
    try:
        path = Path(path)
        if path.stat().st_size > MAX_JUNIT:
            return None
        data = path.read_bytes()
        if b"<!DOCTYPE" in data or b"<!ENTITY" in data:
            return None
        root = ET.fromstring(data)
    except (OSError, ET.ParseError):
        return None
    cases = []
    for case in root.iter("testcase"):
        reason = ""
        if case.find("failure") is not None or case.find("error") is not None:
            status = "failed"
        elif (skipped := case.find("skipped")) is not None:
            status = "skipped"
            reason = skipped.get("message", "")
            for prop in case.iter("property"):
                if prop.get("name") == "skip" and not reason:
                    reason = prop.get("value", "")
        else:
            status = "passed"
        cases.append(Case(case.get("classname", ""), case.get("name", ""), status, reason))
    return cases


def counts(cases: list[Case]) -> dict:
    c = {"passed": 0, "failed": 0, "skipped": 0}
    for case in cases:
        c[case.status] += 1
    c["total"] = len(cases)
    return c
