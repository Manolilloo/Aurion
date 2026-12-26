"""El mismo episodio desde varios reproductores: cuál va primero, cuándo se cambia y qué no vale."""
import html
import http.server
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from unittest import mock
from urllib.parse import urlparse

from core import downloader as module
from core import mirrors
from core.downloader import AurionDownloader
from core.mirrors import SLOW, Trial, best_first, known_players, plan_sources
from core.stream_links import DownloadFailure, find_mp4_index

VOE = "https://voe.sx/e/f4kgb9d3ks3k"
MEGA = "https://mega.nz/embed/QvVFWRSC#6-z3GUwXgq1JD7qlx-E0X22"
MIX = "https://mixdrop.is/e/0vk68eqefkxrx6z"
MP4 = "https://www.mp4upload.com/embed-vx1hi9qggcr9.html"
FFMPEG = module.get_binary_path("ffmpeg")


def names(url, player="", *others):
    task = {"id": "t", "url": url, "playerUrl": player, "pageUrl": player, "mirrors": known_players(list(others))}
    return [source["name"] for source in plan_sources(task)]


class PlanTests(unittest.TestCase):
    def test_the_own_player_of_jkanime_is_one_more_and_goes_first(self):
        own = "https://jkanime.net/jkplayer/um?e=cHJvWi9YNkswZzZQbmNj%3D%3D"
        self.assertEqual([one["name"] for one in known_players([VOE, own, MEGA])], ["VOE", "JKAnime", "Mega"])
        self.assertEqual(names(own, own, VOE, own, MEGA), ["JKAnime", "Mega", "VOE"])
        self.assertEqual(known_players(["https://jkanime.net/one-piece/1/", "https://jkanime.net/jkplayer/c1?u=abcdefghijkl"]), [])
        # Abierto en el navegador llega el vídeo suelto: sigue siendo el mismo
        self.assertEqual(names("https://nika.playmudos.com/abc.m3u8?st=1&e=2", own, own, MEGA), ["JKAnime", "Mega"])

    def test_the_own_player_of_jkanime_gives_its_link(self):
        own = "https://jkanime.net/jkplayer/um?e=cHJvWi9YNkswZzZQbmNj"
        page = b"<script>url: 'https://nika.playmudos.com/abc.m3u8?st=1hI_Q&e=1798301123',</script>"
        manager = AurionDownloader(mock.Mock())
        with mock.patch.object(module.urllib.request, "urlopen", return_value=io.BytesIO(page)):
            self.assertEqual(manager._resolve_embed_to_direct_stream(own), "https://nika.playmudos.com/abc.m3u8?st=1hI_Q&e=1798301123")

    def test_ok_ru_gives_its_link_and_says_when_the_video_is_gone(self):
        player, link = "https://ok.ru/videoembed/6169809783327", "https://vd296.okcdn.ru/video.m3u8?cmd=videoPlayerCdn&expires=1"
        self.assertEqual(known_players([player, "https://ok.ru/profile/6169809783327"]), [{"name": "OK.ru", "url": player}])
        self.assertEqual(names(link, player, player, MEGA), ["Mega", "OK.ru"])
        manager = AurionDownloader(mock.Mock())
        metadata = {"hlsManifestUrl": link, "movie": {"title": "Uno"}}
        for written in (metadata, json.dumps(metadata)):     # de las dos formas la manda
            page = f'<div data-options="{html.escape(json.dumps({"flashvars": {"metadata": written}}))}"></div>'
            with mock.patch.object(module.urllib.request, "urlopen", return_value=io.BytesIO(page.encode())):
                self.assertEqual(manager._resolve_embed_to_direct_stream(player), link)
        for page in (b'<div class="vp_video_stub_txt"></div>', b'<div data-options="{&quot;flashvars&quot;:{}}">'):
            with mock.patch.object(module.urllib.request, "urlopen", return_value=io.BytesIO(page)):
                self.assertEqual(manager._resolve_embed_to_direct_stream(player), player)

    def test_a_server_that_asks_for_calm_gets_it(self):
        own = "https://jkanime.net/jkplayer/um?e=cHJvWi9YNkswZzZQbmNj"
        video = "https://nika.playmudos.com/abc.m3u8?st=1"
        manager = AurionDownloader(mock.Mock())
        manager._pace = mock.Mock()
        busy = module.urllib.error.HTTPError(own, 429, "Too Many Requests", {"Retry-After": "848"}, None)
        with mock.patch.object(module.urllib.request, "urlopen", side_effect=[busy, io.BytesIO(f"'{video}'".encode())]):
            self.assertEqual(manager._resolve_embed_to_direct_stream(own), video)
        manager._pace.rest.assert_called_once_with(own, 848)
        # Ya se sabe el enlace: no se vuelve a preguntar
        with mock.patch.object(module.urllib.request, "urlopen", side_effect=AssertionError):
            self.assertEqual(manager._resolve_embed_to_direct_stream(own), video)
        # Lo mismo al bajar la lista; y otro fallo no se repite
        for errors, tries, works in (([429], 2, True), ([429] * 9, manager.PACED_TRIES, False), ([404], 1, False)):
            answers = [Exception(f"HTTP Error {code}") for code in errors] + [{"id": "x"}]
            with mock.patch.object(module.yt_dlp, "YoutubeDL") as tool:
                extract = tool.return_value.__enter__.return_value.extract_info
                extract.side_effect = answers
                if works:
                    self.assertEqual(manager._extract_with_yt_dlp({}, video, "t"), {"id": "x"})
                else:
                    with self.assertRaises(Exception):
                        manager._extract_with_yt_dlp({}, video, "t")
                self.assertEqual(extract.call_count, tries)

    def test_only_players_that_aurion_opens_by_itself(self):
        found = known_players([
            "https://mediafire.com/file/m3pdk2ls4zzqwkv/", MEGA, "https://hgcloud.to/e/ezjdu2r0wrzv", VOE,
            "https://voe.sx.evil.example/e/f4kgb9d3ks3k", "https://bysekoze.com/e/ga51zyadsmzi/", MIX, MP4,
            "file:///C:/x", "https://voe.sx/", None, 7,
        ])
        self.assertEqual([one["name"] for one in found], ["Mega", "VOE", "MixDrop", "Mp4upload"])
        for host in ("lplaygo.com", "luplaylu.com", "lulustream.com"):
            self.assertEqual(known_players([f"https://{host}/e/f4rmurgfoymz"])[0]["name"], "LuluStream", host)
        self.assertEqual(known_players(["https://lplaygo.com.evil.example/e/f4rmurgfoymz"]), [])
        self.assertEqual(known_players("https://voe.sx/e/f4kgb9d3ks3k"), [])

    def test_the_download_page_of_mp4upload_becomes_its_player(self):
        self.assertEqual(known_players(["https://www.mp4upload.com/m3zkrmwgfujh"])[0]["url"], "https://www.mp4upload.com/embed-m3zkrmwgfujh.html")

    def test_fastest_first_and_mp4upload_last(self):
        self.assertEqual(names("https://a4.mp4upload.com:183/d/x/video.mp4", MP4, MP4, MIX, MEGA, VOE), ["Mega", "VOE", "MixDrop", "Mp4upload"])

    def test_a_player_opened_by_the_user_that_is_not_slow_goes_first(self):
        self.assertEqual(names("https://cdn.example/v/index.m3u8", "https://hgcloud.to/e/ezjdu2r0wrzv", VOE, MP4), ["Streamwish", "VOE", "Mp4upload"])
        self.assertEqual(names("https://x.cdn.example/file", "https://dsvplay.com/e/q0ybup6paw4k", VOE), ["VOE", "Doodstream"])

    def test_the_opened_one_is_not_repeated_even_if_voe_uses_another_domain(self):
        self.assertEqual(names("https://cdn.random.example/engine/hls2/x/master.m3u8", "https://jilliandescribe.example/e/f4kgb9d3ks3k", VOE, MP4), ["VOE", "Mp4upload"])
        self.assertEqual(names("https://a4.mp4upload.com/d/x/video.mp4", MP4, MP4), ["Mp4upload"])

    def test_each_source_carries_its_own_address(self):
        task = {"id": "t", "title": "A - Ep 1", "url": "https://a4.mp4upload.com/d/x/video.mp4", "protocol": "http", "mirrors": known_players([VOE, MP4])}
        first, last = plan_sources(task)
        self.assertEqual((first["task"]["url"], first["task"]["playerUrl"], first["task"]["title"], first["is_opened"]), (VOE, VOE, "A - Ep 1", False))
        self.assertEqual((last["task"]["url"], last["task"]["playerUrl"], last["is_opened"]), (task["url"], MP4, True))

    def test_a_task_without_a_list_stays_the_same(self):
        self.assertEqual(len(plan_sources({"id": "t", "url": VOE})), 1)
        self.assertEqual(len(plan_sources({"id": "t", "url": "https://x.example/a.mp4", "mirrors": "nada"})), 1)


