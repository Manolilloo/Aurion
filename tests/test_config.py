import json
import os
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from core.bridge import APP_VERSION, AurionBridge


class ConfigPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.config_path = os.path.join(self.temp_dir.name, "config.json")
        self.bridge = object.__new__(AurionBridge)
        self.bridge._config_lock = threading.RLock()
        self.bridge.config = {
            "app_version": "0.0.0",
            "anime": {"dir": "C:/Videos/Anime", "active_title": ""},
            "settings": {"sound_effects": True, "speed_limit": "0"},
        }

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_save_config_merges_and_writes_valid_json_atomically(self):
        with patch("core.bridge.CONFIG_FILE", self.config_path):
            self.assertTrue(self.bridge.save_config({
                "anime": {"active_title": "Example"},
                "settings": {"speed_limit": "5M"},
            }))

        with open(self.config_path, "r", encoding="utf-8") as stream:
            saved = json.load(stream)

        self.assertEqual(saved["app_version"], APP_VERSION)
        self.assertEqual(saved["anime"]["dir"], "C:/Videos/Anime")
        self.assertEqual(saved["anime"]["active_title"], "Example")
        self.assertTrue(saved["settings"]["sound_effects"])
        self.assertEqual(saved["settings"]["speed_limit"], "5M")
        self.assertFalse(os.path.exists(self.config_path + ".tmp"))

    def _load(self, data):
        with open(self.config_path, "w", encoding="utf-8") as stream:
            json.dump(data, stream)
        with patch("core.bridge.CONFIG_FILE", self.config_path):
            return self.bridge.load_config()

    def test_cinema_is_parked_for_new_and_updated_users(self):
        with patch("core.bridge.CONFIG_FILE", self.config_path):
            self.assertFalse(self.bridge.load_config()["settings"]["sections_visibility"]["movie"])
        everything = {"anime": True, "movie": True, "youtube": True}
        old = self._load({"app_version": "1.1.9", "active_mode": "movie", "settings": {"sections_visibility": everything}})
        self.assertEqual(old["settings"]["sections_visibility"], {"anime": True, "movie": False, "youtube": True})
        self.assertEqual(old["active_mode"], "anime")
        only_cinema = {"anime": False, "movie": True, "youtube": False}
        old = self._load({"app_version": "1.1.9", "settings": {"sections_visibility": only_cinema}})
        self.assertTrue(old["settings"]["sections_visibility"]["anime"])

    def test_cinema_stays_if_turned_on_after_the_update(self):
        kept = self._load({"app_version": "2.0.0", "settings": {"sections_visibility": {"anime": True, "movie": True, "youtube": True}}})
        self.assertTrue(kept["settings"]["sections_visibility"]["movie"])

    def test_missing_default_anime_folder_is_not_a_problem(self):
        factory = os.path.join(self.temp_dir.name, "Aurion")
        self.bridge.downloader = SimpleNamespace(_get_fallback_default_dir=lambda: factory)
        self.bridge.db = SimpleNamespace(get_known_resolutions=lambda: {})
        self.assertTrue(self.bridge.get_anime_library()["untouched"])
        self.assertTrue(self.bridge.get_anime_library(factory + os.sep)["untouched"])
        self.assertFalse(self.bridge.get_anime_library(factory + "-otra")["untouched"])
        os.mkdir(factory)
        self.assertFalse(self.bridge.get_anime_library()["untouched"])

    def test_concurrent_config_writes_leave_valid_json(self):
        with patch("core.bridge.CONFIG_FILE", self.config_path):
            threads = [
                threading.Thread(
                    target=self.bridge.save_config,
                    args=({"settings": {f"setting_{index}": index}},),
                )
                for index in range(12)
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(timeout=5)
                self.assertFalse(thread.is_alive())

        with open(self.config_path, "r", encoding="utf-8") as stream:
            saved = json.load(stream)
        self.assertTrue(all(saved["settings"][f"setting_{index}"] == index for index in range(12)))


if __name__ == "__main__":
    unittest.main()
