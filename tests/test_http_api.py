import json
import os
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer

from core.bridge import AurionHTTPHandler
from core.secure_storage import read_protected_file


EXTENSION_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"


class FakeBridge:
    def __init__(self):
        self.received = []
        self.greetings = []
        self.is_ready = True

    def can_receive_links(self):
        return self.is_ready

    def on_extension_link(self, data, user_agent=None):
        self.received.append(data)
        return True

    def on_extension_hello(self, data):
        self.greetings.append(data)
        return data.get("browser") == "brave"

    def on_open_youtube(self, data):
        self.greetings.append(data)
        return data.get("url") == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"

    def guide_page(self, data):
        return {"places": [0], "marked": [0]} if data.get("title") == "Naruto" else None

    def bundled_extension_version(self):
        return "9.9.9"


class HttpApiTests(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), AurionHTTPHandler)
        host, port = self.server.server_address
        self.server.RequestHandlerClass.ALLOWED_HOSTS = {f"{host}:{port}"}
        self.server.bridge_instance = FakeBridge()
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.host = host
        self.port = port

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def test_links_wait_until_the_window_can_receive_them(self):
        bridge = self.server.bridge_instance
        bridge.is_ready = False
        link = {"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"}
        for path in ("/api/open_youtube", "/api/enqueue"):
            self.assertEqual(self.request("POST", path, link)[0], 503)
        self.assertEqual((bridge.greetings, bridge.received), ([], []))
        self.assertEqual(self.request("POST", "/api/hello", {"browser": "brave"})[0], 200)
        bridge.is_ready = True
        self.assertEqual(self.request("POST", "/api/open_youtube", link)[0], 200)

    def request(self, method, path, body=None, origin=EXTENSION_ORIGIN, content_type="application/json"):
        connection = HTTPConnection(self.host, self.port, timeout=3)
        headers = {"Origin": origin}
        if content_type:
            headers["Content-Type"] = content_type
        encoded = None if body is None else (
            body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        )
        connection.request(method, path, body=encoded, headers=headers)
        response = connection.getresponse()
        payload = response.read()
        status = response.status
        connection.close()
        return status, payload

    def test_valid_enqueue_is_forwarded(self):
        data = {
            "page_title": "Demo",
            "page_url": "https://www3.animeflv.net/ver/demo",
            "stream_url": "https://cdn.example.net/video.m3u8",
            "resolution": "1080p",
            "bytes": 1234,
        }
        status, body = self.request("POST", "/api/enqueue", data)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["status"], "ok")
        self.assertEqual(self.server.bridge_instance.received, [data])

    def test_extension_hello_gets_the_bundled_version(self):
        data = {"browser": "brave", "version": "3.4.0", "is_new": True}
        status, body = self.request("POST", "/api/hello", data)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"status": "ok", "extension_version": "9.9.9"})
        self.assertEqual(self.server.bridge_instance.greetings, [data])
        self.assertEqual(self.request("POST", "/api/hello", {"browser": "otro"})[0], 400)

    def test_hello_is_reserved_to_the_extension(self):
        for origin in ("https://www3.animeflv.net", "https://malo.example"):
            status, _ = self.request("POST", "/api/hello", {"browser": "brave"}, origin=origin)
            self.assertEqual(status, 403)
        self.assertEqual(self.server.bridge_instance.greetings, [])

    def test_untrusted_origin_is_rejected(self):
        status, _ = self.request(
            "POST",
            "/api/enqueue",
            {"stream_url": "https://cdn.example.net/video.mp4"},
            origin="https://attacker.example",
        )
        self.assertEqual(status, 403)
        self.assertEqual(self.server.bridge_instance.received, [])

    def test_invalid_content_type_is_rejected(self):
        status, _ = self.request(
            "POST",
            "/api/enqueue",
            b'{"stream_url":"https://cdn.example.net/video.mp4"}',
            content_type="text/plain",
        )
        self.assertEqual(status, 415)

    def test_oversized_request_is_rejected_before_parsing(self):
        connection = HTTPConnection(self.host, self.port, timeout=3)
        connection.putrequest("POST", "/api/enqueue")
        connection.putheader("Origin", EXTENSION_ORIGIN)
        connection.putheader("Content-Type", "application/json")
        connection.putheader(
            "Content-Length",
            str(AurionHTTPHandler.MAX_BODY_BYTES + 1),
        )
        connection.endheaders()

        response = connection.getresponse()
        status = response.status
        response.read()
        connection.close()

        self.assertEqual(status, 413)
        self.assertEqual(self.server.bridge_instance.received, [])

    def test_rejections_with_unread_body_always_reach_the_client(self):
        body = b'{"a":"' + b"x" * (AurionHTTPHandler.MAX_BODY_BYTES * 4) + b'"}'
        cases = (
            (413, {}),
            (403, {"origin": "https://attacker.example"}),
            (415, {"content_type": "text/plain"}),
        )
        for expected, options in cases:
            with self.subTest(expected=expected):
                statuses = [
                    self.request("POST", "/api/enqueue", body, **options)[0]
                    for _ in range(40)
                ]
                self.assertEqual(statuses, [expected] * 40)
        self.assertEqual(self.server.bridge_instance.received, [])

    def test_stalled_rejected_body_does_not_hold_the_connection(self):
        connection = HTTPConnection(self.host, self.port, timeout=5)
        connection.putrequest("POST", "/api/anything")
        connection.putheader("Origin", EXTENSION_ORIGIN)
        connection.putheader("Content-Type", "application/json")
        connection.putheader("Content-Length", "1000")
        connection.endheaders(b"{")
        started = time.monotonic()
        workers = []
        while not workers and time.monotonic() - started < 2:     # con el equipo cargado, el hilo tarda en arrancar
            workers = [t for t in threading.enumerate() if "process_request_thread" in t.name]
        self.assertTrue(workers)

        started = time.monotonic()
        response = connection.getresponse()
        self.assertEqual(response.status, 404)
        self.assertLess(time.monotonic() - started, 1)

        for worker in workers:
            worker.join(timeout=AurionHTTPHandler.MAX_DISCARD_SECONDS + 1.5)
            self.assertFalse(worker.is_alive())
        response.close()
        connection.close()

    def test_unknown_endpoint_is_rejected(self):
        status, _ = self.request("POST", "/api/anything", {"x": 1})
        self.assertEqual(status, 404)

    def test_cookie_sync_and_clear_are_explicit_local_operations(self):
        with tempfile.TemporaryDirectory() as local_app_data, patch.dict(
            os.environ, {"LOCALAPPDATA": local_app_data}
        ):
            cookie_text = (
                "# Netscape HTTP Cookie File\n"
                ".youtube.com\tTRUE\t/\tTRUE\t2000000000\tPREF\tvalue\n"
            )
            status, _ = self.request(
                "POST",
                "/api/sync_cookies",
                {"cookies_netscape": cookie_text},
            )
            self.assertEqual(status, 200)
            cookie_file = os.path.join(local_app_data, "Aurion", ".yt_session.dpapi")
            self.assertTrue(os.path.isfile(cookie_file))
            with open(cookie_file, "rb") as stream:
                encrypted = stream.read()
            self.assertNotIn(cookie_text.encode("utf-8"), encrypted)
            self.assertEqual(read_protected_file(cookie_file).decode("utf-8"), cookie_text)

            status, _ = self.request("POST", "/api/clear_cookies", {"clear": True})
            self.assertEqual(status, 200)
            self.assertFalse(os.path.exists(cookie_file))
            self.assertFalse(os.path.exists(os.path.join(local_app_data, "Aurion", ".yt_session.dat")))

    def test_cookie_endpoints_reject_webpage_origins(self):
        page_origin = "https://www3.animeflv.net"
        with tempfile.TemporaryDirectory() as local_app_data, patch.dict(
            os.environ, {"LOCALAPPDATA": local_app_data}
        ):
            app_dir = os.path.join(local_app_data, "Aurion")
            os.makedirs(app_dir, exist_ok=True)
            cookie_file = os.path.join(app_dir, ".yt_session.dpapi")
            with open(cookie_file, "wb") as stream:
                stream.write(b"existing protected session")

            cookie_text = (
                "# Netscape HTTP Cookie File\\n"
                ".youtube.com\\tTRUE\\t/\\tTRUE\\t2000000000\\tPREF\\tattacker\\n"
            )
            status, _ = self.request(
                "POST",
                "/api/sync_cookies",
                {"cookies_netscape": cookie_text},
                origin=page_origin,
            )
            self.assertEqual(status, 403)
            with open(cookie_file, "rb") as stream:
                self.assertEqual(stream.read(), b"existing protected session")

            status, _ = self.request(
                "POST",
                "/api/clear_cookies",
                {"clear": True},
                origin=page_origin,
            )
            self.assertEqual(status, 403)
            self.assertTrue(os.path.isfile(cookie_file))

    def test_invalid_cookie_export_is_rejected(self):
        status, _ = self.request(
            "POST",
            "/api/sync_cookies",
            {"cookies_netscape": "not a Netscape cookie file"},
        )
        self.assertEqual(status, 400)

    def test_only_the_extension_can_open_a_video(self):
        good = {"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"}
        self.assertEqual(self.request("POST", "/api/open_youtube", good)[0], 200)
        self.assertEqual(self.request("POST", "/api/open_youtube", {"url": "https://malo.example"})[0], 400)
        self.server.bridge_instance.greetings.clear()
        for origin in ("https://www.youtube.com", "https://jkanime.net"):
            self.assertEqual(self.request("POST", "/api/open_youtube", good, origin=origin)[0], 403)
        self.assertEqual(self.server.bridge_instance.greetings, [])

    def test_only_the_extension_can_ask_for_the_seasons(self):
        status, body = self.request("POST", "/api/seasons", {"title": "Naruto"})[:2]
        self.assertEqual((status, json.loads(body)), (200, {"status": "ok", "places": [0], "marked": [0]}))
        self.assertEqual(json.loads(self.request("POST", "/api/seasons", {"title": "Otra"})[1]), {"status": "unknown"})
        self.assertEqual(self.request("POST", "/api/seasons", {"title": "Naruto"}, origin="https://jkanime.net")[0], 403)


if __name__ == "__main__":
    unittest.main()
