"""unpack.py <work dir> — extracts the night's decrypted pack (work/pack.tar) into work/reports, safely.

The pack comes from a run of a public repository's workflow, so every member is checked before anything is written:
only regular files and directories, every path inside the target, at most MAX_FILES members and MAX_TOTAL bytes. A
pack that breaks a rule is not extracted at all and the state becomes bad-pack with the reason. When fetch.py did not
end in ok, there is nothing to unpack and nothing changes.
"""
import json
import shutil
import sys
import tarfile
from pathlib import Path, PurePosixPath

sys.path.insert(0, str(Path(__file__).resolve().parent))  # run as python3 -I: the script's folder is not on the path
from results import load_status  # noqa: E402

MAX_FILES = 2000
MAX_TOTAL = 100 * 1024 * 1024


class Refused(Exception):
    pass


def check(members: list[tarfile.TarInfo]) -> list[tarfile.TarInfo]:
    if len(members) > MAX_FILES:
        raise Refused(f"the pack has more than {MAX_FILES} files")
    total = 0
    for m in members:
        if m.issym() or m.islnk():
            raise Refused("the pack holds a link")
        if not (m.isreg() or m.isdir()):
            raise Refused("the pack holds something that is not a regular file or a directory")
        path = PurePosixPath(m.name)
        if path.is_absolute() or ".." in path.parts or "\\" in m.name or "\0" in m.name:
            raise Refused("the pack holds a path outside its folder")
        if m.size < 0:
            raise Refused("the pack holds a member with a negative size")
        total += m.size
        if total > MAX_TOTAL:
            raise Refused("the pack is too large unpacked")
    return members


def main(work: Path) -> int:
    work = Path(work)
    status = load_status(work)
    pack = work / "pack.tar"
    if status["state"] != "ok":
        return 0
    reports = work / "reports"
    # Until the extraction has finished, the night is not ok: a killed or crashed step must not leave a green state.
    (work / "status.json").write_text(json.dumps({**status, "state": "report-error", "reason": "unpack did not finish"}))
    try:
        with tarfile.open(pack, mode="r:") as t:
            members = check(t.getmembers())
            shutil.rmtree(reports, ignore_errors=True)
            reports.mkdir()
            t.extractall(reports, members=members, filter="data")
    except (Refused, tarfile.TarError, OSError) as e:
        shutil.rmtree(reports, ignore_errors=True)
        reason = str(e) if isinstance(e, Refused) else f"the pack is not a readable tar ({e.__class__.__name__})"
        status.update(state="bad-pack", reason=reason)
        (work / "status.json").write_text(json.dumps(status))
        print(f"bad-pack: {reason}")
    else:
        (work / "status.json").write_text(json.dumps(status))
        print(f"unpacked into {reports}")
    finally:
        pack.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: unpack.py <work dir>")
        sys.exit(2)
    sys.exit(main(Path(sys.argv[1])))