class BestQualityTests(unittest.TestCase):
    ORDER = ("Mega", "VOE", "VOE 2", "MixDrop", "Mp4upload")

    def sort(self, **found):
        sources = [{"name": name} for name in self.ORDER if name.replace(" ", "_") in found]
        media = {name.replace("_", " "): {"height": one[0], "seconds": one[1]} if one else None for name, one in found.items()}
        ordered, seconds = best_first(sources, media)
        return [one["name"] for one in ordered], [one["tier"] for one in ordered], seconds

    def test_quality_first_and_then_the_fastest(self):
        names_now, tiers, _ = self.sort(Mega=(720, 1440), VOE=(1080, 1440), MixDrop=(1080, 1441), Mp4upload=(1080, 1440))
        self.assertEqual(names_now, ["VOE", "MixDrop", "Mp4upload", "Mega"])
        self.assertEqual(tiers, [0, 0, 0, 1])

    def test_the_slowest_wins_if_it_is_the_only_one_with_the_best(self):
        self.assertEqual(self.sort(VOE=(720, 1440), Mp4upload=(1080, 1440))[0], ["Mp4upload", "VOE"])

    def test_a_few_lines_less_is_the_same_quality(self):
        self.assertEqual(self.sort(Mega=(1072, 1440), Mp4upload=(1080, 1440))[1], [0, 0])

    def test_unknown_goes_behind_and_another_video_last(self):
        names_now, tiers, seconds = self.sort(Mega=None, VOE=(2160, 60), VOE_2=(720, 1440), Mp4upload=(480, 1438))
        self.assertEqual(names_now, ["VOE 2", "Mp4upload", "Mega", "VOE"])
        self.assertEqual(tiers, [0, 1, 98, 99])
        self.assertAlmostEqual(seconds, 1440, delta=3)

    def test_one_alone_does_not_say_how_long_it_is(self):
        self.assertEqual(self.sort(VOE=(720, 1440), Mega=None)[2], 0)
        self.assertEqual(self.sort(VOE=(720, 1440), Mp4upload=(1080, 700))[2], 0)
        self.assertEqual(self.sort(Mega=None, VOE=None)[0], ["Mega", "VOE"])

    def test_two_copies_in_the_same_player(self):
        other = "https://voe.sx/e/zzzzb9d3ks3k"
        self.assertEqual([one["name"] for one in known_players([VOE, other, VOE])], ["VOE"])
        self.assertEqual([one["name"] for one in known_players([VOE, other, VOE], 2)], ["VOE", "VOE 2"])
        task = {"id": "t", "url": VOE, "best": True, "mirrors": known_players([VOE, other, MP4, MEGA], 2)}
        self.assertEqual([one["name"] for one in plan_sources(task)], ["Mega", "VOE", "VOE 2", "Mp4upload"])

    def test_the_old_way_of_writing_a_mega_link_is_the_same_video(self):
        old = "https://mega.nz/embed/#!QvVFWRSC!6-z3GUwXgq1JD7qlx-E0X22"
        self.assertEqual(len(known_players([MEGA, old], 2)), 1)

    def test_where_the_index_of_an_mp4_is(self):
        box = lambda kind, size: size.to_bytes(4, "big") + kind + bytes(24)
        head = box(b"ftyp", 32)
        self.assertEqual(find_mp4_index(head + box(b"moov", 5000), 9_000_000), (32, 5000, 32))
        self.assertEqual(find_mp4_index(head + box(b"mdat", 8_000_000), 8_004_000), (8_000_032, 3968, 32))
        large = head + (1).to_bytes(4, "big") + b"mdat" + (5_000_000_000).to_bytes(8, "big") + bytes(16)
        self.assertEqual(find_mp4_index(large, 5_000_100_000), (5_000_000_032, 99968, 32))
        for wrong in (b"", bytes(64), b"\x1aE\xdf\xa3" + bytes(60), head + box(b"mdat", 8_000_000)[:32] + bytes(8)):
            self.assertIsNone(find_mp4_index(wrong, 8_000_032))
        self.assertIsNone(find_mp4_index(head + box(b"mdat", 100), 900_000_000), "no se baja medio vídeo para mirarlo")


