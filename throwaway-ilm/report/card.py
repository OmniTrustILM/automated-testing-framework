"""card.py <work dir> --testkube-url URL --report-url URL — the night as a Teams card (work/card.json); it does not post.

The look follows the evening regression's card: a coloured title, Total / Passed / Failed / Skipped, the failed tests'
titles, and buttons. A night that could not be read gets a red card with a plain sentence and the reason. Text from the
pack is shown as plain text: Markdown links, mentions and tags are taken out, because Teams renders Markdown in a
TextBlock. Button links come only from the arguments (Testkube's own expressions) and from the run id, never from GitHub's
reply or the pack. The workflow's post step sends card.json; this script never sees the webhook.
"""
import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # run as python3 -I: the script's folder is not on the path
from results import JUNIT, counts, green, load_status, read_junit  # noqa: E402

MAX_BYTES = 25_000  # as Power Automate passes the card on: a JSON string, as the regression card measures it
MAX_FAILED_SHOWN = 25
RUNS = "https://github.com/OmniTrustILM/automated-testing-framework/actions/runs/"
SENTENCE = {
    "no-run": "No nightly run on {today}.",
    "running": "The nightly is still running.",
    "no-artifact": "The night failed without reports.",
    "bad-pack": "The pack could not be read.",
    "stale": "The newest nightly is from {night}.",
    "github-auth": "GitHub refused the report's token.",
    "github-error": "GitHub could not be asked.",
    "report-error": "The report failed before it could read the night.",
}


def plain(text: str, limit: int = 300) -> str:
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", str(text))  # [label](link) -> label
    text = re.sub(r"<[^>]*>", "", text)  # <at>…</at> and any other tag
    text = re.sub(r"https?://\S+", "(link)", text)
    text = text.replace("@", "(at)")
    text = re.sub(r"[*_`~#|\\]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:limit]


def block(text, **extra):
    return {"type": "TextBlock", "text": text, "wrap": True, **extra}


def stat(label, value, color="Default"):
    return {"type": "Column", "width": "auto", "items": [
        block(label, isSubtle=True, size="Small", spacing="None"),
        block(str(value), weight="Bolder", size="Large", color=color, spacing="None")]}


def adaptive(body):
    return {"type": "AdaptiveCard", "$schema": "https://adaptivecards.io/schemas/adaptive-card.json", "version": "1.5",
            "msteams": {"width": "Full"}, "body": body}


def build(work: Path, testkube_url: str, report_url: str):
    status = load_status(work)
    night = status.get("night") if isinstance(status.get("night"), str) else ""
    run_id = status.get("run_id") if isinstance(status.get("run_id"), int) else None
    cases, c = None, None
    if status["state"] == "ok":
        cases = read_junit(work / "reports" / JUNIT)
        c = counts(cases) if cases is not None else None
    is_green, verdict_line = green(work)
    color = "Good" if is_green else "Attention"
    if status["state"] != "ok":
        title = "Throw-away ILM nightly: NOT READ"
        today = datetime.now(timezone.utc).date().isoformat()
        lines = [SENTENCE.get(status["state"], "The report broke.").format(today=today, night=plain(night)),
                 plain(status.get("reason", ""))]
    elif c is None:
        title = f"Throw-away ILM nightly {plain(night)}: FAILED"
        lines = ["The pack was read, but there is no JUnit in the pack."]
    else:
        title = f"Throw-away ILM nightly {plain(night)}: {'passed' if is_green else 'FAILED'}"
        lines = [] if is_green or c["failed"] else [plain(verdict_line)]
    header = [block(title, weight="Bolder", size="Large", color=color)]
    sub = f"run {run_id}" if run_id else ""
    if sub:
        header.append(block(sub, isSubtle=True, spacing="None"))
    stats = []
    if c is not None:
        stats = [{"type": "ColumnSet", "spacing": "Small", "columns": [
            stat("Total", c["total"]), stat("Passed", c["passed"], "Good"),
            stat("Failed", c["failed"], "Attention" if c["failed"] else "Default"), stat("Skipped", c["skipped"])]}]
    notes = [block(line) for line in lines if line]
    failed = []
    if cases:
        bad = [x for x in cases if x.status == "failed"]
        if bad:
            failed.append(block("Failed", weight="Bolder", spacing="Medium"))
            failed += [block(f"✗ {plain(x.title)} ({plain(x.file, 80)})", spacing="None") for x in bad[:MAX_FAILED_SHOWN]]
            if len(bad) > MAX_FAILED_SHOWN:
                failed.append(block(f"… and {len(bad) - MAX_FAILED_SHOWN} more in the report", spacing="None"))
    actions = []
    if report_url:
        actions.append({"type": "Action.OpenUrl", "title": "Show HTML report", "url": report_url})
    if testkube_url:
        actions.append({"type": "Action.OpenUrl", "title": "Open in Testkube", "url": testkube_url})
    if run_id:
        actions.append({"type": "Action.OpenUrl", "title": "GitHub run", "url": f"{RUNS}{run_id}"})
    buttons = [{"type": "ActionSet", "actions": actions}] if actions else []
    full = adaptive(header + stats + notes + failed + buttons)
    small = adaptive(header + stats + notes[:1] + [block("The full card does not fit into a Teams message: the results "
                                                         "are in Testkube.")] + buttons)
    return full, small, color


def render(full: dict, small: dict, max_bytes: int) -> str:
    """The full card if it fits the budget as Power Automate passes it on (a JSON string), else the small one."""
    out = json.dumps(full)
    return out if len(json.dumps(out).encode()) <= max_bytes else json.dumps(small)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("work", type=Path)
    p.add_argument("--testkube-url", default="")
    p.add_argument("--report-url", default="")
    args = p.parse_args()
    full, small, color = build(args.work, args.testkube_url, args.report_url)
    out = render(full, small, MAX_BYTES)
    (args.work / "card.json").write_text(out)
    print(f"card: {len(out.encode())} bytes, {'green' if color == 'Good' else 'red'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
