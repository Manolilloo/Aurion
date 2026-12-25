import contextlib
import io
import json
import os
import struct
import tempfile
import threading
import unittest
import urllib.error
from unittest import mock

from core import youtube_media as media
from core.bridge import AurionBridge
from core.downloader import AurionDownloader, parse_time_to_seconds
from core.range_downloader import RangeDownloadError
from core.youtube_catalog import _picture
from core.youtube_catalog import (
    YouTubeCatalog, YouTubeError, clock, clock_seconds, friendly_error, list_id_from, long_number,
    parse_lockup, parse_video, short_number, video_id_from,
)
from core.youtube_media import Clip, YouTubeDownload, available_qualities, parse_index, pick_quality, quality_class

VIDEO = "aqz-KE-bpKQ"
CHANNEL = "UCsXVk37bltHxD1rDPwtNM8Q"


def renderer(video_id, title="Título", length="7:52"):
    return {"videoRenderer": {
        "videoId": video_id, "title": {"runs": [{"text": title}]},
        **({"lengthText": {"simpleText": length}} if length else {}),
        "shortViewCountText": {"simpleText": "1,3\xa0M de visualizaciones"},
        "publishedTimeText": {"simpleText": "hace 3 años"},
        "ownerText": {"runs": [{"text": "Canal", "navigationEndpoint": {"browseEndpoint": {"browseId": CHANNEL}}}]},
        "thumbnail": {"thumbnails": [{"url": "//i.ytimg.com/a.jpg", "width": 360}, {"url": "//i.ytimg.com/b.jpg", "width": 720}]},
    }}


def lockup(content_id, kind, badge, title="Una lista"):
    return {"lockupViewModel": {
        "contentId": content_id, "contentType": f"LOCKUP_CONTENT_TYPE_{kind}",
        "contentImage": {"overlays": [{"thumbnailBadgeViewModel": {"text": badge}}]},
        "metadata": {"lockupMetadataViewModel": {
            "title": {"content": title},
            "metadata": {"contentMetadataViewModel": {"metadataRows": [{"metadataParts": [
                {"text": {"content": "9,5 M de visualizaciones"}}, {"text": {"content": "hace 9 días"}},
            ]}]}},
        }},
    }}


def ids(prefix, count):
    return [f"{prefix}{number:010d}" for number in range(count)]


def next_page(token):
    return {"continuationItemViewModel": {"continuationCommand": {"innertubeCommand": {"continuationCommand": {"token": token}}}}}


def track(format_id, quality, codec="avc1.64", size=1000, **extra):
    return {
        "format_id": format_id, "url": f"https://r1.googlevideo.com/{format_id}", "protocol": "https", "ext": "mp4",
        "width": quality * 16 // 9, "height": quality, "fps": 30, "vcodec": codec, "acodec": "none",
        "format_note": f"{quality}p", "filesize": size, **extra,
    }


def sound(format_id, codec="mp4a.40.2", **extra):
    return {
        "format_id": format_id, "url": f"https://r1.googlevideo.com/{format_id}", "protocol": "https",
        "ext": "m4a" if codec.startswith("mp4a") else "webm", "vcodec": "none", "acodec": codec,
        "abr": 128, "filesize": 100, **extra,
    }