class TrialTests(unittest.TestCase):
    def check(self, height, seconds, expected):
        Trial(reference=lambda: expected).check({"height": height, "seconds": seconds})

    def test_never_another_video_nor_less_quality(self):
        expected = {"height": 1080, "seconds": 1545}
        self.check(1080, 1545.1, expected)
        self.check(1072, 1560, expected)
        self.check(2160, 1545, expected)
        self.check(720, 1545, {"height": 0, "seconds": 1545})
        self.check(720, 60, None)
        for height, seconds in ((720, 1545), (1080, 1420), (1080, 2900)):
            with self.assertRaises(DownloadFailure) as caught:
                self.check(height, seconds, expected)
            self.assertEqual(caught.exception.reason, mirrors.DIFFERENT)

    def slow(self, speed, total, **options):
        now = [0]
        trial = Trial(can_be_slow=True, clock=lambda: now[0], **options)
        for second in range(0, 30):
            now[0] = second
            trial.watch(second * speed, total)

    def test_slow_only_if_much_is_left(self):
        mb = 1024 * 1024
        with self.assertRaises(DownloadFailure) as caught:
            self.slow(1 * mb, 500 * mb)
        self.assertEqual(caught.exception.reason, SLOW)
        self.slow(4 * mb, 5000 * mb)
        self.slow(1 * mb, 60 * mb)

    def test_the_last_one_is_never_too_slow(self):
        Trial().watch(1, 10 ** 12)


