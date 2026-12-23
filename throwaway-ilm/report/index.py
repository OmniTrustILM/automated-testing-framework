"""index.py <work dir> — the Report index of the night: work/reports/index.html, stored as a Testkube artifact.

Night, GitHub run, state and reason, the operator commit, the counts, one row per test with its skip reason, and links
to the files of the pack that are there. Everything taken from the pack or the status is HTML-escaped; links point only
to fixed names.
"""
import html
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # run as python3 -I: the script's folder is not on the path
from results import JUNIT, counts, load_status, read_junit  # noqa: E402

RUNS = "https://github.com/OmniTrustILM/automated-testing-framework/actions/runs/"
LINKS = (("playwright-report/dev-timestamping/index.html", "Playwright report"), ("versions.txt", "Versions"),
         ("times.log", "Timings"), ("up.log", "Bring-up log"), ("run.log", "Test run log"))
STYLE = ("body{font-family:sans-serif;margin:2em}table{border-collapse:collapse}td,th{border:1px solid #ccc;"
         "padding:4px 8px;text-align:left}.failed{background:#fdd}.skipped{background:#ffe9c7}.passed{background:#e6f6e6}")


def e(text) -> str:
    return html.escape(str(text), quote=True)


def operator_ref(reports: Path) -> str:
    try:
        for line in (reports / "versions.txt").read_text(errors="replace").splitlines():
            if line.startswith("operator-ref "):
                return line.split(" ", 1)[1].strip()
    except OSError:
        pass
    return ""


def main(work: Path) -> int:
    reports = work / "reports"
    reports.mkdir(parents=True, exist_ok=True)
    status = load_status(work)
    run_id = status.get("run_id") if isinstance(status.get("run_id"), int) else None
    cases = read_junit(reports / JUNIT) if status["state"] == "ok" else None
    out = ["<!DOCTYPE html>", '<html><head><meta charset="utf-8"><title>Throw-away ILM nightly</title>',
           f"<style>{STYLE}</style></head><body>",
           f"<h1>Throw-away ILM nightly {e(status.get('night') or '')}</h1><ul>",
           f"<li>State: <b>{e(status['state'])}</b> — {e(status.get('reason', ''))}</li>"]
    if run_id:
        out.append(f'<li>GitHub run: <a href="{RUNS}{run_id}">{run_id}</a> (attempt {e(status.get("run_attempt"))})</li>')
    if ref := operator_ref(reports):
        out.append(f"<li>Operator commit: {e(ref)}</li>")
    if cases is not None:
        c = counts(cases)
        out.append(f"<li>{c['passed']} passed, {c['failed']} failed, {c['skipped']} skipped</li>")
    elif status["state"] == "ok":
        out.append("<li>No JUnit in the pack</li>")
    out.append("</ul>")
    present = [(name, label) for name, label in LINKS if (reports / name).is_file()]
    if present:
        out.append("<p>" + " · ".join(f'<a href="{name}">{label}</a>' for name, label in present) + "</p>")
    if cases:
        out.append("<table><tr><th>File</th><th>Test</th><th>Status</th><th>Why skipped</th></tr>")
        for x in cases:
            out.append(f'<tr class="{x.status}"><td>{e(x.file)}</td><td>{e(x.title)}</td><td>{x.status}</td>'
                       f"<td>{e(x.skip_reason)}</td></tr>")
        out.append("</table>")
    out.append("</body></html>")
    (reports / "index.html").write_text("\n".join(out))
    print(f"index: {reports / 'index.html'}")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: index.py <work dir>")
        sys.exit(2)
    sys.exit(main(Path(sys.argv[1])))