class CatalogTests(unittest.TestCase):
    def test_links_and_identifiers(self):
        for link in (VIDEO, f"https://youtu.be/{VIDEO}?t=4", f"https://www.youtube.com/watch?app=x&v={VIDEO}&list=PL1",
                     f"https://www.youtube.com/shorts/{VIDEO}", f"https://www.youtube.com/live/{VIDEO}"):
            self.assertEqual(video_id_from(link), VIDEO, link)
        self.assertIsNone(video_id_from("https://www.youtube.com/@canal"))
        self.assertEqual(list_id_from("https://www.youtube.com/playlist?list=VLPL6B3937A5D230E335"), "PL6B3937A5D230E335")
        self.assertIsNone(list_id_from("https://www.youtube.com/watch?v=x"))

    def test_numbers_and_times_match_youtube(self):
        self.assertEqual([short_number(n) for n in (1_264_000, 23_790_000, 407_999, 1_000_000, 950, None)],
                         ["1,26 M", "23,7 M", "407 K", "1 M", "950", ""])
        self.assertEqual(long_number(1392216), "1.392.216")
        self.assertEqual([clock(472), clock(3725), clock(0)], ["7:52", "1:02:05", "--:--"])
        self.assertEqual([clock_seconds("7:52"), clock_seconds("1:02:05"), clock_seconds("EN DIRECTO")], [472, 3725, 0])

    def test_result_cards(self):
        video = parse_video(renderer(VIDEO)["videoRenderer"])
        self.assertEqual((video["seconds"], video["duration"], video["views"], video["published"]),
                         (472, "7:52", "1,3 M", "hace 3 años"))
        self.assertEqual(video["thumbnail"], "https://i.ytimg.com/b.jpg")
        self.assertEqual(video["channel_url"], f"https://www.youtube.com/channel/{CHANNEL}")
        self.assertTrue(parse_video(renderer(VIDEO, length="")["videoRenderer"])["live"])
        playlist = parse_lockup(lockup("PL123", "PLAYLIST", "1.078 vídeos")["lockupViewModel"])
        self.assertEqual((playlist["is_playlist"], playlist["item_count"]), (True, 1078))
        card = parse_lockup(lockup(VIDEO, "VIDEO", "15:59")["lockupViewModel"])
        self.assertEqual((card["seconds"], card["views"], card["published"]), (959, "9,5 M", "hace 9 días"))

    def test_search_pages_are_fetched_once_and_never_repeat(self):
        calls = []

        def post(endpoint, body):
            calls.append(body)
            if body.get("continuation") == "dos":
                return {"items": [renderer(i) for i in ids("a", 20)[15:] + ids("b", 10)]}
            return {"items": [renderer(i) for i in ids("a", 20)] + [next_page("dos")]}

        catalog = YouTubeCatalog(post=post)
        first = catalog.search("Gatos", "video", 0, 12)
        self.assertEqual((len(first["items"]), first["more"], len(calls)), (12, True, 1))
        second = catalog.search("gatos", "video", 12, 12)
        self.assertEqual([item["id"] for item in second["items"]], ids("a", 20)[12:] + ids("b", 4))
        last = catalog.search("gatos", "video", 24, 12)
        self.assertEqual((len(last["items"]), last["more"], len(calls)), (6, False, 2))

    def test_offline_search_says_so_and_can_be_retried(self):
        answers = [urllib.error.URLError("getaddrinfo failed"), {"items": [renderer(VIDEO)]}]

        def post(endpoint, body):
            answer = answers.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer

        catalog = YouTubeCatalog(post=post)
        with self.assertRaisesRegex(YouTubeError, "conectar"):
            catalog.search("gatos")
        self.assertEqual(len(catalog.search("gatos")["items"]), 1)

    def test_playlist_goes_past_the_first_hundred(self):
        def post(endpoint, body):
            token = body.get("continuation")
            if token == "fin":
                return {"items": [lockup(i, "VIDEO", "1:00") for i in ids("c", 30)]}
            return {
                "contents": {"list": [lockup(i, "VIDEO", "1:00") for i in ids("a", 100)] + [next_page("fin")]},
                "metadata": {"playlistMetadataRenderer": {"title": "Mi lista"}},
            }

        found = YouTubeCatalog(post=post).playlist("PL6B3937A5D230E335")
        self.assertEqual((found["title"], found["item_count"], found["seconds"]), ("Mi lista", 130, 7800))

    def test_info_is_reused_until_a_fresh_session_is_asked_for(self):
        calls = []
        catalog = YouTubeCatalog(extract=lambda url, options: calls.append(url) or {"id": VIDEO, "n": len(calls)})
        self.assertEqual([catalog.info(VIDEO)["n"], catalog.info(VIDEO)["n"], catalog.info(VIDEO, fresh=True)["n"]], [1, 1, 2])

        def broken(url, options):
            raise RuntimeError("ERROR: [youtube] x: Private video. Sign in")

        with self.assertRaisesRegex(YouTubeError, "privado"):
            YouTubeCatalog(extract=broken).info(VIDEO)

    def test_details_only_offer_what_exists(self):
        info = {
            "title": "T", "channel": "C", "channel_follower_count": 25_900_000, "duration": 100,
            "formats": [
                track("136", 720), track("399-sr", 1080, "av01", format_note="1080p, AI-upscaled"), sound("140"),
                {"ext": "mhtml", "fps": .2, "width": 320, "height": 180, "columns": 3, "rows": 3,
                 "fragments": [{"url": "https://i.ytimg.com/sb/M0.jpg"}]},
                {"ext": "mhtml", "fps": .2, "width": 48, "fragments": [{"url": "https://i.ytimg.com/sb/s.jpg"}]},
            ],
        }
        details = YouTubeCatalog(extract=lambda url, options: info).details(VIDEO)
        self.assertEqual([quality["value"] for quality in details["qualities"]], [720])
        self.assertEqual((details["subscribers"], details["storyboard"]["width"], details["audio_bytes"]),
                         ("25,9 M", 320, 4_000_000))

    def test_errors_are_readable(self):
        self.assertIn("conectar", friendly_error("<urlopen error [Errno 11001] getaddrinfo failed>"))
        self.assertIn("edad", friendly_error("Sign in to confirm your age"))
        self.assertNotIn("Error", friendly_error("algo raro"))


