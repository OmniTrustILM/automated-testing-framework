import io
import json
import tarfile
import unittest
from unittest import mock

import unpack
from fixtures import work_dir


def tar_of(*members):
    """members: (TarInfo, bytes or None)."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as t:
        for info, data in members:
            t.addfile(info, io.BytesIO(data) if data is not None else None)
    return buf.getvalue()


def f(name, data=b"x"):
    info = tarfile.TarInfo(name)
    info.size = len(data)
    return info, data


def d(name):
    info = tarfile.TarInfo(name)
    info.type = tarfile.DIRTYPE
    return info, None


def special(name, kind, link=""):
    info = tarfile.TarInfo(name)
    info.type = kind
    info.linkname = link
    return info, None


class Unpack(unittest.TestCase):
    def unpack(self, tar_bytes, state="ok"):
        work = work_dir(state)
        (work / "pack.tar").write_bytes(tar_bytes)
        self.assertEqual(unpack.main(work), 0)
        return work, json.loads((work / "status.json").read_text())

    def assertRefused(self, tar_bytes, words):
        work, status = self.unpack(tar_bytes)
        self.assertEqual(status["state"], "bad-pack")
        self.assertIn(words, status["reason"])
        self.assertFalse((work / "reports").exists(), "half-extracted reports kept")

    def test_good_pack(self):
        work, status = self.unpack(tar_of(d("./"), d("./test-results"), f("./test-results/j.xml", b"<x/>"),
                                          f("./up.log", b"up")))
        self.assertEqual(status["state"], "ok")
        self.assertEqual((work / "reports/test-results/j.xml").read_bytes(), b"<x/>")
        self.assertEqual((work / "reports/up.log").read_bytes(), b"up")
        self.assertFalse((work / "pack.tar").exists())

    def test_symlink_refused(self):
        self.assertRefused(tar_of(special("./a", tarfile.SYMTYPE, "b"), f("./b")), "link")

    def test_hardlink_refused(self):
        self.assertRefused(tar_of(f("./b"), special("./a", tarfile.LNKTYPE, "./b")), "link")

    def test_absolute_path_refused(self):
        self.assertRefused(tar_of(f("/etc/x")), "outside")

    def test_dotdot_refused(self):
        self.assertRefused(tar_of(f("./a/../../x")), "outside")

    def test_device_refused(self):
        self.assertRefused(tar_of(special("./dev", tarfile.CHRTYPE)), "not a regular file")

    def test_too_many_files_refused(self):
        self.assertRefused(tar_of(*[f(f"./f{i}") for i in range(unpack.MAX_FILES + 1)]), "files")

    def test_too_large_refused(self):
        with mock.patch.object(unpack, "MAX_TOTAL", 10):
            self.assertRefused(tar_of(f("./a", b"0123456789A")), "large")

    def test_negative_size_refused(self):
        neg = tarfile.TarInfo("./d")
        neg.type = tarfile.DIRTYPE
        neg.size = -(1 << 40)
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w", format=tarfile.GNU_FORMAT) as t:
            t.addfile(neg)
            info, data = f("./big", b"0123456789A")
            t.addfile(info, io.BytesIO(data))
        with mock.patch.object(unpack, "MAX_TOTAL", 10):
            self.assertRefused(buf.getvalue(), "size")

    def test_not_a_tar_refused(self):
        self.assertRefused(b"this is not a tar", "not a readable tar")

    def test_interrupted_unpack_is_not_ok(self):
        work = work_dir("ok")
        (work / "pack.tar").write_bytes(tar_of(f("./a")))
        with mock.patch.object(tarfile.TarFile, "extractall", side_effect=MemoryError):
            with self.assertRaises(MemoryError):
                unpack.main(work)
        self.assertEqual(json.loads((work / "status.json").read_text())["state"], "report-error")

    def test_other_state_untouched(self):
        work, status = self.unpack(tar_of(f("./a")), state="stale")
        self.assertEqual(status["state"], "stale")
        self.assertFalse((work / "reports").exists())

    def test_no_status_untouched(self):
        work = work_dir(None)
        self.assertEqual(unpack.main(work), 0)
        self.assertFalse((work / "reports").exists())


if __name__ == "__main__":
    unittest.main()
