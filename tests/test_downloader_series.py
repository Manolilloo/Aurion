import os
import tempfile
import threading
import unittest

from core.downloader import AurionDownloader


class SeveralSeriesTests(unittest.TestCase):
    def run_batch(self, root, tasks, fails=(), **config):
        downloader = object.__new__(AurionDownloader)
        downloader.lock = threading.Lock()
        downloader.is_downloading = True
        downloader.cancelled_tasks, downloader.active_task_ids = set(), set()
        downloader.bridge = None
        self.jobs, self.covers, self.shown = {}, [], []

        def download(task, folder, task_config):
            self.jobs[task["id"]] = (os.path.relpath(folder, root).replace(os.sep, "/"), task_config["season_num"])
            return task["id"] not in fails

        downloader._download_single_task = download
        downloader._save_cover_image = lambda each: self.covers.append((each["title"], each["cover_url"]))
        downloader._folder_to_show = lambda folders: self.shown.append(AurionDownloader._folder_to_show(folders)) or root + "-no"
        downloader._orchestrate_downloads(
            {"dir": root, "active_mode": "anime", "title": "Activa", "season_num": 9, "cover_url": "", "open_folder": True, **config}, tasks
        )

    def task(self, task_id, title, season=1, single=False):
        return {"id": task_id, "series": {"title": title, "season": season, "single": single, "cover": f"https://img.example/{title}.jpg"}}

    def test_each_episode_goes_to_the_folder_of_its_series(self):
        with tempfile.TemporaryDirectory() as root:
            self.run_batch(root, [
                self.task("a", "Uno"), self.task("b", "Dos 2nd Season", 2), self.task("c", "Uno", 3), self.task("d", "Tres", single=True), {"id": "e"}
            ])
            self.assertEqual({key: folder for key, (folder, _season) in self.jobs.items()}, {
                "a": "Uno/Temporada 1", "b": "Dos/Temporada 2", "c": "Uno/Temporada 3", "d": "Tres", "e": "Activa/Temporada 9"
            })
            self.assertEqual(self.jobs["c"][1], 3)
            self.assertEqual([title for title, _url in self.covers], ["Uno", "Dos 2nd Season", "Tres", "Activa"])
            self.assertEqual(self.shown, [root])

    def test_it_opens_only_where_something_was_saved(self):
        with tempfile.TemporaryDirectory() as root:
            self.run_batch(root, [self.task("a", "Uno"), self.task("b", "Dos")], fails={"b"})
            self.assertEqual(self.shown, [os.path.join(root, "Uno")])

    def test_a_series_cannot_leave_the_chosen_folder(self):
        with tempfile.TemporaryDirectory() as root:
            self.run_batch(root, [self.task("a", "../../fuera", "../9"), self.task("b", "   ")])
            self.assertEqual(self.jobs["a"][0], ".._.._fuera/Temporada 1")  # un solo nombre, dentro de la carpeta
            self.assertEqual(self.jobs["b"][0], "Activa/Temporada 9")


if __name__ == "__main__":
    unittest.main()
