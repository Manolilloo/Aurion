import json
import unittest
from unittest.mock import Mock, patch

from core.bridge import AurionBridge


class FakeWindow:
    def __init__(self):
        self.scripts = []

    def evaluate_js(self, script):
        self.scripts.append(script)


class ExtensionHelloTests(unittest.TestCase):
    def setUp(self):
        self.bridge = object.__new__(AurionBridge)
        self.bridge._extension_links = {}
        self.bridge._window = FakeWindow()

    def test_valid_hello_reaches_the_window(self):
        self.assertTrue(self.bridge.on_extension_hello({"browser": "brave", "version": "3.4.0", "is_new": True}))
        script = self.bridge._window.scripts[0]
        message = json.loads(script[script.index("({") + 1:script.rindex(")")])
        self.assertEqual(message, {
            "browser": "brave", "version": "3.4.0", "is_new": True,
            "latest": self.bridge.bundled_extension_version(),
        })

    def test_unknown_browser_or_odd_version_is_refused(self):
        for data in (
            {}, {"browser": "firefox", "version": "1.0"}, {"browser": ["brave"], "version": "1.0"},
            {"browser": "brave"}, {"browser": "brave", "version": "1.0');alert(1)"}, {"browser": "brave", "version": 3},
        ):
            self.assertFalse(self.bridge.on_extension_hello(data), data)
        self.assertEqual(self.bridge._window.scripts, [])

    def test_hello_before_the_window_exists_is_remembered(self):
        self.bridge._window = None
        self.assertTrue(self.bridge.on_extension_hello({"browser": "chrome", "version": "3.4.0"}))
        with patch.object(self.bridge, "_get_known_browser_paths", return_value={"chrome": ["no-existe.exe"]}):
            setup = self.bridge.get_extension_setup()
        self.assertEqual(setup["browsers"], [])
        self.assertEqual([link["browser"] for link in setup["links"]], ["chrome"])

    def test_bundled_version_matches_the_manifest(self):
        self.assertRegex(self.bridge.bundled_extension_version(), r"^\d+\.\d+\.\d+$")


class OpenYoutubeTests(unittest.TestCase):
    def setUp(self):
        self.bridge = object.__new__(AurionBridge)
        self.bridge._window = FakeWindow()
        self.bridge.tray = Mock(**{"show.return_value": False})

    def test_video_and_list_reach_the_section_and_the_window_comes_forward(self):
        with patch("core.bridge.bring_to_front") as front:
            self.assertTrue(self.bridge.on_open_youtube({"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"}))
            self.assertTrue(self.bridge.on_open_youtube({"url": "https://www.youtube.com/playlist?list=PL1234567890"}))
        self.assertEqual(front.call_count, 2)
        self.assertIn('window.onYouTubeLink({"open": "video", "id": "dQw4w9WgXcQ"})', self.bridge._window.scripts[0])
        self.assertIn('{"open": "playlist", "id": "PL1234567890"}', self.bridge._window.scripts[1])

    def test_anything_else_is_refused_without_moving_the_window(self):
        with patch("core.bridge.bring_to_front") as front:
            for url in (None, 3, "", "dQw4w9WgXcQ", "https://www.youtube.com/@canal", "https://malo.example/watch?v=dQw4w9WgXcQ"):
                self.assertFalse(self.bridge.on_open_youtube({"url": url}), url)
            self.bridge._window = None
            self.assertFalse(self.bridge.on_open_youtube({"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"}))
        front.assert_not_called()


if __name__ == "__main__":
    unittest.main()
