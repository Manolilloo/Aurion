import json
import unittest

from core.bridge import AurionBridge


class FakeWindow:
    def __init__(self):
        self.scripts = []

    def evaluate_js(self, script):
        self.scripts.append(script)


class ExtensionStreamProtocolTests(unittest.TestCase):
    def make_bridge(self):
        bridge = object.__new__(AurionBridge)
        bridge.config = {"anime": {"active_title": ""}}
        bridge._window = FakeWindow()
        return bridge

    def received_payload(self, bridge):
        script = bridge._window.scripts[-1]
        marker = "window.onLinkReceived("
        start = script.index(marker) + len(marker)
        end = script.rindex(");")
        return json.loads(script[start:end])

    def test_forwards_detected_dash_protocol(self):
        bridge = self.make_bridge()

        accepted = bridge.on_extension_link({
            "page_title": "Demo",
            "page_url": "https://player.example/watch/123",
            "stream_url": "https://cdn.example/manifest?id=opaque",
            "protocol": "dash",
        })

        self.assertTrue(accepted)
        self.assertEqual(self.received_payload(bridge)["protocol"], "dash")

    def test_unknown_protocol_falls_back_to_direct_http(self):
        bridge = self.make_bridge()

        accepted = bridge.on_extension_link({
            "page_url": "https://player.example/watch/123",
            "stream_url": "https://cdn.example/video.mp4",
            "protocol": "ftp",
        })

        self.assertTrue(accepted)
        self.assertEqual(self.received_payload(bridge)["protocol"], "http")

    def test_legacy_extension_payload_defaults_to_http(self):
        bridge = self.make_bridge()

        accepted = bridge.on_extension_link({
            "page_url": "https://player.example/watch/123",
            "stream_url": "https://cdn.example/video.mp4",
        })

        self.assertTrue(accepted)
        self.assertEqual(self.received_payload(bridge)["protocol"], "http")

    def test_best_quality_brings_language_and_two_copies(self):
        bridge = self.make_bridge()
        link = {
            "page_title": "Demo - Ep 1", "page_url": "https://veranime.ninja/ver/demo-1/", "stream_url": "https://voe.sx/e/aaaabbbbcccc",
            "players": ["https://voe.sx/e/aaaabbbbcccc", "https://voe.sx/e/ddddeeeeffff"], "audio": "Latino<b>", "best_quality": True,
        }
        self.assertTrue(bridge.on_extension_link(link))
        received = self.received_payload(bridge)
        self.assertEqual((received["best_quality"], received["audio"], received["sources"]), (True, "Latinob", ["VOE", "VOE 2"]))

        # «Verdadero» de otra forma no cuenta: solo lo que manda la extensión
        self.assertTrue(bridge.on_extension_link({**link, "best_quality": "yes", "audio": None}))
        received = self.received_payload(bridge)
        self.assertEqual((received["best_quality"], received["audio"], received["sources"]), (False, "", ["VOE"]))


if __name__ == "__main__":
    unittest.main()
