"""Descargas de verdad contra un servidor local que falla como fallan los de anime."""
import http.server
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlparse

from core import downloader as module
from core.downloader import AurionDownloader
from core.stream_links import DownloadFailure, failure_reason, may_be_video, player_pages, video_id_in

FFMPEG = module.get_binary_path("ffmpeg")
VIDEO = "e2pctaoc42sp"
SECONDS = 60
LIST = f"/hls2/03/02862/{VIDEO}_h/index-v1-a1.m3u8"


def cut_clip(folder):
    """Un minuto de ruido: pesa más de 1 MB y se hace en un instante."""
    clip = os.path.join(folder, "clip.mp4")
    run = lambda *args: subprocess.run([FFMPEG, "-v", "error", "-y", *args], check=True, stdin=subprocess.DEVNULL)
    run("-f", "lavfi", "-i", f"testsrc2=s=320x180:r=12:d={SECONDS}", "-f", "lavfi", "-i", f"sine=d={SECONDS}",
        "-vf", "noise=alls=22:allf=t", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "350k", "-g", "24", "-c:a", "aac", clip)
    run("-i", clip, "-c", "copy", "-f", "hls", "-hls_time", "2", "-hls_list_size", "0",
        "-hls_segment_filename", os.path.join(folder, "s%d.ts"), os.path.join(folder, "list.m3u8"))


def count_frames(path):
    """Un trozo perdido en medio no cambia la duración que declara el archivo, pero sí sus fotogramas."""
    run = subprocess.run([FFMPEG, "-i", path, "-map", "0:v", "-c", "copy", "-f", "null", "-"],
                         capture_output=True, text=True, errors="ignore", stdin=subprocess.DEVNULL)
    return int(re.findall(r"frame=\s*(\d+)", run.stderr)[-1])


class PickyServer(http.server.ThreadingHTTPServer):
    """Solo acepta la llave `key`, que reparte la página del reproductor."""
    daemon_threads = True

    def __init__(self, folder):
        super().__init__(("127.0.0.1", 0), PickyHandler)
        self.folder, self.key, self.pages, self.asked = folder, "nueva", 0, []
        self.language = None
        self.missing, self.expire_after, self.down_until, self.body = set(), None, 0, None
        self.address = f"http://127.0.0.1:{self.server_port}"


class PickyHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def answer(self, status, body=b""):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        server, parsed = self.server, urlparse(self.path)
        if parsed.path == f"/e/{VIDEO}":
            server.language = self.headers.get("Accept-Language")
            server.pages += 1
            path = "/v/clip.mp4" if server.body == "mp4" else LIST
            return self.answer(200, f'<script>play({{file:"{server.address}{path}?t={server.key}"}})</script>'.encode())
        if time.monotonic() < server.down_until:
            return self.answer(503)
        if server.body == "html":
            return self.answer(200, b"<html>" + b"no hay video " * 100000)
        if parse_qs(parsed.query).get("t") != [server.key]:
            return self.answer(403)
        if server.language and self.headers.get("Accept-Language") != server.language:
            return self.answer(403)
        name = os.path.basename(parsed.path)
        server.asked.append(name)
        if name in server.missing:
            return self.answer(404)
        if server.expire_after and len(server.asked) > server.expire_after:
            server.expire_after, server.key = None, "renovada"
            return self.answer(403)
        if name.endswith(".m3u8"):
            text = open(os.path.join(server.folder, "list.m3u8"), encoding="utf-8").read()
            return self.answer(200, re.sub(r"(s\d+\.ts)", rf"\1?t={server.key}", text).encode())
        with open(os.path.join(server.folder, name), "rb") as file:
            self.answer(200, file.read())


