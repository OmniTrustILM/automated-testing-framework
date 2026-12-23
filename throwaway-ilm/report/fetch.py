"""fetch.py --out DIR [--api-base URL] [--now ISO8601] [--age PATH] — the night's encrypted pack, from the real nightly only.

The report workflow in Testkube runs this first and only this step gets the secrets: GITHUB_TOKEN (read-only) and
AGE_KEY (the content of the report's age identity). It is pinned by its sha256 in the workflow, so it imports nothing
from the repository.

It takes the newest run of throwaway-ilm.yml that is a scheduled run of main in this repository, never a dispatch, a
pull request, a branch or a fork: anyone who can push can upload an artifact, but only main's schedule makes such a run.
That run must have started on the current UTC day and less than 20 h ago, be completed, and hold exactly one artifact
nightly-*. The zip is downloaded with the token on GitHub's API only (not on the redirect to the blob store), unzipped
(one member, nightly.tar.age), decrypted with age into DIR/pack.tar.

Always writes DIR/status.json: state (ok, no-run, running, no-artifact, bad-pack, stale, github-auth, github-error,
report-error), a one-line reason, night, run_id, run_url, run_conclusion, run_attempt, head_sha. Exits 0 when it
wrote it; the last step of the workflow turns the state into the execution's result. Prints one line, never a secret
or the signed download link.
"""
import argparse
import hashlib
import io
import json
import os
import platform
import subprocess
import sys
import tarfile
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO = "OmniTrustILM/automated-testing-framework"
WORKFLOW_PATH = ".github/workflows/throwaway-ilm.yml"
MAX_AGE = timedelta(hours=20)
MAX_ZIP = 110 * 1024 * 1024
MAX_TAR = 200 * 1024 * 1024
MAX_JSON = 5 * 1024 * 1024
AGE_VERSION = "v1.4.0"
AGE_SHA256 = {  # from the release's asset digests
    "arm64": "2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436",
    "amd64": "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd",
}
UA = "ilm-nightly-throwaway-report"


class Stop(Exception):
    def __init__(self, state: str, reason: str):
        super().__init__(state)
        self.state, self.reason = state, reason


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # a 3xx comes back as HTTPError; the caller decides where to go, and without the token


_opener = urllib.request.build_opener(_NoRedirect)


def _read(resp, cap: int, dest=None) -> bytes:
    got, chunks = 0, []
    while chunk := resp.read(1 << 16):
        got += len(chunk)
        if got > cap:
            raise Stop("bad-pack", "a download is larger than its cap")
        if dest is None:
            chunks.append(chunk)
        else:
            dest.write(chunk)
    return b"".join(chunks)


def _get(url: str, token: str | None, cap: int, dest=None):
    """(code, body, headers). Network failures are github-error; the URL is never put into a message."""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/vnd.github+json",
                                               "X-GitHub-Api-Version": "2022-11-28"})
    if token:
        req.add_unredirected_header("Authorization", f"Bearer {token}")
    try:
        with _opener.open(req, timeout=60) as resp:
            return resp.status, _read(resp, cap, dest), resp.headers
    except urllib.error.HTTPError as e:
        return e.code, b"", e.headers
    except (urllib.error.URLError, OSError) as e:
        raise Stop("github-error", f"GitHub could not be reached ({e.__class__.__name__})") from None


class GitHub:
    def __init__(self, base: str, token: str):
        self.base, self.token = base.rstrip("/"), token

    def json(self, path: str):
        code, body, _ = _get(self.base + path, self.token, MAX_JSON)
        if code == 401:
            raise Stop("github-auth", "GitHub refused the token (401)")
        if code != 200:
            raise Stop("github-error", f"GitHub answered {code}")
        try:
            return json.loads(body)
        except ValueError:
            raise Stop("github-error", "GitHub's answer was not JSON") from None

    def download(self, path: str, dest: Path):
        with open(dest, "wb") as f:
            code, _, headers = _get(self.base + path, self.token, MAX_ZIP, f)
            if code == 401:
                raise Stop("github-auth", "GitHub refused the token (401)")
            if code in (301, 302, 303, 307, 308):
                location = headers.get("Location", "")
                if not (location.startswith("https://") or (self.base.startswith("http://127.0.0.1") and
                                                           location.startswith("http://127.0.0.1"))):
                    raise Stop("github-error", "the artifact download was redirected to a non-https place")
                f.seek(0)
                f.truncate()
                code, _, _ = _get(location, None, MAX_ZIP, f)
            if code != 200:
                raise Stop("github-error", f"the artifact download answered {code}")


