"""junit-summary.py <junit.xml> — the nightly's public result: each test with its status, then the counts.

The nightly's log is public, and failure messages and captured output can hold replies of private components, so this
prints only the file, the title and passed / failed / skipped. Messages and output stay in the encrypted pack. Exits 0
when the report parses (the test step already makes the job red), 1 when there is no readable report.
"""
import sys
import xml.etree.ElementTree as ET


def main(path: str) -> int:
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as e:
        print(f"no readable JUnit report at {path}: {e.__class__.__name__}")
        return 1
    counts = {"passed": 0, "failed": 0, "skipped": 0}
    for case in root.iter("testcase"):
        if case.find("failure") is not None or case.find("error") is not None:
            status = "failed"
        elif case.find("skipped") is not None:
            status = "skipped"
        else:
            status = "passed"
        counts[status] += 1
        print(f"{status}  {case.get('classname', '')} › {case.get('name', '')}")
    print(f"{counts['passed']} passed, {counts['failed']} failed, {counts['skipped']} skipped")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
