import base64
import codecs
import hashlib
import http.server
import json
import os
import re
import tempfile
import threading
import time
import unittest
from unittest import mock

from core import range_downloader
from core.download_profiles import build_download_profile
from core.downloader import AurionDownloader, _reject_decoy, decode_voe_source, is_decoy_video_url
from core.range_downloader import RangeDownloadCancelled, RangeDownloadError, download_in_ranges

CONTENT = hashlib.sha256(b"aurion").digest() * 20000
DECOY = "https://test-videos.co.uk/vids/bigbuckbunny/mp4/av1/1080/Big_Buck_Bunny_1080_10s_5MB.mp4"


class RangeHandler(http.server.BaseHTTPRequestHandler):
    mode = "ok"
    requests = []
    lock = threading.Lock()

    def log_message(self, *_args):
        pass

    def do_GET(self):
        start, end = map(int, re.match(r"bytes=(\d+)-(\d+)", self.headers["Range"]).groups())
        with self.lock:
            self.requests.append((start, end))
            count = len(self.requests)
        if self.mode == "sin-trozos":
            self.send_response(200)
            self.send_header("Content-Length", str(len(CONTENT)))
            self.end_headers()
            return
        if self.mode == "sesion" and self.path == "/video.mp4" and count > 3:
            self.send_error(403)
            return
        if self.mode == "caducado" and start > 0:
            self.send_error(403)
            return
        if self.mode == "saturado" and count % 3 == 0:
            self.send_error(503)
            return
        end = min(end, len(CONTENT) - 1)
        body = CONTENT[start:end + 1]
        self.send_response(206)
        self.send_header("Content-Range", f"bytes {start}-{end}/{len(CONTENT)}")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.mode == "corta" and len(body) > 1000:
            body = body[:len(body) // 2]
        if self.mode == "lento":
            time.sleep(0.2)
        try:
            self.wfile.write(body)
        except OSError:
            pass


class RangeDownloaderTests(unittest.TestCase):
    def setUp(self):
        RangeHandler.mode = "ok"
        RangeHandler.requests = []
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RangeHandler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.folder = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.folder.name, "video.mp4")
        self.url = f"http://127.0.0.1:{self.server.server_port}/video.mp4"
        # is_http_url rechaza a propósito las direcciones locales.
        for patcher in (
            mock.patch.object(range_downloader, "is_http_url", return_value=True),
            mock.patch.object(range_downloader, "RETRY_BASE_SECONDS", 0.005),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(self.folder.cleanup)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def download(self, mode, **options):
        RangeHandler.mode = mode
        return download_in_ranges(self.url, {}, self.path, chunk_size=50000, timeout=5, **options)

    def assert_exact_file(self):
        with open(self.path, "rb") as video:
            self.assertEqual(hashlib.sha256(video.read()).digest(), hashlib.sha256(CONTENT).digest())

    def test_file_is_identical_and_every_range_is_requested_once(self):
        progress = []
        size = self.download("ok", on_progress=lambda *values: progress.append(values))
        self.assertEqual(size, len(CONTENT))
        self.assert_exact_file()
        self.assertEqual(len(RangeHandler.requests), len(set(RangeHandler.requests)))
        self.assertEqual(progress[-1][:2], (len(CONTENT), len(CONTENT)))

    def test_dead_session_is_renewed_and_the_download_goes_on(self):
        denied = []

        def renew(url):
            denied.append(url)
            return self.url + "?nueva"

        self.assertEqual(self.download("sesion", connections=4, renew=renew), len(CONTENT))
        self.assert_exact_file()
        self.assertEqual(denied, [self.url])

    def test_session_that_never_recovers_fails_instead_of_looping(self):
        with self.assertRaises(RangeDownloadError):
            self.download("caducado", renew=lambda url: url + "?otra")
        with self.assertRaises(RangeDownloadError):
            self.download("caducado", renew=lambda url: None)

    def test_only_the_requested_part_is_saved(self):
        progress = []
        size = self.download("ok", span=(70001, 260000), on_progress=lambda *values: progress.append(values))
        self.assertEqual(size, 190000)
        with open(self.path, "rb") as part:
            self.assertEqual(part.read(), CONTENT[70001:260001])
        self.assertEqual(progress[-1][:2], (190000, 190000))
        self.assertEqual(min(RangeHandler.requests)[0], 70001)
        self.assertEqual(max(end for _, end in RangeHandler.requests), 260000)

    def test_cut_connections_and_busy_servers_are_retried(self):
        for mode in ("corta", "saturado"):
            with self.subTest(mode=mode):
                self.download(mode)
                self.assert_exact_file()

    def test_speed_limit_is_shared_by_all_connections(self):
        started = time.monotonic()
        with mock.patch.object(range_downloader, "BLOCK_SIZE", 16 * 1024):
            self.download("ok", rate_limit=len(CONTENT))
        self.assert_exact_file()
        self.assertGreater(time.monotonic() - started, 0.8)

    def test_unusable_servers_are_reported(self):
        for mode in ("sin-trozos", "caducado"):
            with self.subTest(mode=mode), self.assertRaises(RangeDownloadError):
                self.download(mode)

    def test_cancelling_stops_the_download(self):
        started = time.monotonic()
        with self.assertRaises(RangeDownloadCancelled):
            self.download("lento", connections=1, is_cancelled=lambda: time.monotonic() - started > 0.5)
        self.assertLess(time.monotonic() - started, 2)


class LimitedHandler(http.server.BaseHTTPRequestHandler):
    """Como Mp4upload: poca velocidad por conexión, un tope de conexiones y enlaces que caducan."""
    allowed, dead, slow_after = 3, set(), None
    open_now = peak = refused = accepted = 0
    expires_after = None  # conexiones que admite /v1 antes de caducar
    asked, refuse_at = 0, set()  # peticiones que rechaza sin más, por su número
    lock = threading.Lock()

    def log_message(self, *_args):
        pass

    def do_GET(self):
        cls = type(self)
        start, end = map(int, re.match(r"bytes=(\d+)-(\d+)", self.headers["Range"]).groups())
        with cls.lock:
            if cls.expires_after is not None and cls.accepted >= cls.expires_after:
                cls.dead = {"/v1"}
            cls.asked += 1
            is_refused = cls.open_now >= cls.allowed or cls.asked in cls.refuse_at
            cls.refused += is_refused
            if self.path in cls.dead or is_refused:
                status = 404 if self.path in cls.dead else 403
            else:
                status = 206
                cls.open_now += 1
                cls.accepted += 1
                cls.peak = max(cls.peak, cls.open_now)
        if status != 206:
            self.send_error(status)
            return
        try:
            end = min(end, len(CONTENT) - 1)
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(CONTENT)}")
            self.send_header("Content-Length", str(end - start + 1))
            self.end_headers()
            crawls = cls.slow_after is not None and start == cls.slow_after
            for at in range(start, end + 1, 4096):
                self.wfile.write(CONTENT[at:min(at + 4096, end + 1)])
                time.sleep(0.2 if crawls else 0.004)
        except OSError:
            pass
        finally:
            with cls.lock:
                cls.open_now -= 1


