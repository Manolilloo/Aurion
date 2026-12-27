import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from core import bridge as bridge_module
from core.bridge import AurionBridge
from core.database import AurionDatabase
from core.downloader import AurionDownloader
from core.library import describe_file, parse_file_name, scan_library


class FileNameTests(unittest.TestCase):
    def test_series_season_and_episode_come_from_common_names(self):
        cases = {
            "Koori no Jouheki - Ep 3": ("Koori no Jouheki", None, 3),
            "NARUTO - T2 Ep 60": ("NARUTO", 2, 60),
            "Koori no Jouheki - Ep 3 (1)": ("Koori no Jouheki", None, 3),
            "[SubsPlease] Sousou no Frieren - 05v2 (1080p) [A1B2]": ("Sousou no Frieren", None, 5),
            "[Erai-raws] 86 - Eighty Six - 11 [1080p][HEVC]": ("86 - Eighty Six", None, 11),
            "Shingeki.no.Kyojin.S03E12.1080p.WEB-DL.x264": ("Shingeki no Kyojin", 3, 12),
            "Naruto 1x05": ("Naruto", 1, 5),
            "Mob Psycho 100 - 03": ("Mob Psycho 100", None, 3),
            "One Piece Episodio 1080 [720p]": ("One Piece", None, 1080),
            "05": ("", None, 5),
            "12.5": ("", None, 12.5),
            "07 - El principio": ("", None, 7),
            "Kimi no Na wa (2016) 1080p": ("Kimi no Na wa", None, None),
        }
        for name, expected in cases.items():
            with self.subTest(name=name):
                parsed = parse_file_name(name)
                self.assertEqual((parsed["series"], parsed["season"], parsed["episode"]), expected)


class LibraryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = os.path.join(temp.name, "animes")
        os.makedirs(self.root)

    def add(self, *parts, content=b"video"):
        path = os.path.join(self.root, *parts)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as output:
            output.write(content)
        return path

    def found(self, root=None):
        items = scan_library(root or self.root)["items"]
        return sorted((item["series"], item["season"], item["episode"]) for item in items if item["episode"] is not None)

    def test_folders_give_the_series_and_the_season(self):
        self.add("Naruto", "Temporada 2", "05.mkv")
        self.add("Naruto", "01.mp4")
        self.add("Shonen", "[X] Bleach [1080p]", "Season 01", "Bleach 03.mkv")
        self.add("Naruto", "OVAs", "01.mkv")
        self.add("Frieren - 07.mkv")
        self.assertEqual(self.found(), [
            ("Bleach", 1, 3), ("Frieren", 1, 7), ("Naruto", 1, 1), ("Naruto", 2, 5), ("Naruto - OVAs", 1, 1)
        ])

    def test_foreign_files_join_the_series_aurion_saved_there(self):
        self.add("Koori", "Temporada 2", "Koori 2nd Season - Ep 1.mkv")
        self.add("Koori", "Temporada 2", "[Sub] Koori S2 - 02.mkv")
        self.assertEqual(self.found(), [("Koori 2nd Season", 2, 1), ("Koori 2nd Season", 2, 2)])

    def test_choosing_the_folder_of_one_series_also_works(self):
        self.add("Naruto", "Temporada 3", "04.mkv")
        self.assertEqual(self.found(os.path.join(self.root, "Naruto")), [("Naruto", 3, 4)])

    def test_unfinished_and_unrelated_files_are_ignored(self):
        self.add("Naruto", ".tmp_task_1", "Naruto - Ep 1.mkv")
        self.add("Naruto", "Naruto - Ep 2.mkv.part")
        self.add("Naruto", "Naruto - Ep 3.mkv", content=b"")
        self.add("Naruto", "cover.jpg")
        self.assertEqual(scan_library(self.root)["items"], [])

    def test_a_film_ending_in_a_number_is_not_an_episode(self):
        self.add("Mob Psycho 100", "Mob Psycho 100.mkv")
        [item] = scan_library(self.root)["items"]
        self.assertEqual((item["series"], item["episode"]), ("Mob Psycho 100", None))

    def test_a_missing_folder_is_not_the_same_as_an_empty_one(self):
        self.assertTrue(scan_library(self.root)["available"])
        self.assertFalse(scan_library(os.path.join(self.root, "no-existe"))["available"])

    def test_bridge_reads_the_disk_and_only_borrows_the_quality_from_the_history(self):
        with mock.patch("core.database.DB_FILE", os.path.join(self.root, "history.sqlite3")):
            database = AurionDatabase()
            kept = self.add("Naruto", "Temporada 1", "Naruto - Ep 1.mkv")
            replaced = self.add("Naruto", "Temporada 1", "Naruto - Ep 2.mkv")
            database.log_download("Naruto - Ep 1", "anime", "720p", os.path.getsize(kept), kept)
            database.log_download("Naruto - Ep 2", "anime", "480p", 999, replaced)
            database.log_download("Naruto - Ep 3", "anime", "720p", 5, os.path.join(self.root, "borrado.mkv"))
            bridge = object.__new__(AurionBridge)
            bridge.db = database
            bridge.downloader = SimpleNamespace(_get_fallback_default_dir=lambda: self.root)
            for folder in (self.root, "", None):
                items = bridge.get_anime_library(folder)["items"]
                self.assertEqual(sorted((i["episode"], i["resolution"]) for i in items), [(1, "720p"), (2, "")])


