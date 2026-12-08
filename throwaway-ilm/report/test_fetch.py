"""fetch.py against a fake GitHub API (runs, artifacts, the zip endpoint) and a fake blob store, with a real age key.

The age cases need age and age-keygen on PATH; they skip without them, unless REQUIRE_AGE=1 (CI) makes that a failure.
"""
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from fixtures import HERE

REPO = "OmniTrustILM/automated-testing-framework"
WF = ".github/workflows/throwaway-ilm.yml"
TOKEN = "TOKEN-SECRET-123"
NOW = "2026-12-09T06:30:00Z"
HAVE_AGE = bool(shutil.which("age") and shutil.which("age-keygen"))
if os.environ.get("REQUIRE_AGE") == "1" and not HAVE_AGE:
    raise RuntimeError("REQUIRE_AGE=1 but age / age-keygen are not on PATH")


class Fake:
    """Two local HTTP servers: the API (routes: path -> (code, headers, body)) and the blob store."""

    def __init__(self):
        self.routes = {}
        self.blob = b""
        self.blob_headers = []
        fake = self

        class Api(BaseHTTPRequestHandler):
            def do_GET(self):
                code, headers, body = fake.routes.get(self.path.split("?")[0], (404, {}, b"{}"))
                self.send_response(code)
                for k, v in headers.items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):
                pass

        class Blob(BaseHTTPRequestHandler):
            def do_GET(self):
                fake.blob_headers.append({k.lower(): v for k, v in self.headers.items()})
                self.send_response(200)
                self.end_headers()
                self.wfile.write(fake.blob)

            def log_message(self, *a):
                pass

        self.api = ThreadingHTTPServer(("127.0.0.1", 0), Api)
        self.blobsrv = ThreadingHTTPServer(("127.0.0.1", 0), Blob)
        for s in (self.api, self.blobsrv):
            threading.Thread(target=s.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.api.server_address[1]}"
        self.blob_url = f"http://127.0.0.1:{self.blobsrv.server_address[1]}/blob?sig=BLOB-SIG-SECRET"

    def close(self):
        for s in (self.api, self.blobsrv):
            s.shutdown()
            s.server_close()

    def json(self, path, obj, code=200):
        self.routes[path] = (code, {"Content-Type": "application/json"}, json.dumps(obj).encode())


def run(run_id=101, created="2026-12-09T01:17:03Z", status="completed", conclusion="success", **over):
    r = {"id": run_id, "event": "schedule", "head_branch": "main", "path": WF, "status": status,
         "conclusion": conclusion, "created_at": created, "run_attempt": 1, "head_sha": "a" * 40,
         "head_repository": {"full_name": REPO}}
    r.update(over)
    return r


def artifact(aid=7, run_id=101, name="nightly-2026-12-09", size=1000, expired=False):
    return {"id": aid, "name": name, "size_in_bytes": size, "expired": expired, "workflow_run": {"id": run_id}}


class FetchBase(unittest.TestCase):
    def setUp(self):
        self.fake = Fake()
        self.addCleanup(self.fake.close)
        self.tmp = Path(tempfile.mkdtemp(prefix="fetch-test-"))
        self.out = self.tmp / "work"
        self.key = ""

    def runs(self, *runs):
        self.fake.json(f"/repos/{REPO}/actions/workflows/throwaway-ilm.yml/runs", {"total_count": len(runs),
                                                                                    "workflow_runs": list(runs)})

    def artifacts(self, run_id, *arts):
        self.fake.json(f"/repos/{REPO}/actions/runs/{run_id}/artifacts", {"total_count": len(arts), "artifacts": list(arts)})

    def zip_redirect(self, aid=7):
        self.fake.routes[f"/repos/{REPO}/actions/artifacts/{aid}/zip"] = (302, {"Location": self.fake.blob_url}, b"")

    def fetch(self, *extra, token=TOKEN):
        env = {"PATH": os.environ.get("PATH", ""), "GITHUB_TOKEN": token, "AGE_KEY": self.key}
        args = [sys.executable, "-I", str(HERE / "fetch.py"), "--out", str(self.out), "--api-base", self.fake.base,
                "--now", NOW, "--age", shutil.which("age") or "/nonexistent/age", *extra]
        r = subprocess.run(args, capture_output=True, text=True, env=env, timeout=60)
        self.printed = r.stdout + r.stderr
        for secret in (TOKEN, "AGE-SECRET-KEY", "BLOB-SIG-SECRET"):
            self.assertNotIn(secret, self.printed, "a secret was printed")
        self.assertEqual(r.returncode, 0, self.printed)
        return json.loads((self.out / "status.json").read_text())

    def assertState(self, status, state):
        self.assertEqual(status["state"], state, status)
        if state != "ok":
            self.assertFalse((self.out / "pack.tar").exists())


