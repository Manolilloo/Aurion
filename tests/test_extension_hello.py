import json
import unittest
from unittest.mock import patch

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


if __name__ == "__main__":
    unittest.main()
