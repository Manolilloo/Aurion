"""La calidad y el tamaño que se muestran son los comprobados, nunca inventados."""
import http.server
import json
import os
import subprocess
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

from core import downloader as downloader_module
from core.downloader import AurionDownloader

MASTER = (
    "#EXTM3U\n"
    "#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=854x480\nlow.m3u8\n"
    "#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720\nmid.m3u8\n"
)
SINGLE = "#EXTM3U\n#EXTINF:6.0,\na.ts\n#EXTINF:6.0,\nb.ts\n#EXT-X-ENDLIST\n"
FFMPEG = downloader_module.get_binary_path("ffmpeg")


class ManifestHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        body = {"/master.m3u8": MASTER, "/single.m3u8": SINGLE}.get(self.path, "").encode()
        self.send_response(200 if body else 404)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class RealQualityTests(unittest.TestCase):
    def setUp(self):
        self.downloader = object.__new__(AurionDownloader)
        self.downloader.ffmpeg_path = FFMPEG

    def test_manifest_quality_is_the_announced_one(self):
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), ManifestHandler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        self.assertEqual(self.downloader.probe_media_info(f"{base}/master.m3u8"), (0, "720p"))
        self.assertEqual(self.downloader.probe_media_info(f"{base}/single.m3u8"), (0, "N/D"))
        self.assertEqual(self.downloader.probe_media_info(f"{base}/missing.m3u8"), (0, "N/D"))

    def test_nothing_is_invented_when_the_site_does_not_answer(self):
        with mock.patch.object(downloader_module.urllib.request, "urlopen", side_effect=OSError("sin red")):
            for url in (
                "https://a4.mp4upload.com:183/d/x/video.mp4",
                "https://streamtape.com/get_video?id=1",
                "https://a.mxcontent.net/v/1.mp4",
                "https://mega.nz/embed/abc#key",
                "https://cdn.example/master.m3u8",
                "https://cdn.example/video.mp4",
            ):
                with self.subTest(url=url):
                    self.assertEqual(self.downloader.probe_media_info(url), (0, "N/D"))

    @unittest.skipUnless(FFMPEG, "hace falta ffmpeg")
    def test_downloaded_file_is_measured(self):
        with tempfile.TemporaryDirectory() as folder:
            for size, expected in (("1280x720", "720p"), ("640x480", "480p")):
                path = os.path.join(folder, f"{size}.mp4")
                subprocess.run(
                    [FFMPEG, "-loglevel", "error", "-f", "lavfi", "-i", f"color=size={size}:rate=5:duration=1", path],
                    check=True, stdin=subprocess.DEVNULL,
                )
                self.assertEqual(self.downloader._read_file_resolution(path), expected)
            broken = os.path.join(folder, "broken.mp4")
            with open(broken, "wb") as output:
                output.write(b"no es un video")
            self.assertIsNone(self.downloader._read_file_resolution(broken))
            self.assertIsNone(self.downloader._read_file_resolution(os.path.join(folder, "missing.mp4")))

    def test_queue_receives_the_measured_values(self):
        calls = []
        window = SimpleNamespace(evaluate_js=calls.append)
        AurionDownloader._show_real_file_info(window, "task_1", 1234, "720p")
        AurionDownloader._show_real_file_info(window, "task_1", 1234, None)
        for call, resolution in zip(calls, ("720p", "N/D")):
            arguments = json.loads("[" + call.split("window.updateTaskMetadata(")[1].rstrip(");") + "]")
            self.assertEqual(arguments, ["task_1", 1234, resolution, True])


if __name__ == "__main__":
    unittest.main()
