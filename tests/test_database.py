import os
import tempfile
import unittest
from unittest.mock import patch

from core.database import AurionDatabase


class DatabaseTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.temp_dir.name, "history.sqlite3")
        self.db_patch = patch("core.database.DB_FILE", self.db_path)
        self.db_patch.start()
        self.db = AurionDatabase()

    def tearDown(self):
        self.db_patch.stop()
        self.temp_dir.cleanup()

    def test_logs_and_reads_download(self):
        self.assertTrue(self.db.log_download(
            title="Test episode",
            mode="anime",
            resolution="1080p",
            size_bytes=123456,
            file_path=os.path.join(self.temp_dir.name, "episode.mkv"),
            source_url="https://example.com/episode.m3u8",
        ))
        result = self.db.get_history()
        self.assertEqual(len(result["items"]), 1)
        self.assertEqual(result["items"][0]["title"], "Test episode")
        self.assertEqual(result["stats"]["total_count"], 1)
        self.assertEqual(result["stats"]["total_bytes"], 123456)

    def test_remembers_which_anime_each_file_and_series_is(self):
        path = os.path.join(self.temp_dir.name, "NARUTO - T2 Ep 60.mkv")
        self.assertIsNone(self.db.get_episode_tag(path))
        self.db.tag_episode(path, 1, 1, 1)
        self.db.tag_episode(path.upper() if os.name == "nt" else path, 20, 2, 60)
        self.assertEqual(self.db.get_episode_tag(path), {"anime_id": 20, "season": 2, "episode": 60})
        self.assertIsNone(self.db.get_show("naruto|2"))
        self.db.set_show("naruto|2", {"id": 20, "title": "Ñ"})
        self.assertEqual(self.db.get_show("naruto|2"), {"id": 20, "title": "Ñ"})
        self.assertIsNone(self.db.get_translation("Hello"))
        self.db.save_translation("Hello", "Hola, ñu")
        self.assertEqual(self.db.get_translation("Hello"), "Hola, ñu")

    def test_filters_history(self):
        self.db.log_download("Anime One", "anime", "720p", 100, "a.mkv")
        self.db.log_download("Video One", "youtube", "1080p", 200, "b.mp4")
        self.assertEqual(len(self.db.get_history(mode_filter="youtube")["items"]), 1)
        self.assertEqual(len(self.db.get_history(search_query="Anime")["items"]), 1)

    def test_delete_and_clear(self):
        self.db.log_download("Delete me", "youtube", "MP3", 50, "a.mp3")
        item_id = self.db.get_history()["items"][0]["id"]
        self.assertTrue(self.db.delete_entry(item_id))
        self.db.log_download("Clear me", "youtube", "MP3", 50, "b.mp3")
        self.assertTrue(self.db.clear_all())
        self.assertEqual(self.db.get_history()["stats"]["total_count"], 0)


if __name__ == "__main__":
    unittest.main()
