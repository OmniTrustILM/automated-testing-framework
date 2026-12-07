"""kind-rows-ran.py <junit.xml> — fails when a row that exists for the kind ILM did not run.

The timestamping block's report (test-results/dev-timestamping-junit.xml) must hold the kind proof and the six component
rows of 00-environment, 50-time-quality and 55-connector-outage by name, and no row of those files skipped: on the kind
ILM a skip there means the proof or the executor is broken, not that the row does not apply. Skips in other files are not
this check's business. A renamed row must be renamed here too.
"""
import sys
import xml.etree.ElementTree as ET

FILES = (
    "dev-blocks/kind-proof.setup.ts",
    "timestamping/00-environment.spec.ts",
    "timestamping/50-time-quality.spec.ts",
    "timestamping/55-connector-outage.spec.ts",
)

# (file, a part of the row's title); Playwright's JUnit has no tags, so the rows are named.
REQUIRED = (
    ("dev-blocks/kind-proof.setup.ts", "the throw-away kind cluster is proven"),
    ("timestamping/00-environment.spec.ts", "every part of the stack is up"),
    ("timestamping/00-environment.spec.ts", "Core is subscribed to the time-quality exchange"),
    ("timestamping/50-time-quality.spec.ts", "while the NTP source is gone"),
    ("timestamping/50-time-quality.spec.ts", "while the time-quality monitor is gone"),
    ("timestamping/55-connector-outage.spec.ts", "a software-cryptography-provider outage"),
    ("timestamping/55-connector-outage.spec.ts", "a timestamp-formatting-connector outage"),
)


def main(path: str) -> int:
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as e:
        print(f"no readable JUnit report at {path}: {e}")
        return 1
    seen = {f: 0 for f in FILES}
    skipped = []
    names = []
    for case in root.iter("testcase"):
        file = case.get("classname", "")
        if file not in seen:
            continue
        seen[file] += 1
        names.append((file, case.get("name", "")))
        if case.find("skipped") is not None:
            skipped.append(f"{file}: {case.get('name', '')}")
    bad = 0
    for file, count in seen.items():
        if count == 0:
            print(f"FAIL no row of {file} in the report")
            bad = 1
    for file, part in REQUIRED:
        if not any(f == file and part in n for f, n in names):
            print(f"FAIL no row '{part}' of {file} in the report")
            bad = 1
    for row in skipped:
        print(f"FAIL skipped on the kind ILM: {row}")
        bad = 1
    if not bad:
        print("ok   " + ", ".join(f"{f} ({n})" for f, n in seen.items()) + ": none skipped")
    return bad


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: kind-rows-ran.py <junit.xml>")
        sys.exit(2)
    sys.exit(main(sys.argv[1]))
