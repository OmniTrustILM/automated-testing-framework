"""verdict.py <work dir> — the report execution's result: exit 0 only for a green night, else exit 1 with the reason.

Green: fetch and unpack ended in state ok, the night's JUnit report is in the pack and reads, no test failed, and every
row that must run on the kind ILM ran (kind-rows-ran.py). Prints one line.
"""
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # run as python3 -I: the script's folder is not on the path
from results import JUNIT, counts, load_status, read_junit  # noqa: E402

KIND_ROWS_RAN = Path(__file__).resolve().parent.parent / "kind-rows-ran.py"


def main(work: Path) -> int:
    status = load_status(work)
    night = status.get("night") or "unknown"
    if status["state"] != "ok":
        print(f"red: {status['state']}: {status.get('reason', '')}")
        return 1
    junit = work / "reports" / JUNIT
    cases = read_junit(junit)
    if cases is None:
        print(f"red: no JUnit in the pack (night {night})")
        return 1
    c = counts(cases)
    if c["failed"]:
        print(f"red: {c['failed']} failed, {c['passed']} passed, {c['skipped']} skipped (night {night})")
        return 1
    rows = subprocess.run([sys.executable, "-I", str(KIND_ROWS_RAN), str(junit)], capture_output=True, text=True)
    if rows.returncode != 0:
        print(f"red: the kind rows did not all run (night {night})")
        print(rows.stdout.strip())
        return 1
    print(f"green: {c['passed']} passed, 0 failed, {c['skipped']} skipped (night {night})")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: verdict.py <work dir>")
        sys.exit(2)
    sys.exit(main(Path(sys.argv[1])))