class TrackTests(unittest.TestCase):
    def test_quality_names_follow_youtube(self):
        self.assertEqual(quality_class({"width": 1080, "height": 1920}), 1080)
        self.assertEqual(quality_class({"width": 1920, "height": 804}), 1080)
        self.assertEqual(quality_class({"format_note": "1440p60", "width": 1, "height": 1}), 1440)
        self.assertEqual(quality_class({"width": 640, "height": 360}), 360)

    def test_requested_quality_never_goes_up(self):
        available = {144: 1, 360: 1, 720: 1}
        self.assertEqual([pick_quality(available, q) for q in ("max", "min", "1080", "480", "4k", "720p", None)],
                         [720, 144, 720, 360, 720, 720, 720])
        self.assertEqual(pick_quality({360: 1}, "144"), 360)
        self.assertIsNone(pick_quality({}, "720"))

    def test_compatible_tracks_come_first(self):
        info = {"formats": [
            track("399", 1080, "av01", 700), track("137", 1080, "avc1", 900), track("248", 1080, "vp9", 800),
            track("hls", 1080, "avc1", 1, protocol="m3u8_native"),
            sound("251", "opus", abr=160), sound("140"), sound("140-drc"),
            sound("140-1", language_preference=-10), sound("140-0", language_preference=10),
        ]}
        self.assertEqual([item["format_id"] for item in media.video_tracks(info)[1080]], ["137", "399", "248"])
        self.assertEqual(media.audio_tracks(info)[0]["format_id"], "140-0")
        self.assertEqual(available_qualities(info)[0]["bytes"], 1000)

    def test_index_of_a_fragmented_mp4(self):
        entries = [(500, 2000), (700, 2000), (300, 1000)]
        body = struct.pack(">IIIIIHH", 0, 1, 1000, 0, 0, 0, len(entries))
        body += b"".join(struct.pack(">III", size, duration, 0) for size, duration in entries)
        data = struct.pack(">I4s", 16, b"ftyp") + b"x" * 8 + struct.pack(">I4s", 12, b"moov") + b"m" * 4
        data += struct.pack(">I4s", 8 + len(body), b"sidx") + body
        head, segments = parse_index(data)
        self.assertEqual(head, 28)
        self.assertEqual(segments, [(len(data), 500, 0, 2), (len(data) + 500, 700, 2, 2), (len(data) + 1200, 300, 4, 1)])
        self.assertEqual(parse_index(data[:-20]), len(data))
        self.assertIsNone(parse_index(b"\x1a\x45\xdf\xa3" + b"\0" * 40))