def _created(run: dict) -> datetime:
    return datetime.strptime(run["created_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def _accepted(run) -> bool:
    return (isinstance(run, dict) and run.get("event") == "schedule" and run.get("head_branch") == "main"
            and run.get("path") == WORKFLOW_PATH and isinstance(run.get("id"), int)
            and isinstance(run.get("created_at"), str)
            and isinstance(run.get("head_repository"), dict) and run["head_repository"].get("full_name") == REPO)


def find_run(gh: GitHub, now: datetime, status: dict) -> dict:
    listing = gh.json(f"/repos/{REPO}/actions/workflows/throwaway-ilm.yml/runs?event=schedule&branch=main&per_page=20")
    runs = listing.get("workflow_runs") if isinstance(listing, dict) else None
    if not isinstance(runs, list):
        raise Stop("github-error", "GitHub's list of runs has an unexpected shape")
    runs = [r for r in runs if _accepted(r)]
    try:
        runs.sort(key=_created, reverse=True)
    except ValueError:
        raise Stop("github-error", "a run has an unreadable start time") from None
    if not runs:
        raise Stop("no-run", "No scheduled nightly run on main was found")
    run, created = runs[0], _created(runs[0])
    status.update(night=created.date().isoformat(), run_id=run["id"],
                  run_url=f"https://github.com/{REPO}/actions/runs/{run['id']}",
                  run_conclusion=str(run.get("conclusion") or ""), run_attempt=run.get("run_attempt"),
                  head_sha=str(run.get("head_sha") or ""))
    if created.date() != now.date() or now - created > MAX_AGE:
        raise Stop("stale", f"The newest nightly is from {status['night']}")
    if run.get("status") != "completed":
        raise Stop("running", "The nightly is still running")
    return run


def find_artifact(gh: GitHub, run: dict) -> dict:
    listing = gh.json(f"/repos/{REPO}/actions/runs/{run['id']}/artifacts?per_page=100")
    arts = listing.get("artifacts") if isinstance(listing, dict) else None
    if not isinstance(arts, list):
        raise Stop("github-error", "GitHub's list of artifacts has an unexpected shape")
    arts = [a for a in arts if isinstance(a, dict) and str(a.get("name", "")).startswith("nightly-")
            and isinstance(a.get("workflow_run"), dict) and a["workflow_run"].get("id") == run["id"]
            and a.get("expired") is False and isinstance(a.get("id"), int)]
    if not arts:
        raise Stop("no-artifact", f"The night failed without reports: {run.get('conclusion') or 'no conclusion'}")
    if len(arts) > 1:
        raise Stop("bad-pack", "The run holds more than one nightly-* artifact")
    if not isinstance(arts[0].get("size_in_bytes"), int) or arts[0]["size_in_bytes"] > MAX_ZIP:
        raise Stop("bad-pack", "The artifact is larger than its cap")
    return arts[0]


def unzip(zip_path: Path, dest: Path):
    try:
        with zipfile.ZipFile(zip_path) as z:
            infos = z.infolist()
            if len(infos) != 1 or infos[0].filename != "nightly.tar.age" or infos[0].file_size > MAX_ZIP:
                raise Stop("bad-pack", "The artifact is not one nightly.tar.age")
            with z.open(infos[0]) as src, open(dest, "wb") as out:
                _read(src, MAX_ZIP, out)
    except (zipfile.BadZipFile, EOFError):
        raise Stop("bad-pack", "The artifact is not a readable zip") from None


def install_age(bindir: Path) -> Path:
    machine = platform.machine().lower()
    arch = {"aarch64": "arm64", "arm64": "arm64", "x86_64": "amd64", "amd64": "amd64"}.get(machine)
    if arch is None:
        raise Stop("report-error", f"no age build for {machine}")
    url = f"https://github.com/FiloSottile/age/releases/download/{AGE_VERSION}/age-{AGE_VERSION}-linux-{arch}.tar.gz"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = _read(resp, 20 * 1024 * 1024)
    except (urllib.error.URLError, OSError, Stop):
        raise Stop("report-error", "age could not be downloaded") from None
    if hashlib.sha256(data).hexdigest() != AGE_SHA256[arch]:
        raise Stop("report-error", "the age download does not match its checksum")
    bindir.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        member = t.getmember("age/age")
        (bindir / "age").write_bytes(t.extractfile(member).read())
    (bindir / "age").chmod(0o755)
    return bindir / "age"


def decrypt(age: str, key: str, enc: Path, dest: Path):
    """The key reaches age through a pipe (/dev/fd/N), never a file: a killed step leaves no key on the shared /data,
    where later steps run code from main that is not pinned."""
    data = key.encode()
    if len(data) > 60_000:  # stays below the pipe buffer, so the write cannot block
        raise Stop("report-error", "the age key credential is too large")
    rfd, wfd = os.pipe()
    part = dest.with_suffix(".part")
    try:
        os.write(wfd, data)
        os.close(wfd)
        wfd = -1
        r = subprocess.run([age, "-d", "-i", f"/dev/fd/{rfd}", "-o", str(part), str(enc)], capture_output=True,
                           timeout=300, pass_fds=(rfd,))
    finally:
        os.close(rfd)
        if wfd >= 0:
            os.close(wfd)
    if r.returncode != 0:
        part.unlink(missing_ok=True)
        raise Stop("bad-pack", "The pack does not decrypt with the report's key")
    if part.stat().st_size > MAX_TAR:
        part.unlink()
        raise Stop("bad-pack", "The decrypted pack is larger than its cap")
    part.rename(dest)


def fetch(args, status: dict):
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    key = os.environ.get("AGE_KEY", "")
    if not token:
        raise Stop("github-auth", "No GitHub token: the workflow's credential is missing")
    now = (datetime.strptime(args.now, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc) if args.now
           else datetime.now(timezone.utc))
    gh = GitHub(args.api_base, token)
    run = find_run(gh, now, status)
    art = find_artifact(gh, run)
    if "AGE-SECRET-KEY-" not in key:
        raise Stop("report-error", "No age key: the workflow's credential is missing")
    tmp = args.out / "tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    try:
        gh.download(f"/repos/{REPO}/actions/artifacts/{art['id']}/zip", tmp / "artifact.zip")
        unzip(tmp / "artifact.zip", tmp / "nightly.tar.age")
        age = args.age or str(install_age(args.out / "bin"))
        decrypt(age, key, tmp / "nightly.tar.age", args.out / "pack.tar")
    finally:
        for name in ("artifact.zip", "nightly.tar.age"):
            (tmp / name).unlink(missing_ok=True)
    status.update(state="ok", reason=f"night {status['night']} read")


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--api-base", default="https://api.github.com")
    p.add_argument("--now")
    p.add_argument("--age")
    args = p.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "pack.tar").unlink(missing_ok=True)
    status = {"state": "report-error", "reason": "", "night": "", "run_id": None, "run_url": "", "run_conclusion": "",
              "run_attempt": None, "head_sha": ""}
    try:
        fetch(args, status)
    except Stop as s:
        status.update(state=s.state, reason=s.reason)
    except Exception as e:  # never a traceback: its text could hold a URL; the state says the report broke
        status.update(state="report-error", reason=f"fetch failed ({e.__class__.__name__})")
    (args.out / "status.json").write_text(json.dumps(status))
    print(f"{status['state']}: {status['reason']} (run {status['run_id']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