class WindowStateTests(unittest.TestCase):
    def test_button_follows_the_window_whoever_changes_it(self):
        class Event(list):
            def __iadd__(self, handler):
                self.append(handler)
                return self

        scripts, asked = [], []
        events = SimpleNamespace(maximized=Event(), restored=Event(), minimized=Event())
        window = SimpleNamespace(
            events=events, evaluate_js=scripts.append,
            maximize=lambda: asked.append("maximize"), restore=lambda: asked.append("restore"),
        )
        bridge = object.__new__(AurionBridge)
        bridge._is_maximized = False
        bridge._is_minimized = False
        bridge._set_window_movable = lambda movable: None
        with mock.patch.object(bridge_module, "sys", SimpleNamespace(platform="linux")):
            bridge.set_window(window)
            events.maximized[0]()  # Windows la maximiza
            bridge.toggle_maximize_window()
            events.restored[0]()
            events.restored[0]()  # volver de minimizada no es un cambio
            bridge.toggle_maximize_window()
        self.assertEqual(asked, ["restore", "maximize"])
        self.assertEqual(["true" in script for script in scripts], [True, False])

    def test_memory_is_released_while_minimized(self):
        bridge = object.__new__(AurionBridge)
        bridge._window, bridge._is_minimized = object(), False
        with mock.patch.object(bridge_module, "save_memory") as save:
            for is_minimized in (True, True, False, False):
                bridge._on_minimized(is_minimized)
        self.assertEqual([call.args[1] for call in save.call_args_list], [True, False])


class DescribeFileTests(unittest.TestCase):
    def test_one_file_says_the_same_as_the_whole_folder(self):
        with tempfile.TemporaryDirectory() as root:
            for parts in (("NARUTO", "Temporada 2", "NARUTO - T2 Ep 60.mkv"), ("Mob Psycho 100", "Mob Psycho 100 S02E03.mp4"), ("Akira", "Akira.mkv")):
                path = os.path.join(root, *parts)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "wb") as file:
                    file.write(b"x" * 5000)
            items = scan_library(root)["items"]
            self.assertEqual(len(items), 3)
            for item in items:
                found = describe_file(root, item["file_path"])
                self.assertEqual([found[key] for key in ("series", "season", "episode")], [item[key] for key in ("series", "season", "episode")])
            self.assertIsNone(describe_file(root, os.path.join(root, "notas.txt")))
            self.assertIsNone(describe_file(os.path.join(root, "NARUTO"), items[0]["file_path"].replace("NARUTO", "Otra")))
            self.assertIsNone(describe_file(root, os.path.join(root, "..", "fuera.mkv")))

    def test_the_new_name_carries_the_season_and_is_read_back(self):
        name = AurionDownloader._episode_file_name
        self.assertEqual(name("NARUTO - Ep 60", {"season_num": 2}), "NARUTO - T2 Ep 60")
        self.assertEqual(name("NARUTO - Ep 60", {"season_num": "x"}), "NARUTO - T1 Ep 60")
        self.assertEqual(name("Bleach - Ep 1", {"season_num": 1, "is_single_season": True}), "Bleach - Ep 1")
        self.assertEqual(name("Akira", {"season_num": 1}), "Akira")
        self.assertEqual(parse_file_name("NARUTO - T2 Ep 60")["season"], 2)


if __name__ == "__main__":
    unittest.main()