@unittest.skipUnless(HAVE_AGE, "age not installed")
class FetchWithAge(FetchBase):
    def setUp(self):
        super().setUp()
        subprocess.run(["age-keygen", "-o", str(self.tmp / "id")], check=True, capture_output=True)
        self.key = (self.tmp / "id").read_text()
        self.recipient = subprocess.run(["age-keygen", "-y", str(self.tmp / "id")], check=True, capture_output=True,
                                        text=True).stdout.strip()
        tar = io.BytesIO()
        with tarfile.open(fileobj=tar, mode="w") as t:
            data = b"<testsuites/>"
            info = tarfile.TarInfo("./test-results/dev-timestamping-junit.xml")
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
        self.plain = tar.getvalue()

    def pack_zip(self, recipient=None, members=("nightly.tar.age",)):
        enc = subprocess.run(["age", "-r", recipient or self.recipient], input=self.plain, capture_output=True,
                             check=True).stdout
        z = io.BytesIO()
        with zipfile.ZipFile(z, "w") as zf:
            for m in members:
                zf.writestr(m, enc)
        self.fake.blob = z.getvalue()

    def green(self):
        self.runs(run())
        self.artifacts(101, artifact())
        self.zip_redirect()
        self.pack_zip()

    def test_ok_night(self):
        self.green()
        status = self.fetch()
        self.assertState(status, "ok")
        self.assertEqual((self.out / "pack.tar").read_bytes(), self.plain)
        self.assertEqual(status["night"], "2026-12-09")
        self.assertEqual(status["run_id"], 101)
        self.assertEqual(status["run_url"], f"https://github.com/{REPO}/actions/runs/101")
        self.assertFalse((self.out / "tmp" / "key").exists(), "the key file is left behind")

    def test_key_never_written_to_disk(self):
        # A wrapper in place of age: it refuses an identity that is a file on disk, so the key must come through a pipe.
        wrapper = self.tmp / "age-wrapper"
        wrapper.write_text("#!/bin/sh\nprev=\nfor a in \"$@\"; do\n"
                           "  if [ \"$prev\" = -i ] && [ -f \"$a\" ]; then echo 'identity on disk' >&2; exit 3; fi\n"
                           "  prev=$a\ndone\nexec " + shutil.which("age") + " \"$@\"\n")
        wrapper.chmod(0o755)
        self.green()
        self.assertState(self.fetch("--age", str(wrapper)), "ok")

    def test_token_not_sent_to_blob(self):
        self.green()
        self.fetch()
        self.assertEqual(len(self.fake.blob_headers), 1)
        self.assertNotIn("authorization", self.fake.blob_headers[0])

    def test_rerun_takes_the_runs_own_artifact(self):
        self.runs(run(run_attempt=2))
        self.artifacts(101, artifact(name="nightly-2026-12-10"))
        self.zip_redirect()
        self.pack_zip()
        status = self.fetch()
        self.assertState(status, "ok")
        self.assertEqual(status["run_attempt"], 2)

    def test_wrong_key_is_bad_pack(self):
        other = self.tmp / "other"
        subprocess.run(["age-keygen", "-o", str(other)], check=True, capture_output=True)
        rec = subprocess.run(["age-keygen", "-y", str(other)], check=True, capture_output=True, text=True).stdout.strip()
        self.runs(run())
        self.artifacts(101, artifact())
        self.zip_redirect()
        self.pack_zip(recipient=rec)
        self.assertState(self.fetch(), "bad-pack")

    def test_zip_with_other_member_is_bad_pack(self):
        self.runs(run())
        self.artifacts(101, artifact())
        self.zip_redirect()
        self.pack_zip(members=("nightly.tar.age", "extra.txt"))
        self.assertState(self.fetch(), "bad-pack")

    def test_no_key_is_report_error(self):
        self.green()
        self.key = ""
        self.assertState(self.fetch(), "report-error")


