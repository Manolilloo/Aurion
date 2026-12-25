import contextlib
import hashlib
import io
import json
import os
import re
import tempfile
import unittest
import unittest.mock
import zipfile

from core import update_swap, updater
from core.updater import Package, Release, UpdateError, Updater, join_ranges, parse_version, prepare, read_release, subtract

BASE = "https://github.com/Manolilloo/Aurion/releases/download/v2.0.0/"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def write(root, files):
    for name, data in files.items():
        path = os.path.join(root, *name.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as file:
            file.write(data)


def read(*parts):
    with open(os.path.join(*parts), "rb") as file:
        return file.read()


class FakeGitHub:
    """Sirve los archivos de una release, también por trozos, y apunta cuántos bytes salen."""

    def __init__(self, files, with_manifest=True):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, data in files.items():
                archive.writestr(name, data)
        self.package = buffer.getvalue()
        manifest = {"files": {name: {"size": len(data), "sha256": sha(data)} for name, data in files.items()}}
        self.manifest = json.dumps(manifest).encode()
        self.with_manifest = with_manifest
        self.sent = 0
        self.cuts = 0

    def release(self):
        def asset(name, data):
            return {"name": name, "size": len(data), "digest": "sha256:" + sha(data), "browser_download_url": BASE + name}
        assets = [asset("Aurion-v2.0.0.zip", self.package)]
        if self.with_manifest:
            assets.append(asset("Aurion-v2.0.0.files.json", self.manifest))
        return {"tag_name": "v2.0.0", "assets": assets}

    def open(self, url, headers=None):
        if url == updater.LATEST_URL:
            return self._answer(json.dumps(self.release()).encode())
        if url.endswith(".files.json"):
            return self._answer(self.manifest)
        start, end = map(int, re.fullmatch(r"bytes=(\d+)-(\d+)", headers["Range"]).groups())
        data = self.package[start:end + 1]
        if self.cuts:
            self.cuts -= 1
            data = data[:len(data) // 2]
        self.sent += len(data)
        return self._answer(data, 206, {"Content-Range": f"bytes {start}-{end}/{len(self.package)}"})

    @contextlib.contextmanager
    def _answer(self, data, status=200, headers=None):
        response = io.BytesIO(data)
        response.status, response.headers = status, headers or {}
        yield response


OLD = {"Aurion.exe": b"exe 1", "_internal/core.pyc": b"codigo 1", "_internal/bin/ffmpeg.exe": os.urandom(3_000_000),
       "_internal/gone.txt": b"sobra", "_internal/extension/manifest.json": b'{"version":"1"}'}
NEW = {"Aurion.exe": b"exe 2", "_internal/core.pyc": b"codigo 2", "_internal/bin/ffmpeg.exe": OLD["_internal/bin/ffmpeg.exe"],
       "_internal/new/page.html": b"nueva", "_internal/extension/manifest.json": b'{"version":"2"}'}


class UpdaterCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = folder.name
        self.install = os.path.join(self.root, "Aurion")
        self.work = os.path.join(self.install, ".update")
        write(self.install, OLD)
        self.github = FakeGitHub(NEW)

    def prepare(self, github=None, **options):
        github = github or self.github
        release = read_release(github.release(), "1.2.0")
        return prepare(release, self.install, lambda done, total: None, opener=github.open, **options)

    def assert_version(self, files, folder=None):
        for name, data in files.items():
            self.assertEqual(read(folder or self.install, *name.split("/")), data, name)


class ReleaseTests(UpdaterCase):
    def test_versions(self):
        self.assertEqual(parse_version("v2.0.10"), (2, 0, 10))
        self.assertGreater(parse_version("2.0.10"), parse_version("2.0.9"))
        self.assertIsNone(parse_version("2.0-beta"))
        self.assertIsNone(parse_version(None))

    def test_only_newer_and_published_versions(self):
        data = self.github.release()
        self.assertEqual(read_release(data, "1.9.9").version, "2.0.0")
        self.assertIsNone(read_release(data, "2.0.0"))
        self.assertIsNone(read_release({**data, "prerelease": True}, "1.0.0"))
        self.assertIsNone(read_release({"message": "Not Found"}, "1.0.0"))

    def test_package_without_digest_or_from_elsewhere_is_rejected(self):
        data = self.github.release()
        data["assets"][0]["digest"] = None
        with self.assertRaises(UpdateError):
            read_release(data, "1.0.0")
        data = self.github.release()
        data["assets"][0]["browser_download_url"] = "https://evil.example/Aurion.zip"
        with self.assertRaises(UpdateError):
            read_release(data, "1.0.0")

    def test_ranges(self):
        self.assertEqual(join_ranges([(50, 60), (0, 10), (12, 20)], gap=5), [(0, 20), (50, 60)])
        self.assertEqual(subtract([(0, 100)], 40, 60), [(0, 40), (60, 100)])
        self.assertEqual(subtract([(45, 55)], 40, 60), [])


class PrepareTests(UpdaterCase):
    def test_reuses_what_is_installed_and_downloads_the_rest(self):
        with unittest.mock.patch.object(updater, "TAIL", 1024), unittest.mock.patch.object(updater, "JOIN_GAP", 0):
            self.prepare()
        self.assertLess(self.github.sent, 4096)  # ffmpeg, de 3 MB, no se descarga
        for folder in ("new", "run"):
            self.assert_version(NEW, os.path.join(self.work, folder))
            self.assertFalse(os.path.exists(os.path.join(self.work, folder, "_internal", "gone.txt")))
        self.assert_version(OLD)  # la instalada no se toca hasta el relevo

    def test_without_file_list_downloads_everything(self):
        github = FakeGitHub(NEW, with_manifest=False)
        self.prepare(github)
        self.assertEqual(github.sent, len(github.package))
        self.assert_version(NEW, os.path.join(self.work, "new"))

    def test_survives_connection_cuts(self):
        self.github.cuts = 2
        self.prepare()
        self.assert_version(NEW, os.path.join(self.work, "new"))

    def test_damaged_files_are_rejected(self):
        for with_manifest in (True, False):
            github = FakeGitHub(NEW, with_manifest)
            release = read_release(github.release(), "1.0.0")
            damaged = FakeGitHub({**NEW, "Aurion.exe": b"exe X"}, with_manifest)
            damaged.manifest = github.manifest
            release = Release(release.version, release.url, len(damaged.package), release.sha256, release.manifest_url, release.manifest_sha256)
            with self.assertRaises(UpdateError):
                prepare(release, self.install, lambda *_: None, opener=damaged.open)
            self.assertFalse(os.path.exists(os.path.join(self.work, "ready.json")))

    def test_altered_file_list_is_rejected(self):
        release = self.github.release()
        self.github.manifest = self.github.manifest.replace(b"core.pyc", b"c0re.pyc")
        with self.assertRaises(UpdateError):
            prepare(read_release(release, "1.0.0"), self.install, lambda *_: None, opener=self.github.open)

    def test_server_without_ranges_is_rejected(self):
        @contextlib.contextmanager
        def whole(url, headers=None):
            response = io.BytesIO(self.github.package)
            response.status, response.headers = 200, {}
            yield response
        release = read_release(self.github.release(), "1.0.0")
        package = Package(release, os.path.join(self.root, "p.zip"), lambda: False, whole)
        with self.assertRaises(UpdateError):
            package.fetch([(0, 10)])


class FakeProcess:
    def __init__(self, returncode, on_start=lambda: None):
        self.returncode = returncode
        on_start()

    def poll(self):
        return self.returncode


class SwapTests(UpdaterCase):
    def finish(self, relaunch=True, process=None):
        self.calls = []

        def launch(executable, *arguments, cwd):
            self.calls.append((read(executable), arguments))
            return process() if process else FakeProcess(0)
        return update_swap.finish(self.install, 0, "2.0.0", relaunch, launch=launch, start_seconds=1)

    def test_replaces_the_version_and_opens_it(self):
        write(self.install, {"unins000.exe": b"desinstalador", "extension/manifest.json": b"viejo", "extension/old.js": b"x"})
        self.prepare()
        self.assertTrue(self.finish())
        self.assert_version(NEW)
        self.assertFalse(os.path.exists(os.path.join(self.install, "_internal", "gone.txt")))
        self.assertEqual(self.calls, [(b"exe 2", ("--updated", os.getpid()))])
        self.assertEqual(read(self.install, "unins000.exe"), b"desinstalador")
        # La carpeta que lee el navegador también se pone al día
        self.assertEqual(read(self.install, "extension", "manifest.json"), b'{"version":"2"}')
        self.assertFalse(os.path.exists(os.path.join(self.install, "extension", "old.js")))

    def test_on_close_it_does_not_reopen(self):
        self.prepare()
        self.assertTrue(self.finish(relaunch=False))
        self.assert_version(NEW)
        self.assertEqual(self.calls, [])

    def test_blocked_folder_leaves_the_old_version_untouched(self):
        self.prepare()
        real = os.rename

        def rename(source, target):
            if source == os.path.join(self.work, "new", "Aurion.exe"):
                raise PermissionError("en uso")
            real(source, target)
        with unittest.mock.patch("os.rename", rename), self.assertRaises(PermissionError):
            update_swap.swap(self.install, seconds=0)
        self.assert_version(OLD)

    def test_version_that_does_not_start_is_undone(self):
        self.prepare()
        self.assertFalse(self.finish(process=lambda: FakeProcess(3)))
        self.assert_version(OLD)
        self.assertEqual([content for content, _ in self.calls], [b"exe 2", b"exe 1"])
        # Al volver a abrirse no la reintenta por su cuenta
        states = []
        app = self.updater(states)
        app._tidy(0)
        app._update(manual=False)
        self.assertEqual(states[-1]["phase"], "current")
        app._update(manual=True)
        self.assertEqual(states[-1]["phase"], "ready")

    def test_version_that_shows_its_window_is_kept(self):
        self.prepare()
        alive = os.path.join(self.work, "alive")
        self.assertTrue(self.finish(process=lambda: FakeProcess(None, lambda: open(alive, "w").close())))
        self.assert_version(NEW)

    def updater(self, states, busy=lambda: False, enabled=lambda: True, install=None):
        return Updater("1.2.0", os.path.join(self.root, "state.json"), states.append, busy, enabled,
                       self.install if install is None else install, self.github.open)

    def test_full_cycle(self):
        states, launched = [], []
        app = self.updater(states)
        app._update(manual=False)
        self.assertEqual([states[0]["phase"], states[-1]["phase"]], ["checking", "ready"])
        self.assertEqual(states[-1]["version"], "2.0.0")
        self.assertTrue(app.request_restart())
        self.assertTrue(app.hand_over(lambda *args, cwd: launched.append((args, cwd))))
        self.assertEqual(launched[0][0][1:], ("--finish-update", self.install, os.getpid(), "2.0.0", 1))
        # Si el equipo se apagó antes del relevo, al abrir sigue lista
        again = []
        self.updater(again)._tidy(0)
        self.assertEqual(again[-1]["phase"], "ready")

    def test_never_restarts_with_downloads_running(self):
        states, busy = [], [False]
        app = self.updater(states, busy=lambda: busy[0])
        app._update(manual=False)
        busy[0] = True
        self.assertFalse(app.request_restart())

    def test_from_source_only_announces(self):
        states = []
        app = self.updater(states, install="")
        app._update(manual=False)
        self.assertEqual(states[-1]["phase"], "manual")
        self.assertFalse(app.hand_over())

    def test_leftovers_are_removed(self):
        self.prepare()
        self.finish()
        app = Updater("2.0.0", os.path.join(self.root, "s.json"), lambda state: None, bool, bool, self.install)
        app._tidy(0)
        self.assertFalse(os.path.exists(self.work))

    def test_screen_is_remembered_once(self):
        app = self.updater([])
        app.remember_screen(x=1)
        self.assertEqual(app.take_screen(), {"x": 1})
        self.assertEqual(app.take_screen(), {})


if __name__ == "__main__":
    unittest.main()
