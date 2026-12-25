import io
import sys
import unittest
from unittest import mock

from core.console import accept_any_text


class AcceptAnyTextTests(unittest.TestCase):
    def test_emoji_does_not_break_a_western_output(self):
        western = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
        with mock.patch.object(sys, "stdout", western), mock.patch.object(sys, "stderr", western):
            accept_any_text()
            print("LA PROMESA DEL TERROR \U0001f4e6 進撃")

    def test_missing_console_gets_an_output(self):
        with mock.patch.object(sys, "stdout", None), mock.patch.object(sys, "stderr", None):
            accept_any_text()
            created = sys.stdout, sys.stderr
            print("\U0001f4e6")
        for stream in created:
            stream.close()


if __name__ == "__main__":
    unittest.main()
