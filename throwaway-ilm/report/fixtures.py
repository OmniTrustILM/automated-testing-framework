"""Builders for the report tests: a work dir with status.json and a JUnit report as the nightly's pack holds them."""
import json
import tempfile
from pathlib import Path
from xml.sax.saxutils import quoteattr

HERE = Path(__file__).resolve().parent
JUNIT = "test-results/dev-timestamping-junit.xml"

# The rows kind-rows-ran.py requires, all passed: a green night.
KIND_ROWS = [
    ("dev-blocks/kind-proof.setup.ts", "the throw-away kind cluster is proven for this block run"),
    ("timestamping/00-environment.spec.ts", "environment › every part of the stack is up"),
    ("timestamping/00-environment.spec.ts", "environment › Core is subscribed to the time-quality exchange"),
    ("timestamping/50-time-quality.spec.ts", "time quality › a token is refused while the NTP source is gone"),
    ("timestamping/50-time-quality.spec.ts", "time quality › a token is refused while the time-quality monitor is gone"),
    ("timestamping/55-connector-outage.spec.ts", "outage › a software-cryptography-provider outage stops issuing"),
    ("timestamping/55-connector-outage.spec.ts", "outage › a timestamp-formatting-connector outage stops issuing"),
]


def junit_xml(rows):
    """rows: (file, title, status[, message]) with status passed|failed|skipped."""
    out = ['<?xml version="1.0" encoding="UTF-8"?>', '<testsuites><testsuite name="dev-timestamping">']
    for row in rows:
        file, title, status = row[:3]
        message = row[3] if len(row) > 3 else ""
        body = ""
        if status == "failed":
            body = f"<failure message={quoteattr(message or 'boom')}>trace</failure>"
        elif status == "skipped":
            body = f"<skipped message={quoteattr(message)}/>"
        out.append(f"<testcase name={quoteattr(title)} classname={quoteattr(file)} time=\"1\">{body}</testcase>")
    out.append("</testsuite></testsuites>")
    return "\n".join(out)


def green_rows():
    return [(f, t, "passed") for f, t in KIND_ROWS] + [("timestamping/10-provisioning.spec.ts", "provisioning › ok", "passed")]


def work_dir(state="ok", rows=None, status_extra=None, files=None, raw_status=None):
    """A temporary work dir: status.json (or raw text, or none when state is None) and reports/ with a JUnit and files."""
    work = Path(tempfile.mkdtemp(prefix="report-test-"))
    if raw_status is not None:
        (work / "status.json").write_text(raw_status)
    elif state is not None:
        status = {"state": state, "reason": f"reason for {state}", "night": "2026-12-09", "run_id": 48076502357,
                  "run_url": "", "run_conclusion": "success", "run_attempt": 1, "head_sha": "abc"}
        status.update(status_extra or {})
        (work / "status.json").write_text(json.dumps(status))
    if rows is not None:
        j = work / "reports" / JUNIT
        j.parent.mkdir(parents=True)
        j.write_text(junit_xml(rows))
    for name, text in (files or {}).items():
        p = work / "reports" / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
    return work
