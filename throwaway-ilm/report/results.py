"""Reading what the report's earlier steps left: status.json (fetch.py, unpack.py) and the night's JUnit report.

Shared by card.py, index.py and verdict.py. fetch.py does not import it: fetch.py is pinned by its hash and holds the
secrets, so it stays self-contained.
"""
import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from xml.parsers import expat
from dataclasses import dataclass
from pathlib import Path

JUNIT = "test-results/dev-timestamping-junit.xml"
MAX_JUNIT = 20 * 1024 * 1024
KIND_ROWS_RAN = Path(__file__).resolve().parent.parent / "kind-rows-ran.py"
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


class _Doctype(Exception):
    pass


def _refuse_doctype(*_):
    raise _Doctype()


def read_junit(path: Path) -> list[Case] | None:
    """None when the report is absent, too large, declares a DOCTYPE (entities) or does not parse."""
    try:
        path = Path(path)
        if path.stat().st_size > MAX_JUNIT:
            return None
        data = path.read_bytes()
        scan = expat.ParserCreate()  # a first pass that reads any encoding: no DTD, so no entities
        scan.StartDoctypeDeclHandler = _refuse_doctype
        scan.Parse(data, True)
        root = ET.fromstring(data)
    except (OSError, ET.ParseError, expat.ExpatError, _Doctype, LookupError, ValueError):  # LookupError, ValueError: encodings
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


def green(work: Path) -> tuple[bool, str]:
    """The night's one verdict, shared by the card and the execution's result: (green, one line).

    Green only when fetch and unpack ended in ok, the JUnit is in the pack and reads, no test failed, every row that
    must run on the kind ILM ran (kind-rows-ran.py), and the nightly's GitHub run itself ended in success.
    """
    work = Path(work)
    status = load_status(work)
    night = status.get("night") or "unknown"
    if status["state"] != "ok":
        return False, f"{status['state']}: {status.get('reason', '')}"
    junit = work / "reports" / JUNIT
    cases = read_junit(junit)
    if cases is None:
        return False, f"no JUnit in the pack (night {night})"
    c = counts(cases)
    if c["failed"]:
        return False, f"{c['failed']} failed, {c['passed']} passed, {c['skipped']} skipped (night {night})"
    rows = subprocess.run([sys.executable, "-I", str(KIND_ROWS_RAN), str(junit)], capture_output=True, text=True)
    if rows.returncode != 0:
        return False, f"the kind rows did not all run (night {night})"
    if status.get("run_conclusion") != "success":  # a step outside the tests failed (bring-up, teardown, a check)
        return False, f"the nightly run ended {status.get('run_conclusion') or 'without a conclusion'} (night {night})"
    return True, f"{c['passed']} passed, 0 failed, {c['skipped']} skipped (night {night})"
