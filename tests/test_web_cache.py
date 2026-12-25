import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from wsgiref.simple_server import WSGIRequestHandler, make_server

import bottle

from core.web_cache import always_check_files, drop_old_pages


class QuietHandler(WSGIRequestHandler):
    def log_message(self, *args):
        pass


class WebCacheTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name

    def write(self, *parts):
        path = os.path.join(self.folder, *parts)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as file:
            file.write("x")
        return path

    def test_the_window_asks_for_every_file_and_an_unchanged_one_is_not_sent_again(self):
        original = bottle.static_file
        self.addCleanup(setattr, bottle, "static_file", original)
        always_check_files(bottle)
        wrapped = bottle.static_file
        always_check_files(bottle)
        self.assertIs(bottle.static_file, wrapped)

        self.write("app.js")
        app = bottle.Bottle()
        app.route("/<name:path>", callback=lambda name: bottle.static_file(name, root=self.folder))
        server = make_server("127.0.0.1", 0, app, handler_class=QuietHandler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/app.js"

        with urllib.request.urlopen(url, timeout=5) as response:
            self.assertEqual(response.headers["Cache-Control"], "no-cache")
            etag = response.headers["ETag"]
        with self.assertRaises(urllib.error.HTTPError) as same:
            urllib.request.urlopen(urllib.request.Request(url, headers={"If-None-Match": etag}), timeout=5)
        self.assertEqual(same.exception.code, 304)
        self.assertEqual(same.exception.headers["Cache-Control"], "no-cache")
        same.exception.close()

    def test_old_pages_are_dropped_once_and_the_rest_is_kept(self):
        page = self.write("EBWebView", "Default", "Cache", "Cache_Data", "f_1")
        kept = self.write("EBWebView", "Default", "Local Storage", "000001.log")
        self.assertTrue(drop_old_pages(self.folder))
        self.assertFalse(os.path.exists(page))
        self.assertTrue(os.path.exists(kept))

        page = self.write("EBWebView", "Default", "Cache", "Cache_Data", "f_2")
        self.assertFalse(drop_old_pages(self.folder))
        self.assertTrue(os.path.exists(page))

    @unittest.skipUnless(os.name == "nt", "Solo Windows impide borrar un archivo abierto")
    def test_a_cache_still_in_use_is_tried_again_next_time(self):
        page = self.write("EBWebView", "Default", "Cache", "Cache_Data", "f_1")
        with open(page, encoding="utf-8"):
            self.assertFalse(drop_old_pages(self.folder, wait=0.2))
        self.assertTrue(drop_old_pages(self.folder))
        self.assertFalse(os.path.exists(page))


if __name__ == "__main__":
    unittest.main()