class FetchStates(FetchBase):
    def test_401_is_github_auth(self):
        self.fake.json(f"/repos/{REPO}/actions/workflows/throwaway-ilm.yml/runs", {"message": "Bad credentials"}, 401)
        self.assertState(self.fetch(), "github-auth")

    def test_no_token_is_github_auth(self):
        self.runs(run())
        self.assertState(self.fetch(token=""), "github-auth")

    def test_500_is_github_error(self):
        self.fake.json(f"/repos/{REPO}/actions/workflows/throwaway-ilm.yml/runs", {}, 500)
        self.assertState(self.fetch(), "github-error")

    def test_unreachable_is_github_error(self):
        self.fake.close()
        self.assertState(self.fetch(), "github-error")

    def test_no_runs_is_no_run(self):
        self.runs()
        self.assertState(self.fetch(), "no-run")

    def test_only_dispatch_and_pr_runs_is_no_run(self):
        self.runs(run(event="workflow_dispatch"), run(run_id=102, event="pull_request"))
        self.assertState(self.fetch(), "no-run")

    def test_other_branch_or_fork_is_ignored(self):
        self.runs(run(head_branch="feat/x"), run(run_id=102, head_repository={"full_name": "someone/fork"}),
                  run(run_id=103, path=".github/workflows/other.yml"))
        self.assertState(self.fetch(), "no-run")

    def test_in_progress_is_running(self):
        self.runs(run(status="in_progress", conclusion=None))
        self.assertState(self.fetch(), "running")

    def test_yesterday_is_stale(self):
        self.runs(run(created="2026-12-08T01:17:00Z"))
        status = self.fetch()
        self.assertState(status, "stale")
        self.assertIn("2026-12-08", status["reason"])

    def test_older_than_20h_is_stale(self):
        self.runs(run(created="2026-12-09T00:05:00Z"))
        self.assertState(self.fetch("--now", "2026-12-09T20:30:00Z"), "stale")

    def test_completed_without_artifact_is_no_artifact(self):
        self.runs(run(conclusion="failure"))
        self.artifacts(101)
        status = self.fetch()
        self.assertState(status, "no-artifact")
        self.assertIn("failure", status["reason"])

    def test_expired_artifact_is_no_artifact(self):
        self.runs(run())
        self.artifacts(101, artifact(expired=True))
        self.assertState(self.fetch(), "no-artifact")

    def test_artifact_of_another_run_is_ignored(self):
        self.runs(run())
        self.artifacts(101, artifact(run_id=999))
        self.assertState(self.fetch(), "no-artifact")

    def test_two_nightly_artifacts_is_bad_pack(self):
        self.runs(run())
        self.artifacts(101, artifact(), artifact(aid=8, name="nightly-2026-12-10"))
        self.assertState(self.fetch(), "bad-pack")

    def test_oversize_artifact_is_bad_pack(self):
        self.runs(run())
        self.artifacts(101, artifact(size=200 * 1024 * 1024))
        self.assertState(self.fetch(), "bad-pack")

    def test_newest_accepted_run_is_taken(self):
        self.runs(run(run_id=100, created="2026-12-08T01:17:00Z"), run(run_id=101, status="in_progress", conclusion=None))
        status = self.fetch()
        self.assertState(status, "running")
        self.assertEqual(status["run_id"], 101)


class FetchShapes(FetchBase):
    def test_runs_without_workflow_runs(self):
        self.fake.json(f"/repos/{REPO}/actions/workflows/throwaway-ilm.yml/runs", {"total_count": 0})
        self.assertIn(self.fetch()["state"], ("github-error", "no-run"))

    def test_run_without_head_repository(self):
        self.runs(run(head_repository=None))
        self.assertState(self.fetch(), "no-run")

    def test_not_json(self):
        self.fake.routes[f"/repos/{REPO}/actions/workflows/throwaway-ilm.yml/runs"] = (200, {}, b"<html>")
        self.assertState(self.fetch(), "github-error")

    def test_runs_is_a_list(self):
        self.fake.json(f"/repos/{REPO}/actions/workflows/throwaway-ilm.yml/runs", [1, 2])
        self.assertState(self.fetch(), "github-error")


if __name__ == "__main__":
    unittest.main()
