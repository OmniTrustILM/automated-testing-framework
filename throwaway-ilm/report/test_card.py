import json
import subprocess
import sys
import unittest

from fixtures import HERE, green_rows, work_dir

TK = "https://app.testkube.io/organization/o/environment/e/dashboard/test-workflows/nightly-throwaway-report/execution/x"
REPORT = TK + "/report"
SENTENCES = {
    "no-run": "No nightly run on",
    "running": "The nightly is still running",
    "no-artifact": "The night failed without reports",
    "bad-pack": "The pack could not be read",
    "stale": "The newest nightly is from",
    "github-auth": "GitHub refused the report's token",
    "github-error": "GitHub could not be asked",
    "report-error": "The report failed before it could read the night",
}


def card(work):
    r = subprocess.run([sys.executable, "-I", str(HERE / "card.py"), str(work), "--testkube-url", TK, "--report-url",
                        REPORT], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr
    raw = (work / "card.json").read_text()
    return json.loads(raw), raw


def texts(c):
    out = []

    def walk(x):
        if isinstance(x, dict):
            if x.get("type") == "TextBlock":
                out.append(x["text"])
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(c)
    return "\n".join(out)


def buttons(c):
    return {a["title"]: a["url"] for b in c["body"] if b.get("type") == "ActionSet" for a in b["actions"]}


class Card(unittest.TestCase):
    def test_green_card(self):
        c, _ = card(work_dir("ok", green_rows()))
        self.assertEqual(c["type"], "AdaptiveCard")
        self.assertIn("Throw-away ILM nightly 2026-12-09: passed", texts(c))
        self.assertEqual(c["body"][0]["color"], "Good")
        b = buttons(c)
        self.assertEqual(b["Show HTML report"], REPORT)
        self.assertEqual(b["Open in Testkube"], TK)
        self.assertEqual(b["GitHub run"], "https://github.com/OmniTrustILM/automated-testing-framework/actions/runs/48076502357")

    def test_red_card_lists_failed_titles(self):
        rows = green_rows() + [("timestamping/20-x.spec.ts", "x › breaks badly", "failed")]
        c, _ = card(work_dir("ok", rows))
        t = texts(c)
        self.assertIn("Throw-away ILM nightly 2026-12-09: FAILED", t)
        self.assertIn("x › breaks badly", t)
        self.assertEqual(c["body"][0]["color"], "Attention")

    def test_each_state_has_its_sentence(self):
        for state, sentence in SENTENCES.items():
            with self.subTest(state=state):
                c, _ = card(work_dir(state))
                t = texts(c)
                self.assertIn("Throw-away ILM nightly: NOT READ", t)
                self.assertIn(sentence, t)
                self.assertIn(f"reason for {state}", t)

    def test_no_status_is_a_red_card(self):
        c, _ = card(work_dir(None))
        self.assertIn("The report failed before it could read the night", texts(c))
        self.assertEqual(c["body"][0]["color"], "Attention")

    def test_ok_without_junit_is_red(self):
        c, _ = card(work_dir("ok", None))
        self.assertIn("no JUnit in the pack", texts(c))
        self.assertEqual(c["body"][0]["color"], "Attention")

    def test_card_and_verdict_agree_on_skipped_kind_rows(self):
        from fixtures import KIND_ROWS
        rows = [(f, t, "skipped", "no kind") for f, t in KIND_ROWS]
        c, _ = card(work_dir("ok", rows))
        self.assertEqual(c["body"][0]["color"], "Attention")
        self.assertIn("FAILED", texts(c))
        self.assertIn("kind rows", texts(c))
        c, _ = card(work_dir("ok", [("a.spec.ts", "nothing", "passed")]))
        self.assertEqual(c["body"][0]["color"], "Attention")

    def test_failed_github_run_is_a_red_card(self):
        c, _ = card(work_dir("ok", green_rows(), {"run_conclusion": "failure"}))
        self.assertEqual(c["body"][0]["color"], "Attention")
        self.assertIn("the nightly run ended failure", texts(c))

    def test_titles_are_plain_text(self):
        rows = [("a.spec.ts", "see [here](https://evil.example) <at>bob</at> @channel now", "failed")]
        c, raw = card(work_dir("ok", rows))
        self.assertNotIn("evil.example", raw)
        self.assertNotIn("<at>", raw)
        self.assertNotIn("@channel", raw)
        self.assertIn("see here", texts(c))

    def test_buttons_only_from_fixed_sources(self):
        c, raw = card(work_dir("ok", green_rows(), {"run_url": "https://evil.example/x", "run_id": 5}))
        self.assertNotIn("evil.example", raw)
        self.assertEqual(buttons(c)["GitHub run"],
                         "https://github.com/OmniTrustILM/automated-testing-framework/actions/runs/5")
        c, _ = card(work_dir("ok", green_rows(), {"run_id": "5; rm"}))
        self.assertNotIn("GitHub run", buttons(c))

    def test_card_over_the_budget_becomes_the_small_card(self):
        import card as card_module
        full, small, _ = card_module.build(work_dir("ok", green_rows()), TK, REPORT)
        self.assertEqual(json.loads(card_module.render(full, small, 10**6)), full)
        out = json.loads(card_module.render(full, small, 100))
        self.assertEqual(out, small)
        self.assertIn("does not fit into a Teams message", texts(out))

    def test_huge_card_shrinks(self):
        rows = [("timestamping/x.spec.ts", f"row {i} " + "y" * 200, "failed") for i in range(3000)]
        c, raw = card(work_dir("ok", rows))
        self.assertLessEqual(len(json.dumps(raw).encode()), 25_000)
        self.assertEqual(c["body"][0]["color"], "Attention")


if __name__ == "__main__":
    unittest.main()