class SteadyPiecesTests(unittest.TestCase):
    def setUp(self):
        LimitedHandler.allowed, LimitedHandler.dead, LimitedHandler.slow_after = 3, set(), None
        LimitedHandler.open_now = LimitedHandler.peak = LimitedHandler.refused = LimitedHandler.accepted = 0
        LimitedHandler.expires_after = None
        LimitedHandler.asked, LimitedHandler.refuse_at = 0, set()
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), LimitedHandler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.folder = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.folder.name, "video.mp4")
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        for name, value in {
            "is_http_url": lambda _url: True, "RETRY_BASE_SECONDS": 0.005, "BLOCK_SIZE": 4096,
            "MIN_PIECE": 16384, "REFUSED_PAUSE": 0.1,
        }.items():
            patcher = mock.patch.object(range_downloader, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(self.folder.cleanup)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def download(self, **options):
        size = download_in_ranges(
            self.base + "/v1", {}, self.path, chunk_size=65536, timeout=5, piece_seconds=0.1, **options
        )
        with open(self.path, "rb") as video:
            self.assertEqual(hashlib.sha256(video.read()).digest(), hashlib.sha256(CONTENT).digest())
        self.assertEqual(size, len(CONTENT))

    def test_connections_the_server_does_not_want_step_aside(self):
        self.download(connections=6)
        self.assertGreater(LimitedHandler.refused, 0)
        self.assertLessEqual(LimitedHandler.refused, 9 + 6)
        self.assertEqual(LimitedHandler.peak, 3)

    def test_a_link_that_expires_halfway_is_renewed_and_nothing_is_lost(self):
        denied = []

        def renew(url):
            denied.append(url)
            return self.base + "/v2"

        LimitedHandler.allowed = 8
        LimitedHandler.expires_after = 5
        self.download(connections=4, renew=renew)
        self.assertEqual(denied, [self.base + "/v1"])

    def test_a_link_already_dead_is_renewed_before_starting(self):
        LimitedHandler.dead.add("/v1")
        self.download(connections=2, renew=lambda _url: self.base + "/v2")

    def test_without_a_new_link_it_fails_instead_of_waiting(self):
        LimitedHandler.expires_after = 4
        started = time.monotonic()
        with self.assertRaises(RangeDownloadError):
            self.download(connections=3, renew=lambda _url: None)
        self.assertLess(time.monotonic() - started, 5)

    def test_the_only_one_left_insists_before_giving_up(self):
        """El servidor tarda un instante en olvidar las conexiones que acaban de cerrarse."""
        LimitedHandler.allowed = 9
        LimitedHandler.refuse_at = {3, 4}
        self.download(connections=1)
        LimitedHandler.asked, LimitedHandler.refuse_at = 0, {3, 4, 5}
        with self.assertRaises(RangeDownloadError):
            self.download(connections=1)

    def test_one_slow_connection_does_not_hold_the_end(self):
        LimitedHandler.slow_after = 65536  # sola tardaría más de 3 segundos
        started = time.monotonic()
        self.download(connections=3)
        self.assertLess(time.monotonic() - started, 2)


class ShortRangeIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.downloader = object.__new__(AurionDownloader)
        self.downloader.lock = threading.Lock()
        self.downloader.cancelled_tasks = set()
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.path = os.path.join(self.folder.name, "video.mp4")

    def run_with(self, fake):
        with mock.patch("core.downloader.download_in_ranges", side_effect=fake):
            return self.downloader._download_short_ranges(
                "https://a.example/v.mp4", {}, self.path, "t1", 4, lambda _status: None
            )

    def test_failure_leaves_nothing_behind_for_aria2(self):
        def fail(_url, _headers, output, **_options):
            with open(output, "wb") as partial:
                partial.write(b"x")
            raise RangeDownloadError("no")

        self.assertFalse(self.run_with(fail))
        self.assertEqual(os.listdir(self.folder.name), [])

    def test_cancellation_is_not_retried_with_aria2(self):
        with self.assertRaisesRegex(Exception, "TASK_CANCELLED_BY_USER"):
            self.run_with(lambda *_args, **_options: (_ for _ in ()).throw(RangeDownloadCancelled()))

    def test_only_measured_hosts_use_short_ranges(self):
        for host, expected in {
            "1.tapecontent.net": True, "a.mxcontent.net": True,
            "s242.vidcache.net": False, "a3.mp4upload.com": True,
        }.items():
            profile = build_download_profile(f"https://{host}/v.mp4", has_aria2=True)
            self.assertEqual(profile.short_ranges, expected, host)


def voe_page(source):
    inner = base64.b64encode(json.dumps({"source": source}).encode()).decode()[::-1]
    outer = base64.b64encode("".join(chr(ord(char) + 3) for char in inner).encode("latin-1")).decode()
    packed = codecs.encode(outer[:5] + "@$" + outer[5:9] + "#&" + outer[9:], "rot13")
    return (
        f"<script>var source='{DECOY}';</script>"
        f'<script type="application/json">{json.dumps([packed])}</script>'
    )


class ResolverTests(unittest.TestCase):
    def resolve(self, url, html):
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.geturl.return_value = url
        response.read.return_value = html.encode()
        with mock.patch("core.downloader.urllib.request.urlopen", return_value=response):
            return object.__new__(AurionDownloader)._resolve_embed_to_direct_stream(url)

    def test_voe_returns_the_episode_and_never_the_decoy(self):
        episode = "https://cdn.example/hls/master.m3u8?t=1"
        page = "https://voe.sx/e/abc"
        self.assertEqual(self.resolve(page, voe_page(episode)), episode)
        self.assertEqual(self.resolve(page, voe_page(DECOY)), page)
        self.assertEqual(self.resolve(page, f"<script>var source='{DECOY}';</script>"), page)

    def test_broken_voe_data_is_ignored(self):
        for packed in ("nada", "[]", "[1]", '["%%%"]', '{"a":1}'):
            html = f'<script type="application/json">{packed}</script>'
            self.assertEqual(decode_voe_source(html), "")

    def test_decoys_are_rejected_before_downloading(self):
        self.assertTrue(_reject_decoy({"url": DECOY}))
        self.assertIsNone(_reject_decoy({"url": "https://cdn.example/v.mp4"}))
        self.assertFalse(is_decoy_video_url("https://nottest-videos.co.uk/v.mp4"))

    def test_streamtape_applies_every_cut(self):
        html = (
            "document.getElementById('robotlink').innerHTML = '//streamtape.com/ge'+ "
            "('xcdt_video?id=a&token=b').substring(2).substring(1);"
        )
        self.assertEqual(
            self.resolve("https://streamtape.com/e/a", html),
            "https://streamtape.com/get_video?id=a&token=b&stream=1",
        )


if __name__ == "__main__":
    unittest.main()