@unittest.skipUnless(FFMPEG, "hace falta ffmpeg")
class DownloadRescueTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.clips = tempfile.mkdtemp()
        cut_clip(cls.clips)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.clips, ignore_errors=True)

    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.server = PickyServer(self.clips)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.events, self.states = [], []

    def download(self, key="nueva", path=LIST, protocol="hls", pause=0.01, lost=0):
        with mock.patch.object(AurionDownloader, "_cleanup_orphaned_temp_dirs"):
            engine = AurionDownloader(None)
        engine._show_task_state = lambda *values: self.states.append(values)
        task = {"id": "task_1", "title": "Demo - Ep 1", "url": f"{self.server.address}{path}?t={key}", "protocol": protocol,
                "pageUrl": self.server.address, "playerUrl": f"{self.server.address}/e/{VIDEO}", "language": "es-ES,es;q=0.6"}
        waits = mock.patch.object(module, "retry_pause", lambda n: pause) if pause is not None else mock.MagicMock()
        with mock.patch.object(module, "is_http_url", lambda url: str(url).startswith("http")), waits, \
                mock.patch.object(module, "record_download_event", lambda name, data: self.events.append((name, data))):
            done = engine._download_single_task(task, self.folder, {"active_mode": "anime", "fmt": "mp4"})
        files = [name for name in os.listdir(self.folder) if name.endswith((".mp4", ".mkv"))]
        if done:
            self.assertEqual(len(files), 1)
            self.assertAlmostEqual(engine._read_media(os.path.join(self.folder, files[0]))["seconds"], SECONDS, delta=2.5)
            frames = count_frames(os.path.join(self.folder, files[0]))
            self.assertEqual(frames, count_frames(os.path.join(self.clips, "clip.mp4")) - lost * 24)
        else:
            self.assertEqual(files, [])
        return done

    def test_a_good_link_is_downloaded_without_asking_for_another(self):
        self.assertTrue(self.download())
        self.assertEqual((self.server.pages, self.events[-1][1]["recovered"]), (0, False))

    def test_the_browser_languages_open_the_original_link(self):
        self.server.language = "es-ES,es;q=0.6"
        self.assertTrue(self.download())
        self.assertEqual(self.server.pages, 0)

    def test_a_rejected_playlist_is_renewed_from_its_player(self):
        self.assertTrue(self.download(key="vieja"))
        self.assertEqual((self.server.pages, self.events[-1][1]["recovered"]), (1, True))

    def test_a_link_that_expires_halfway_goes_on_with_the_new_one(self):
        self.server.expire_after = 14
        self.assertTrue(self.download())
        self.assertEqual(self.server.pages, 1)
        self.assertLess(len(self.server.asked), 60)

    def test_a_rejected_file_is_renewed_too(self):
        self.server.body = "mp4"
        self.assertTrue(self.download(key="vieja", path="/v/clip.mp4", protocol="http"))
        self.assertTrue(self.events[-1][1]["recovered"])

    def test_one_lost_piece_is_forgiven_but_many_are_not(self):
        self.server.missing = {"s7.ts"}
        self.assertTrue(self.download(lost=1))
        os.remove(os.path.join(self.folder, os.listdir(self.folder)[0]))
        self.server.missing = {f"s{n}.ts" for n in range(5, 15)}
        self.assertFalse(self.download())
        self.assertEqual((self.events[-1][0], self.states[-1][3]), ("failed", "Error"))
        self.assertIn(self.states[-1][4], ("incomplete", "missing"))

    def test_a_server_that_goes_down_for_a_moment_is_waited_for(self):
        self.server.down_until = time.monotonic() + 4
        self.assertTrue(self.download(pause=None))

    def test_a_page_instead_of_a_video_is_not_saved(self):
        self.server.body = "html"
        for path, protocol in ((LIST, "hls"), ("/v/clip.mp4", "http")):
            self.assertFalse(self.download(path=path, protocol=protocol))
            self.assertEqual(self.states[-1][4], "not_a_video", protocol)

    def test_a_dead_link_says_so(self):
        self.server.key = "otra"
        with mock.patch.object(AurionDownloader, "_refresh_direct_link", return_value=None):
            self.assertFalse(self.download())
        self.assertEqual(self.states[-1][4], "missing")


class StreamLinkTests(unittest.TestCase):
    def test_the_video_keeps_its_name_between_the_link_and_its_page(self):
        cases = {
            f"https://a.tnmr.org{LIST}?t=1": VIDEO,
            "https://a.cdn.com/engine/hls2/01/10521/wlmemcw29v2w_,n,.urlset/master.m3u8?t=1": "wlmemcw29v2w",
            "https://streamtape.com/get_video?id=AbC123&expires=1": "AbC123",
            "https://abc.mxcontent.net/v2/366mg.mp4?s=1": "366mg",
            "https://cdn.example/hls/master.m3u8": None,
        }
        for url, expected in cases.items():
            self.assertEqual(video_id_in(url), expected, url)

    def test_the_player_seen_by_the_browser_goes_first(self):
        link = f"https://a.tnmr.org{LIST}"
        self.assertEqual(player_pages(link, "https://luplaylu.com"), [f"https://luplaylu.com/e/{VIDEO}"])
        self.assertEqual(
            player_pages(link, "https://luplaylu.com", "https://luplaylu.com/e/otro?x=1"),
            ["https://luplaylu.com/e/otro?x=1", f"https://luplaylu.com/e/{VIDEO}"],
        )
        self.assertEqual(player_pages("https://cdn.example/a.mp4", "https://animeflv.net/ver/demo-1"), [])

    def test_another_video_is_never_downloaded_instead(self):
        engine = object.__new__(AurionDownloader)
        link = f"https://a.tnmr.org{LIST}?t=1"
        for fresh, expected in ((link.replace("t=1", "t=2"), True), (link.replace(VIDEO, "x" * 12), False), ("", False)):
            with mock.patch.object(engine, "_resolve_embed_to_direct_stream", return_value=fresh):
                self.assertEqual(bool(engine._refresh_direct_link(link, "https://luplaylu.com", "UA")), expected, fresh)

    def test_reasons(self):
        cases = {"HTTP Error 403: Forbidden": "missing", "<urlopen error timed out>": "offline", "HTTP Error 503": "offline",
                 "[Errno 28] No space left on device": "no_space", "Unsupported URL: x": "not_a_video", "vaya": "unknown"}
        for text, expected in cases.items():
            self.assertEqual(failure_reason(Exception(text)), expected, text)
        self.assertEqual(failure_reason(DownloadFailure("incomplete")), "incomplete")

    def test_what_cannot_be_a_video_is_refused(self):
        for path in ("a/seg-1.ts", "subs.vtt", "poster.jpg", "track.aac"):
            self.assertFalse(may_be_video(f"https://cdn.example/{path}?t=1"), path)
        self.assertFalse(may_be_video("https://test-videos.co.uk/a.mp4"))
        for path in ("master.m3u8", "ep.mp4", "play/9f8a", "e/abc"):
            self.assertTrue(may_be_video(f"https://cdn.example/{path}"), path)


if __name__ == "__main__":
    unittest.main()
