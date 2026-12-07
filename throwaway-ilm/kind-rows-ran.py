"""kind-rows-ran.py <junit.xml> — fails when a row that exists for the kind ILM did not run.

The timestamping block's report (test-results/dev-timestamping-junit.xml) must hold the kind proof and the rows of
00-environment, 50-time-quality and 55-connector-outage, none of them skipped: on the kind ILM a skip there means the
proof or the executor is broken, not that the row does not apply. Skips in other files are not this check's business.
"""
import sys
import xml.etree.ElementTree as ET

FILES = (
    "dev-blocks/kind-proof.setup.ts",
    "timestamping/00-environment.spec.ts",
    "timestamping/50-time-quality.spec.ts",
    "timestamping/55-connector-outage.spec.ts",
)


def main(path: str) -> int:
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as e:
        print(f"no readable JUnit report at {path}: {e}")
        return 1
    seen = {f: 0 for f in FILES}
    skipped = []
    for case in root.iter("testcase"):
        file = case.get("classname", "")
        if file not in seen:
            continue
        seen[file] += 1
        if case.find("skipped") is not None:
            skipped.append(f"{file}: {case.get('name', '')}")
    bad = 0
    for file, count in seen.items():
        if count == 0:
            print(f"FAIL no row of {file} in the report")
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
