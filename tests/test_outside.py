import ctypes
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from core import outside

PROBE = "import ctypes, sys; sys.exit(0 if ctypes.windll.kernel32.LoadLibraryW('aurion_probe.dll') else 7)"


@unittest.skipUnless(sys.platform == "win32", "solo Windows")
class OutsideTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name
        shutil.copy(os.path.join(os.environ["SystemRoot"], "System32", "version.dll"), os.path.join(self.folder, "aurion_probe.dll"))
        self.kernel = ctypes.WinDLL("kernel32")
        self.kernel.SetDllDirectoryW.argtypes = [ctypes.c_wchar_p]
        self.kernel.SetDllDirectoryW(self.folder)       # como lo deja PyInstaller
        self.addCleanup(self.kernel.SetDllDirectoryW, None)

    def current(self):
        found = ctypes.create_unicode_buffer(32768)
        self.kernel.GetDllDirectoryW(len(found), found)
        return found.value

    def test_other_programs_do_not_find_our_libraries(self):
        command = [sys.executable, "-I", "-c", PROBE]
        self.assertEqual(subprocess.Popen(command).wait(30), 0)     # así las encontraba mpv
        self.assertEqual(outside.launch(command).wait(30), 7)
        self.assertEqual(self.current(), self.folder)

    def test_opening_a_file_hides_them_and_puts_them_back_even_if_it_fails(self):
        seen = []

        def fail(target):
            seen.append((target, self.current()))
            raise OSError("sin programa")
        with patch.object(outside.os, "startfile", fail), self.assertRaises(OSError):
            outside.open_path("a.mkv")
        self.assertEqual(seen, [("a.mkv", "")])
        self.assertEqual(self.current(), self.folder)

    def test_windows_shows_the_file_and_only_the_path_is_quoted_if_it_cannot(self):
        path = r"J:\ANIME\Koori no Jouheki/Temporada 1\a, b & c - Ep 7.mp4"
        clean = os.path.normpath(path)
        with patch.object(outside, "_select") as select, patch.object(outside.subprocess, "Popen") as popen, patch("builtins.print"):
            outside.show_in_folder(path).join(10)
            select.assert_called_once_with(clean)
            popen.assert_not_called()
            select.side_effect = OSError("sin gestor")
            outside.show_in_folder(path).join(10)
        self.assertEqual(popen.call_args.args[0], f'explorer.exe /select,"{clean}"')

    def test_a_file_that_is_gone_is_an_error_and_opens_nothing(self):
        with self.assertRaises(OSError):
            outside._select(os.path.join(self.folder, "no está.mp4"))


if __name__ == "__main__":
    unittest.main()
