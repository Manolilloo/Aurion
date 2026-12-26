import subprocess
import sys
import tempfile
import threading
import time
import unittest

from core.single_instance import SingleInstance


@unittest.skipUnless(sys.platform == "win32", "solo en Windows")
class SingleInstanceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name

    def open(self, seconds=3):
        instance = SingleInstance(self.folder)
        self.addCleanup(instance.release)
        return instance, instance.claim(seconds)

    def test_the_second_brings_out_the_first_and_steps_aside(self):
        first, is_first = self.open()
        shown = threading.Event()
        first.on_ask(shown.set)
        self.assertTrue(is_first)
        for _ in range(3):
            shown.clear()
            self.assertFalse(self.open()[1])
            self.assertTrue(shown.wait(1))

    def test_another_process_steps_aside_too(self):
        first, _ = self.open()
        shown = threading.Event()
        first.on_ask(shown.set)
        code = f"from core.single_instance import SingleInstance as S; raise SystemExit(7 if S({self.folder!r}).claim() else 0)"
        self.assertEqual(subprocess.run([sys.executable, "-c", code], timeout=20).returncode, 0)
        self.assertTrue(shown.wait(1))

    def test_asked_while_starting_it_comes_out_when_the_window_is_ready(self):
        first, _ = self.open()
        self.assertFalse(self.open()[1])
        time.sleep(.1)
        shown = []
        first.on_ask(lambda: shown.append(1))
        self.assertEqual(shown, [1])

    def test_opened_while_the_other_closes_it_waits_and_opens(self):
        first, _ = self.open()
        first.on_ask(self.fail)
        first.stop_answering()
        threading.Timer(.6, first.release).start()
        started = time.monotonic()
        second, is_open = self.open()
        self.assertTrue(is_open)
        self.assertLess(time.monotonic() - started, 2)
        self.assertFalse(first._mutex)
        self.assertTrue(second._mutex)

    def test_one_that_hangs_does_not_keep_aurion_from_opening(self):
        first, _ = self.open()
        first.stop_answering()
        time.sleep(.3)
        self.assertTrue(self.open(seconds=.6)[1])

    def test_a_window_that_fails_to_come_out_goes_on_listening(self):
        first, _ = self.open()
        calls = []

        def fail():
            calls.append(1)
            raise RuntimeError("ventana cerrada")
        first.on_ask(fail)
        self.assertFalse(self.open()[1])
        time.sleep(.1)
        self.assertFalse(self.open()[1])
        time.sleep(.1)
        self.assertEqual(len(calls), 2)

    def test_two_data_folders_are_two_aurions(self):
        self.open()
        with tempfile.TemporaryDirectory() as other:
            instance = SingleInstance(other)
            self.assertTrue(instance.claim())
            instance.release()
