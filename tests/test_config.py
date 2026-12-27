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

    def test_retired_section_disappears_from_old_settings(self):
        both = {"anime": True, "youtube": True}
        old = self._load({"active_mode": "movie", "movie": {"dir": "D:/Cine"}, "settings": {
            "sections_order": ["movie", "youtube", "anime"],
            "sections_visibility": {"anime": True, "movie": True, "youtube": True},
        }})
        self.assertEqual(old["settings"]["sections_visibility"], both)
        self.assertEqual(old["settings"]["sections_order"], ["youtube", "anime"])
        self.assertEqual(old["active_mode"], "youtube")
        self.assertEqual(old["movie"], {"dir": "D:/Cine"})  # su carpeta no se pierde

    def test_there_is_always_a_visible_section(self):
        old = self._load({"active_mode": "youtube", "settings": {
            "sections_order": "roto", "sections_visibility": {"anime": False, "movie": True, "youtube": False},
        }})
        self.assertEqual(old["settings"]["sections_visibility"], {"anime": True, "youtube": False})
        self.assertEqual(old["settings"]["sections_order"], ["anime", "youtube"])
        self.assertEqual(old["active_mode"], "anime")

    def test_doing_nothing_when_finished_is_kept_for_both_sections(self):
        old = self._load({"settings": {"finish_action": "none", "spinning_cover": True, "spin_speed": "fast"}})
        self.assertFalse(old["anime"]["open_folder"])
        self.assertFalse(old["youtube"]["open_folder"])
        self.assertFalse({"finish_action", "spinning_cover", "spin_speed"} & set(old["settings"]))
        self.assertTrue(self._load({"settings": {"finish_action": "open_folder"}})["anime"]["open_folder"])

    def test_only_opens_folders_that_exist(self):
        with patch("core.bridge.open_path") as opened:
            self.bridge.config = {"anime": {"dir": self.temp_dir.name}, "youtube": {"dir": self.temp_dir.name + "-no"}}
            self.assertTrue(self.bridge.open_section_folder("anime"))
            self.assertFalse(self.bridge.open_section_folder("youtube"))
            self.assertFalse(self.bridge.open_section_folder("settings"))
            opened.assert_called_once_with(os.path.normpath(self.temp_dir.name))

    def test_an_episode_is_opened_or_shown_in_its_folder(self):
        path = os.path.join(self.temp_dir.name, "Una serie, con comas - Ep 7.mp4")
        with patch("core.bridge.open_path") as opened, patch("core.bridge.show_in_folder") as shown:
            self.assertFalse(self.bridge.open_history_file(path, True))     # ya no está
            with open(path, "wb") as file:
                file.write(b"x")
            self.assertTrue(self.bridge.open_history_file(path, True))
            shown.assert_called_once_with(path)
            opened.assert_not_called()
            self.assertTrue(self.bridge.open_history_file(path))
            opened.assert_called_once_with(path)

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