class DownloadTests(unittest.TestCase):
    INFO = {"id": VIDEO, "duration": 100, "formats": [track("22", 720), track("18", 360), sound("140")]}

    def job(self, folder, **options):
        return YouTubeDownload(self.INFO, folder, "x", "ffmpeg", **options)

    def run_job(self, folder, fetch, **options):
        def ffmpeg(_, arguments, *rest):
            with open(arguments[-1], "wb") as output:
                output.write(b"mp4")

        with mock.patch.object(media, "download_in_ranges", fetch), mock.patch.object(media, "_run_ffmpeg", ffmpeg), \
                contextlib.redirect_stdout(io.StringIO()):
            return self.job(folder, **options).run()

    @staticmethod
    def write(url, headers, path, **options):
        with open(path, "wb") as output:
            output.write(b"x")
        options["on_progress"](1000, 1000, 5)

    def test_download_leaves_only_the_final_file(self):
        with tempfile.TemporaryDirectory() as folder:
            result = self.run_job(folder, self.write, quality="1080")
            self.assertEqual((result.label, os.listdir(folder)), ("720p", ["x.mp4"]))

    def test_lower_quality_is_reported_when_the_best_track_fails(self):
        def fetch(url, headers, path, **options):
            if url.endswith("/22"):
                raise RangeDownloadError("403")
            self.write(url, headers, path, **options)

        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(self.run_job(folder, fetch, quality="max").label, "360p")

    def test_dead_session_is_renewed_once_for_both_tracks(self):
        fresh = {**self.INFO, "formats": [{**item, "url": item["url"] + "?nueva"} for item in self.INFO["formats"]]}
        asked = []
        job = self.job(".", renew_info=lambda: asked.append(1) or fresh)
        video, audio = self.INFO["formats"][0], self.INFO["formats"][2]
        self.assertEqual(job._renew(video, video["url"]), video["url"] + "?nueva")
        self.assertEqual(job._renew(audio, audio["url"]), audio["url"] + "?nueva")
        self.assertEqual(len(asked), 1)

    def test_clip_limits(self):
        clip = lambda start, end: self.job(".", clip=Clip(start, end)).clip
        self.assertEqual(clip(10.5, 20), (10.5, 20))
        self.assertEqual(clip(90, None), (90, 100))
        self.assertEqual(clip(90, 500), (90, 100))
        self.assertIsNone(clip(0, 100))
        self.assertIsNone(clip(20, 10))
        self.assertEqual(parse_time_to_seconds("1:02.5"), 62.5)
        self.assertEqual(parse_time_to_seconds("303.4"), 303.4)

    def test_full_disk_is_explained(self):
        with tempfile.TemporaryDirectory() as folder, \
                mock.patch.object(media.shutil, "disk_usage", return_value=mock.Mock(free=1024)):
            with self.assertRaisesRegex(media.YouTubeMediaError, "espacio"):
                self.run_job(folder, self.write)

    def test_progress_is_added_up_and_not_noisy(self):
        seen = []
        progress = media.Progress(lambda *event: seen.append(event), total=300)
        for done in range(0, 101, 5):
            progress.update("audio", done, 100, 10)
            progress.update("video", done * 2, 200, 20)
        self.assertLess(len(seen), 6)
        self.assertEqual(seen[-1], ("download", 300, 300, 0))


