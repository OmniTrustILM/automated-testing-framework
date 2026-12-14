import subprocess
import sys
import unittest

from fixtures import HERE, JUNIT, KIND_ROWS, green_rows, work_dir

STATES = ["no-run", "running", "no-artifact", "bad-pack", "stale", "github-auth", "github-error", "report-error"]


def verdict(work):
    r = subprocess.run([sys.executable, "-I", str(HERE / "verdict.py"), str(work)], capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


class Verdict(unittest.TestCase):
    def test_green_night(self):
        code, out = verdict(work_dir("ok", green_rows()))
        self.assertEqual(code, 0, out)
        self.assertIn("green: 8 passed, 0 failed, 0 skipped (night 2026-12-09)", out)

    def test_failed_github_run_is_red_even_with_green_tests(self):
        code, out = verdict(work_dir("ok", green_rows(), {"run_conclusion": "failure"}))
        self.assertEqual(code, 1)
        self.assertIn("the nightly run ended failure", out)

    def test_failed_test_is_red(self):
        rows = green_rows() + [("timestamping/20-x.spec.ts", "x › breaks", "failed")]
        code, out = verdict(work_dir("ok", rows))
        self.assertEqual(code, 1)
        self.assertIn("red: 1 failed", out)

    def test_each_bad_state_is_red(self):
        for state in STATES:
            with self.subTest(state=state):
                code, out = verdict(work_dir(state, green_rows()))
                self.assertEqual(code, 1)
                self.assertTrue(out.startswith("red:"), out)
                self.assertIn(f"reason for {state}", out)

    def test_no_status_is_red(self):
        code, out = verdict(work_dir(None, green_rows()))
        self.assertEqual(code, 1)
        self.assertIn("the report failed before it could read the night", out)
        code, out = verdict(work_dir(raw_status="[1, 2", rows=green_rows()))
        self.assertEqual(code, 1)

    def test_no_junit_is_red(self):
        code, out = verdict(work_dir("ok", None))
        self.assertEqual(code, 1)
        self.assertIn("no JUnit in the pack", out)

    def test_missing_kind_row_is_red(self):
        code, out = verdict(work_dir("ok", green_rows()[1:]))
        self.assertEqual(code, 1)
        self.assertIn("kind rows", out)

    def test_skipped_kind_row_is_red(self):
        rows = [(f, t, "skipped", "no kind") for f, t in KIND_ROWS[:1]] + green_rows()[1:]
        code, out = verdict(work_dir("ok", rows))
        self.assertEqual(code, 1)

    def test_doctype_junit_is_refused(self):
        work = work_dir("ok", green_rows())
        j = work / "reports" / JUNIT
        j.write_text('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]>' + j.read_text().split("?>", 1)[1])
        code, out = verdict(work)
        self.assertEqual(code, 1)
        self.assertIn("no JUnit in the pack", out)


class Results(unittest.TestCase):
    def test_unknown_or_unsupported_encoding_is_unreadable(self):
        import results
        work = work_dir("ok", green_rows())
        j = work / "reports" / JUNIT
        for enc in ("no-such-encoding", "UTF-32"):
            with self.subTest(encoding=enc):
                j.write_bytes(f'<?xml version="1.0" encoding="{enc}"?><testsuites/>'.encode())
                self.assertIsNone(results.read_junit(j))
        code, out = verdict(work)
        self.assertEqual(code, 1)
        self.assertIn("no JUnit in the pack", out)

    def test_utf16_doctype_is_refused(self):
        import results
        work = work_dir("ok", green_rows())
        j = work / "reports" / JUNIT
        text = '<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE x [<!ENTITY a "b">]><testsuites><testsuite>' \
               '<testcase name="&a;" classname="a.spec.ts"/></testsuite></testsuites>'
        j.write_bytes(text.encode("utf-16"))
        self.assertIsNone(results.read_junit(j))


    def test_skip_reason_from_message_and_property(self):
        import results
        work = work_dir("ok", [("a.spec.ts", "a", "skipped", "tier lacks X")])
        cases = results.read_junit(work / "reports" / JUNIT)
        self.assertEqual(cases[0].skip_reason, "tier lacks X")
        j = work / "reports" / JUNIT
        j.write_text('<testsuites><testsuite><testcase name="b" classname="b.spec.ts"><properties>'
                     '<property name="skip" value="by property"/></properties><skipped/></testcase></testsuite></testsuites>')
        self.assertEqual(results.read_junit(j)[0].skip_reason, "by property")

    def test_counts(self):
        import results
        work = work_dir("ok", [("a", "1", "passed"), ("a", "2", "failed"), ("a", "3", "skipped")])
        c = results.counts(results.read_junit(work / "reports" / JUNIT))
        self.assertEqual(c, {"passed": 1, "failed": 1, "skipped": 1, "total": 3})


if __name__ == "__main__":
    unittest.main()