class Clips(http.server.ThreadingHTTPServer):
    """Sirve /<nombre>/video.mp4; los nombres de `dead` contestan 404."""
    daemon_threads = True

    def __init__(self, folder):
        super().__init__(("127.0.0.1", 0), ClipHandler)
        self.folder, self.dead, self.asked, self.pace = folder, set(), [], {}


class ClipHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        server, name = self.server, urlparse(self.path).path.split("/")[1]
        server.asked.append(name)
        path = os.path.join(server.folder, f"{name}.mp4")
        if name in server.dead or not os.path.isfile(path):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            return self.end_headers()
        size = os.path.getsize(path)
        span = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range") or "")
        start, end = (int(span[1]), min(int(span[2] or size - 1), size - 1)) if span else (0, size - 1)
        self.send_response(206 if span else 200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if span:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(path, "rb") as clip:
            clip.seek(start)
            left = end - start + 1
            try:
                while left > 0:
                    data = clip.read(min(65536, left))
                    self.wfile.write(data)
                    left -= len(data)
                    time.sleep(server.pace.get(name, 0))
            except OSError:
                pass


@unittest.skipUnless(FFMPEG, "Hace falta ffmpeg")
class RealTransferTests(unittest.TestCase):
    """Descargas de verdad: cada reproductor es una carpeta del servidor local."""

    @classmethod
    def setUpClass(cls):
        cls.clips = tempfile.mkdtemp(prefix="aurion-mirrors-")
        for name, size, seconds in (("good", "640x360", 40), ("small", "320x180", 40), ("short", "640x360", 20)):
            subprocess.run([
                FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=s={size}:r=12:d={seconds}", "-vf", "noise=alls=30:allf=t",
                "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "900k", "-minrate", "900k", "-maxrate", "900k", "-bufsize", "900k",
                "-movflags", "+faststart", os.path.join(cls.clips, f"{name}.mp4"),
            ], check=True, stdin=subprocess.DEVNULL)
        shutil.copy(os.path.join(cls.clips, "good.mp4"), os.path.join(cls.clips, "opened.mp4"))
        cls.server = Clips(cls.clips)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        shutil.rmtree(cls.clips, ignore_errors=True)

    def setUp(self):
        self.server.dead, self.server.asked, self.server.pace = set(), [], {}
        self.out = tempfile.mkdtemp(prefix="aurion-out-")
        self.addCleanup(shutil.rmtree, self.out, True)
        bridge = mock.MagicMock()
        self.said = []
        bridge._window.evaluate_js.side_effect = self.said.append
        with mock.patch.object(AurionDownloader, "_cleanup_orphaned_temp_dirs"):
            self.downloader = AurionDownloader(bridge)
        self.db = bridge.db
        # El servidor de prueba es local, que Aurion no admite
        for patch in (mock.patch.object(module, "is_http_url", lambda url: str(url).startswith("http")), mock.patch.object(module, "record_download_event"), mock.patch.object(module, "retry_pause", lambda _n: 0.01), mock.patch.object(module, "LAST_CHANCE_REST", 0)):
            patch.start()
            self.addCleanup(patch.stop)

    def address(self, name):
        return f"http://127.0.0.1:{self.server.server_port}/{name}/video.mp4"

    def run_with(self, *order):
        """`order`: nombres de carpeta. «opened» es el que el usuario abrió."""
        task = {"id": "task_1", "title": "Serie - Ep 1", "url": self.address("opened"), "protocol": "http"}
        plan = [{"name": name, "is_opened": name == "opened", "task": {**task, "url": self.address(name)}} for name in order]
        with mock.patch.object(module, "plan_sources", lambda _task: plan):
            return self.downloader._download_single_task(task, self.out, {"active_mode": "anime", "fmt": "mp4", "season_num": 1})

    def used(self):
        return [re.search(r'"task_1", "(\w+)"', line)[1] for line in self.said if "updateTaskSource(" in line]

    def saved(self):
        files = os.listdir(self.out)
        self.assertEqual(len(files), 1, files)
        return self.downloader._read_media(os.path.join(self.out, files[0]))

    def test_the_first_one_is_enough_when_it_works(self):
        self.assertTrue(self.run_with("good", "opened"))
        self.assertEqual(self.used(), ["good"])
        self.assertEqual(self.saved()["height"], 360)

    def run_best(self, *order):
        task = {"id": "task_1", "title": "Serie - Ep 1", "url": self.address(order[0]), "protocol": "http", "best": True}
        plan = [{"name": name, "is_opened": False, "task": {**task, "url": self.address(name)}} for name in order]
        with mock.patch.object(module, "plan_sources", lambda _task: plan):
            return self.downloader._download_single_task(task, self.out, {"active_mode": "anime", "fmt": "mp4", "season_num": 1})

    def test_the_best_quality_is_downloaded_even_if_it_is_the_last(self):
        self.server.dead = {"dead"}
        self.assertTrue(self.run_best("dead", "small", "short", "good"))
        self.assertEqual(self.used(), ["good"])
        self.assertEqual(self.saved()["height"], 360)
        order = next(line for line in self.said if "updateTaskSources" in line)
        self.assertIn('["good", "small", "dead", "short"]', order)
        self.assertTrue([line for line in self.said if "Comparando calidades" in line])

    def test_if_the_best_dies_the_next_quality_is_kept(self):
        real = self.downloader._best_quality_first

        def then_dies(*args):
            result = real(*args)
            self.server.dead = {"good"}
            return result

        with mock.patch.object(self.downloader, "_best_quality_first", then_dies):
            self.assertTrue(self.run_best("small", "good"))
        self.assertEqual(self.used(), ["good", "small"])
        self.assertEqual(self.saved()["height"], 180)

    def test_a_slow_one_is_not_left_for_less_quality(self):
        self.server.pace = {"good": 0.06}
        self.downloader.has_aria2 = False
        with mock.patch.object(Trial, "WARM_UP", 1), mock.patch.object(Trial, "WORTH_WAITING", 1):
            self.assertTrue(self.run_best("small", "good"))
        self.assertEqual(self.used(), ["good"])

    def test_cancelling_while_comparing(self):
        self.downloader.cancelled_tasks.add("task_1")
        self.assertIsNone(self.downloader._measure_player("task_1", {"id": "task_1", "url": self.address("good")}))
        self.assertEqual(self.server.asked, [])

    def test_a_dead_player_hands_over_without_showing_an_error(self):
        self.server.dead = {"good"}
        began = time.monotonic()
        self.assertTrue(self.run_with("good", "opened"))
        self.assertEqual(self.used(), ["good", "opened"])
        self.assertLess(time.monotonic() - began, 12)
        self.assertFalse([line for line in self.said if '"Error"' in line])
        self.assertIn('["good"]', next(line for line in self.said if '"opened"' in line))

    def test_the_last_one_gets_another_chance_after_a_rest(self):
        """Mp4upload rechaza un rato y luego vuelve: antes de rendirse se le da un respiro."""
        self.server.dead = {"good", "opened"}

        def comes_back(_self, _task_id):
            self.server.dead = {"good"}

        with mock.patch.object(self.downloader, "_wait_for_server"), mock.patch.object(AurionDownloader, "_rest_before_last_chance", comes_back):
            self.assertTrue(self.run_with("good", "opened"))
        self.assertEqual(self.used(), ["good", "opened", "good", "opened"])
        self.assertFalse([line for line in self.said if '"Error"' in line])

    def test_cancelling_ends_the_rest(self):
        self.downloader.cancelled_tasks.add("task_1")
        began = time.monotonic()
        self.downloader._rest_before_last_chance("task_1")
        self.assertLess(time.monotonic() - began, 1)

    def test_less_quality_or_another_video_is_thrown_away(self):
        for wrong in ("small", "short"):
            with self.subTest(wrong):
                self.said.clear()
                self.assertTrue(self.run_with(wrong, "opened"))
                self.assertEqual(self.used(), [wrong, "opened"])
                media = self.saved()
                self.assertEqual((media["height"], round(media["seconds"])), (360, 40))
                shutil.rmtree(self.out)
                os.makedirs(self.out)

    def test_a_wrong_video_is_not_kept_even_if_the_opened_one_is_dead(self):
        real = self.downloader._read_media
        with mock.patch.object(self.downloader, "_measure_in_background", lambda _task: lambda: {"height": 360, "seconds": 40}):
            self.server.dead = {"opened"}
            with mock.patch.object(self.downloader, "_wait_for_server"):
                self.assertFalse(self.run_with("small", "opened"))
        self.assertEqual(os.listdir(self.out), [])
        self.assertTrue([line for line in self.said if '"Error"' in line])
        self.assertEqual(real, self.downloader._read_media)

    def test_a_slow_player_hands_over(self):
        self.server.pace = {"good": 0.3}
        self.downloader.has_aria2 = False   # con aria2 externo no hay avance que medir
        with mock.patch.object(Trial, "WARM_UP", 1), mock.patch.object(Trial, "WORTH_WAITING", 1):
            self.assertTrue(self.run_with("good", "opened"))
        self.assertEqual(self.used(), ["good", "opened"])

    def test_mega_without_quota_hands_over_and_waits_at_the_end(self):
        """Sin cupo se pasa al siguiente, y los episodios que vienen ya no empiezan por Mega."""
        mega = "https://mega.nz/embed/QvVFWRSC#" + "A" * 43
        api = mock.MagicMock()
        api.__enter__.return_value = api
        api.geturl.return_value = "https://g.api.mega.co.nz/cs"
        real = module.urllib.request.urlopen
        for way in ("api", "server"):
            with self.subTest(way):
                self.downloader._mega_rest_until = 0
                api.read.return_value = b"[-17]" if way == "api" else b'[{"g": "http://storage.example/x", "s": 5000000}]'

                def answer(request, *args, **kwargs):
                    url = getattr(request, "full_url", request)
                    if "g.api.mega" in url:
                        return api
                    if "storage.example" in url:
                        raise module.urllib.error.HTTPError(url, 509, "Bandwidth Limit Exceeded", {"X-MEGA-Time-Left": "7200"}, None)
                    return real(request, *args, **kwargs)

                task = {"id": "task_1", "title": f"Serie {way} - Ep 1", "url": self.address("opened"), "protocol": "http"}
                plan = [
                    {"name": "Mega", "is_opened": False, "task": {**task, "url": mega, "pageUrl": mega, "playerUrl": mega, "protocol": ""}},
                    {"name": "opened", "is_opened": True, "task": task},
                ]
                config = {"active_mode": "anime", "fmt": "mp4", "season_num": 1}
                with mock.patch.object(module.urllib.request, "urlopen", answer), mock.patch.object(module, "plan_sources", lambda _task: plan):
                    self.said.clear()
                    self.assertTrue(self.downloader._download_single_task(task, self.out, config))
                    self.assertEqual(self.used(), ["Mega", "opened"])
                    left = self.downloader._mega_rest_until - time.monotonic()
                    self.assertAlmostEqual(left, 3600 if way == "api" else 7200, delta=60)
                    self.said.clear()
                    task["title"] = plan[0]["task"]["title"] = f"Serie {way} - Ep 2"
                    self.assertTrue(self.downloader._download_single_task(task, self.out, config))
                    self.assertEqual(self.used(), ["opened"])

    def test_mega_arrives_whole_and_hands_over_if_it_is_slow(self):
        from Cryptodome.Cipher import AES
        from Cryptodome.Util import Counter
        with open(os.path.join(self.clips, "good.mp4"), "rb") as clip:
            video = clip.read()
        # Clave toda a ceros: la de Mega sale de mezclar sus dos mitades
        locked = AES.new(bytes(16), AES.MODE_CTR, counter=Counter.new(128, initial_value=0)).encrypt(video)
        mega = "https://mega.nz/embed/QvVFWRSC#" + "A" * 43
        real = module.urllib.request.urlopen

        class Answer(io.BytesIO):
            pause = 0

            def geturl(self):
                return "https://g.api.mega.co.nz/cs"

            def read(self, size=-1):
                time.sleep(self.pause)
                return super().read(min(size, 200000) if self.pause else size)

        for pause, expected in ((0, ["Mega"]), (0.3, ["Mega", "opened"])):
            with self.subTest(pause=pause):
                def answer(request, *args, **kwargs):
                    url = getattr(request, "full_url", request)
                    if "g.api.mega" in url:
                        return Answer(json.dumps([{"g": "http://storage.example/x", "s": len(video)}]).encode())
                    if "storage.example" in url:
                        stream = Answer(locked)
                        stream.pause = pause
                        return stream
                    return real(request, *args, **kwargs)

                self.said.clear()
                task = {"id": "task_1", "title": f"Serie {pause} - Ep 1", "url": self.address("opened"), "protocol": "http"}
                plan = [
                    {"name": "Mega", "is_opened": False, "task": {**task, "url": mega, "pageUrl": mega, "playerUrl": mega, "protocol": ""}},
                    {"name": "opened", "is_opened": True, "task": task},
                ]
                with mock.patch.object(module.urllib.request, "urlopen", answer), mock.patch.object(module, "plan_sources", lambda _task: plan), mock.patch.object(Trial, "WARM_UP", 1), mock.patch.object(Trial, "WORTH_WAITING", 1):
                    self.assertTrue(self.downloader._download_single_task(task, self.out, {"active_mode": "anime", "fmt": "mp4", "season_num": 1}))
                self.assertEqual(self.used(), expected)
                self.assertEqual(self.saved()["height"], 360)
                shutil.rmtree(self.out)
                os.makedirs(self.out)

    def test_cancelling_stops_every_player(self):
        self.server.pace = {"good": 0.2, "opened": 0.2}
        threading.Timer(1.5, self.downloader.cancel_task, ("task_1",)).start()
        self.assertFalse(self.run_with("good", "opened"))
        self.assertEqual(self.used(), ["good"])
        self.assertEqual(os.listdir(self.out), [])
        self.assertEqual(self.downloader.cancelled_tasks, set())


if __name__ == "__main__":
    unittest.main()