class EngineTests(unittest.TestCase):
    def engine(self, download):
        downloader = object.__new__(AurionDownloader)
        downloader.lock = threading.Lock()
        downloader.is_downloading = True
        downloader.cancelled_tasks, downloader.active_task_ids, downloader.active_temp_dirs = set(), set(), set()
        downloader.has_ffmpeg, downloader.ffmpeg_path, downloader.has_aria2 = True, "ffmpeg", False
        downloader.events = []
        downloader.bridge = mock.Mock(db=None)
        downloader.bridge._window.evaluate_js = downloader.events.append
        downloader._download_youtube = download
        return downloader

    def run_batch(self, download, tasks, **config):
        with tempfile.TemporaryDirectory() as root, mock.patch("core.downloader.record_download_event"), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()), \
                mock.patch("core.downloader.os.startfile", create=True) as opened:
            engine = self.engine(download)
            engine._orchestrate_downloads({
                "dir": root, "is_youtube": True, "title": "t", "open_folder": False, **config,
            }, tasks)
            files = sorted(name for _, _, names in os.walk(root) for name in names)
            folders = os.listdir(root)
            opened.assert_not_called()
        events = [json.loads(js[js.index("({") + 1:-2]) for js in engine.events if "onYouTube" in js]
        return files, folders, events

    @staticmethod
    def tasks(*titles):
        return [{"id": f"yt_{n}", "title": title, "url": f"https://youtu.be/{VIDEO}"} for n, title in enumerate(titles)]

    @staticmethod
    def save(url, config, task_id, folder, name, rate_limit):
        with open(os.path.join(folder, name + ".mp4"), "wb") as output:
            output.write(b"x" * 30000)
        return "720p"

    def test_same_title_twice_keeps_both_files(self):
        files, _, events = self.run_batch(
            self.save, self.tasks("igual", "igual"), is_playlist=True, playlist_title="Lista",
        )
        self.assertEqual(files, ["igual (1).mp4", "igual.mp4"])
        self.assertEqual([event["label"] for event in events if event.get("state") == "done"], ["720p", "720p"])
        self.assertEqual((events[-1]["done"], events[-1]["total"]), (2, 2))

    def test_failure_explains_itself_and_leaves_nothing_behind(self):
        def fail(*_):
            raise YouTubeError("Este vídeo es privado.")

        files, folders, events = self.run_batch(fail, self.tasks("a"))
        self.assertEqual((files, folders), ([], []))
        self.assertIn({"id": "yt_0", "state": "error", "message": "Este vídeo es privado."}, events)
        self.assertEqual((events[-1]["done"], events[-1]["folder"]), (0, ""))


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.bridge = object.__new__(AurionBridge)
        self.bridge.downloader = mock.Mock()

    def test_pasted_links_open_directly(self):
        search = self.bridge.search_youtube
        self.assertEqual(search(f"https://youtu.be/{VIDEO}"), {"open": "video", "id": VIDEO})
        self.assertEqual(search(f"youtube.com/watch?v={VIDEO}"), {"open": "video", "id": VIDEO})
        self.assertEqual(search(f"https://www.youtube.com/watch?v={VIDEO}&list=PL6B3937A5D230E335")["open"], "playlist")
        self.assertEqual(search(f"https://www.youtube.com/watch?v={VIDEO}&list=RD{VIDEO}&start_radio=1")["open"], "video")
        self.assertEqual(search("https://www.youtube.com/@canal")["open"], "channel")
        self.assertIn("error", search("https://example.com/watch?v=" + VIDEO))
        self.bridge.downloader.youtube.search.assert_not_called()

    def test_failures_are_told_apart_from_empty_results(self):
        self.bridge.downloader.youtube.search.side_effect = YouTubeError("Sin conexión.")
        self.assertEqual(self.bridge.search_youtube("gatos"), {"error": "Sin conexión."})
        self.bridge.downloader.youtube.playlist.side_effect = KeyError("x")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertIn("error", self.bridge.get_playlist_details("PL6B3937A5D230E335"))
        self.assertIn("error", self.bridge.get_playlist_details("https://evil.example/?list=PL6B3937A5D230E335"))
        self.assertIn("error", self.bridge.get_video_details("nada"))

    def test_recent_downloads_exist_on_disk(self):
        with tempfile.TemporaryDirectory() as root:
            kept = os.path.join(root, "a.mp4")
            open(kept, "wb").close()
            entry = {"title": "a", "resolution": "720p", "size_bytes": 5, "source_url": f"https://youtu.be/{VIDEO}"}
            self.bridge.db = mock.Mock()
            self.bridge.db.get_history.return_value = {"items": [
                {**entry, "file_path": path} for path in (kept, os.path.join(root, "borrado.mp4"), kept)
            ] + [{**entry, "file_path": __file__, "source_url": "https://example.com"}]}
            recent = self.bridge.get_recent_youtube()
        self.assertEqual([(item["id"], item["label"], item["path"]) for item in recent], [(VIDEO, "720p", kept)])


class PictureTests(unittest.TestCase):
    def test_sensitive_covers_use_the_plain_address(self):
        blurred = "https://i.ytimg.com/vi/IBrYrsv0NuM/hq720.jpg?sqp=-oaymwEdCNAFEJQDSFryq4qpAw8IARUAAIhCGAHtAWZmZkI=&rs=AOn4"
        node = {"thumbnails": [{"url": blurred, "width": 720}]}
        self.assertEqual(_picture(node), "https://i.ytimg.com/vi/IBrYrsv0NuM/hqdefault.jpg")


if __name__ == "__main__":
    unittest.main()
