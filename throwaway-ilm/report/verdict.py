"""verdict.py <work dir> — the report execution's result: exit 0 only for a green night, else exit 1 with the reason.

The rule is results.green, the same one the card uses: state ok, the night's JUnit in the pack, no failed test, every
row that must run on the kind ILM ran (kind-rows-ran.py), and the nightly's GitHub run ended in success.
Prints one line.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # run as python3 -I: the script's folder is not on the path
from results import green  # noqa: E402


def main(work: Path) -> int:
    ok, line = green(work)
    print(f"{'green' if ok else 'red'}: {line}")
    return 0 if ok else 1


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: verdict.py <work dir>")
        sys.exit(2)
    sys.exit(main(Path(sys.argv[1])))
