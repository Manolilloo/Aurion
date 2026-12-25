import hashlib
import http.server
import os
import re
import tempfile
import threading
import time
import unittest

from core.aria2_downloader import (
    Aria2DownloadCancelled,
    Aria2DownloadError,
    download_with_aria2,
    parse_readout,
)
from core.download_profiles import build_download_profile
from core.downloader import AurionDownloader, get_binary_path

ARIA2 = get_binary_path("aria2c")
CONTENT = hashlib.sha256(b"aurion").digest() * 125000


class SlowVideoHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        if self.path == "/404":
            self.send_error(404)
            return
        content = b"<html></html>" if self.path == "/pagina" else CONTENT
        wanted = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("Range") or "")
        start = int(wanted.group(1)) if wanted else 0
        end = int(wanted.group(2) or len(content) - 1) if wanted else len(content) - 1
        self.send_response(206 if wanted else 200)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if wanted:
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(content)}")
        self.end_headers()
        try:
            for position in range(start, end + 1, 100000):
                self.wfile.write(content[position:min(position + 100000, end + 1)])
                time.sleep(0.1)
        except OSError:
            pass


class ReadoutTests(unittest.TestCase):
    def test_last_complete_readout_is_used(self):
        output = (
            b"\r[#056519 0B/0B CN:1 DL:0B]\r[#056519 1998848B/6000000B(33%) CN:2 DL:2002002B ETA:1s]"
            b"\r[#056519 3997696B/60000"
        )
        self.assertEqual(parse_readout(output), (1998848, 6000000, 2002002))
        self.assertIsNone(parse_readout(b"[#056519 0B/0B CN:1 DL:0B]"))
        self.assertIsNone(parse_readout(b""))

    def test_only_the_two_requested_players_change(self):
        for host, expected in {
            "a3.mp4upload.com": True, "s242.vidcache.net": True, "www.yourupload.com": True,
            "1.tapecontent.net": False, "a.mxcontent.net": False, "m1.uqload.is": False,
        }.items():
            profile = build_download_profile(f"https://{host}/video.mp4", has_aria2=True)
            self.assertEqual(profile.live_aria2, expected, host)
        self.assertFalse(build_download_profile("https://a3.mp4upload.com/v.mp4").live_aria2)


@unittest.skipUnless(ARIA2, "aria2 no está disponible")
class Aria2DownloaderTests(unittest.TestCase):
    def setUp(self):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SlowVideoHandler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        self.folder = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.folder.name, "Vídeo de prueba.mp4")
        self.addCleanup(self.folder.cleanup)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.downloader = object.__new__(AurionDownloader)
        self.downloader.lock = threading.Lock()
        self.downloader.cancelled_tasks = set()
        self.downloader.aria2_path = ARIA2

    def test_file_is_identical_and_progress_is_real(self):
        progress = []
        size = download_with_aria2(
            ARIA2, self.base + "/v.mp4", {}, self.path, ["-x2", "-s2", "-k1M"],
            on_progress=lambda *values: progress.append(values),
        )
        self.assertEqual(size, len(CONTENT))
        with open(self.path, "rb") as video:
            self.assertEqual(hashlib.sha256(video.read()).digest(), hashlib.sha256(CONTENT).digest())
        self.assertTrue(progress)
        self.assertTrue(all(0 <= done <= total == len(CONTENT) for done, total, _speed in progress))
        self.assertTrue(any(speed > 0 for _done, _total, speed in progress))

    def test_errors_and_web_pages_are_not_accepted_as_videos(self):
        for page in ("/404", "/pagina"):
            with self.subTest(page=page), self.assertRaises(Aria2DownloadError):
                download_with_aria2(ARIA2, self.base + page, {}, self.path)

    def test_cancelling_stops_aria2_and_frees_the_file(self):
        started = time.monotonic()
        with self.assertRaises(Aria2DownloadCancelled):
            download_with_aria2(
                ARIA2, self.base + "/v.mp4", {}, self.path,
                is_cancelled=lambda: time.monotonic() - started > 1,
            )
        self.assertLess(time.monotonic() - started, 2.5)
        os.remove(self.path)

    def test_engine_cleans_up_after_cancelling_or_failing(self):
        statuses = []
        threading.Timer(1, lambda: self.downloader.cancelled_tasks.add("t1")).start()
        for page, message in (("/v.mp4", "TASK_CANCELLED_BY_USER"), ("/404", "aria2")):
            with self.subTest(page=page), self.assertRaisesRegex(Exception, message):
                self.downloader.cancelled_tasks.clear()
                self.downloader._download_live_aria2(
                    self.base + page, {}, self.path, "t1", [], statuses.append
                )
            self.assertEqual(os.listdir(self.folder.name), [])


if __name__ == "__main__":
    unittest.main()
