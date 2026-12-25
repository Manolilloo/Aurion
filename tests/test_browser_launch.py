import json
import os
import struct
import sys
import tempfile
import unittest
from unittest import mock

from core import browser_launch as launch


def packed(message):
    data = json.dumps(message).encode("utf-8")
    return struct.pack("=I", len(data)) + data


class BrowserLaunchTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name

    def ask(self, raw, running=False, launcher=None):
        """Lo que contesta Aurion a esos bytes, y lo que ha abierto."""
        opened = []
        source, write_end = os.pipe()
        read_end, target = os.pipe()
        os.write(write_end, raw)
        os.close(write_end)
        launcher = launcher or (lambda *arguments, cwd: opened.append((*arguments, cwd)))
        launch.answer(source, target, os.path.join(self.folder, "Aurion.exe"), launcher, lambda: running)
        os.close(source)
        os.close(target)
        with open(read_end, "rb") as file:
            reply = file.read()
        size = struct.unpack("=I", reply[:4])[0]
        self.assertEqual(len(reply), size + 4)
        return json.loads(reply[4:]), opened

    def test_the_extension_opens_a_closed_aurion(self):
        reply, opened = self.ask(packed({"open": True}))
        self.assertEqual(reply, {"ok": True})
        self.assertEqual(opened, [(os.path.join(self.folder, "Aurion.exe"), "--from-browser", self.folder)])

    def test_an_open_aurion_is_not_opened_again(self):
        self.assertEqual(self.ask(packed({"open": True}), running=True), ({"ok": True}, []))

    def test_nothing_else_can_be_asked(self):
        for raw in (b"", b"\x01", packed({"open": 1, "run": "calc"}), packed("open"), struct.pack("=I", 2 ** 31) + b"x",
                    struct.pack("=I", 4) + b"\xff\xfe{}"):
            with self.subTest(raw=raw):
                self.assertEqual(self.ask(raw), ({"ok": False}, []))

    def test_a_program_that_does_not_start_is_reported(self):
        def fail(*_arguments, cwd):
            raise OSError("no está")
        self.assertEqual(self.ask(packed({"open": True}), launcher=fail)[0], {"ok": False})

    def test_only_a_browser_call_is_attended(self):
        origin = f"chrome-extension://{'a' * 32}/"
        self.assertTrue(launch.is_browser_call([origin, "--parent-window=0"]))
        for arguments in ([], ["--updated"], [origin + "x"], ["chrome-extension://corto/"], ["https://example.com/"]):
            self.assertFalse(launch.is_browser_call(arguments))

    @unittest.skipUnless(sys.platform == "win32", "Rutas y registro de Windows")
    def test_the_identifier_is_the_one_the_browser_gives(self):
        # El navegador hace la huella de la ruta tal cual, con la unidad en mayúscula
        known = r"C:\Aurion\extension"
        with mock.patch.object(launch.os.path, "realpath", side_effect=lambda path: path):
            self.assertRegex(launch.extension_id(known), r"^[a-p]{32}$")
            self.assertEqual(launch.extension_id(known), launch.extension_id("c" + known[1:]))
            self.assertNotEqual(launch.extension_id(known), launch.extension_id(known + "2"))

    @unittest.skipUnless(sys.platform == "win32", "Rutas y registro de Windows")
    def test_only_the_extensions_of_this_aurion_are_allowed_and_it_is_written_once(self):
        import winreg
        for folder in ("extension", os.path.join("_internal", "extension")):
            os.makedirs(os.path.join(self.folder, folder))
        values, written = {}, []

        def set_value(_root, key, _kind, value):
            values[key] = value
            written.append(key)

        def query(_root, key):
            if key not in values:
                raise FileNotFoundError(key)
            return values[key]

        with mock.patch.object(winreg, "SetValue", set_value), mock.patch.object(winreg, "QueryValue", query):
            launch.register(self.folder, self.folder)
            path = os.path.join(self.folder, launch.MANIFEST)
            with open(path, encoding="utf-8") as file:
                manifest = json.load(file)
            self.assertEqual(manifest["path"], os.path.join(self.folder, "Aurion.exe"))
            self.assertEqual(manifest["type"], "stdio")
            self.assertEqual(manifest["allowed_origins"], [
                f"chrome-extension://{launch.extension_id(os.path.join(self.folder, name))}/"
                for name in ("extension", os.path.join("_internal", "extension"))
            ])
            self.assertEqual(set(values.values()), {path})
            count = len(written)
            launch.register(self.folder, self.folder)
            self.assertEqual(len(written), count)

    def test_the_program_run_from_the_code_registers_nothing(self):
        with mock.patch.object(launch, "register") as register:
            self.assertFalse(launch.register_installed(self.folder))
        register.assert_not_called()


if __name__ == "__main__":
    unittest.main()
