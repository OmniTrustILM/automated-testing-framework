import subprocess
import sys
import unittest

from fixtures import HERE, green_rows, work_dir


def index(work):
    r = subprocess.run([sys.executable, "-I", str(HERE / "index.py"), str(work)], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    return (work / "reports" / "index.html").read_text()


class Index(unittest.TestCase):
    def test_green_index(self):
        work = work_dir("ok", green_rows(), files={"versions.txt": "operator-ref abc123\nkind v0.33.0\n",
                                                  "playwright-report/dev-timestamping/index.html": "<html/>", "up.log": "x"})
        html = index(work)
        self.assertIn("2026-12-09", html)
        self.assertIn("https://github.com/OmniTrustILM/automated-testing-framework/actions/runs/48076502357", html)
        self.assertIn("abc123", html)
        self.assertIn("8 passed, 0 failed, 0 skipped", html)
        self.assertIn("every part of the stack is up", html)
        self.assertIn('href="playwright-report/dev-timestamping/index.html"', html)

    def test_state_without_pack_still_writes_index(self):
        html = index(work_dir("stale"))
        self.assertIn("stale", html)
        self.assertIn("reason for stale", html)

    def test_no_status_still_writes_index(self):
        html = index(work_dir(None))
        self.assertIn("report-error", html)

    def test_everything_from_the_pack_is_escaped(self):
        rows = [("a.spec.ts", "<script>alert(1)</script>", "skipped", "he said \"x\" & 'y'")]
        work = work_dir("ok", rows, files={"versions.txt": "operator-ref <b>bold</b>\n"},
                        status_extra={"reason": "<img src=x>"})
        html = index(work)
        self.assertNotIn("<script>alert", html)
        self.assertIn("&lt;script&gt;", html)
        self.assertNotIn("<b>bold", html)
        self.assertIn("&quot;x&quot; &amp; &#x27;y&#x27;", html)
        self.assertNotIn("<img", html)

    def test_links_only_to_present_fixed_files(self):
        work = work_dir("ok", green_rows(), files={"run.log": "r", "other.html": "o"})
        html = index(work)
        self.assertIn('href="run.log"', html)
        self.assertNotIn('href="up.log"', html)
        self.assertNotIn("other.html", html)
        self.assertNotIn('href="playwright-report/dev-timestamping/index.html"', html)


if __name__ == "__main__":
    unittest.main()
