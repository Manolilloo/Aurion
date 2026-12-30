import base64
import io
import unittest
from unittest import mock

from core.bridge import AurionBridge
from core.openings import is_opening_audio, parse_openings

AUDIO = "https://a.animethemes.moe/Serie-OP1.ogg"


def theme(kind="OP", sequence=1, title="Canción", artists=("Grupo",), link=AUDIO, nsfw=False):
    return {
        "type": kind, "sequence": sequence,
        "song": {"title": {"romaji": title, "native": None},
                 "staff": [{"role": "Performance", "alias": None, "artist": {"name": {"main": name}}} for name in artists]},
        "entries": [{"nsfw": nsfw, "videos": {"nodes": [{"audio": {"link": link}}]}}],
    }


def reply(*themes):
    return {"data": {"filterAnimeByExternalSite": [{"themes": list(themes)}]}}


class FakeAudio(io.BytesIO):
    status = 206

    def __init__(self, data, total, kind="audio/ogg"):
        super().__init__(data)
        self.headers = {"Content-Range": f"bytes 0-{len(data) - 1}/{total}", "Content-Type": kind}


class OpeningsTests(unittest.TestCase):
    def test_openings_in_order_and_then_the_endings(self):
        found = parse_openings(reply(
            theme(sequence=2, title="Dos"), theme("ED", title="Fin"), theme("IN", title="Dentro"), theme(sequence=None, title="Uno"),
            theme("ED", title="Repetido"), theme(None, title="Nada"),
        ))
        self.assertEqual([(o["kind"], o["number"], o["title"]) for o in found], [("OP", 1, "Uno"), ("OP", 2, "Dos"), ("ED", 1, "Fin")])

    def test_says_in_which_episodes_each_one_sounds(self):
        def spans(*texts):
            one = theme()
            one["entries"] = [{**one["entries"][0], "episodes": text} for text in texts]
            return parse_openings(reply(one))[0]["episodes"]
        self.assertEqual(spans("1-47", "1000"), [[1, 47], [1000, 1000]])
        self.assertEqual(spans("935-999, 1001-1004"), [[935, 999], [1001, 1004]])
        self.assertEqual(spans("1156-"), [[1156, None]])
        self.assertEqual(spans(None), [])

    def test_never_invents_the_artist(self):
        self.assertEqual(parse_openings(reply(theme(artists=())))[0]["artist"], "")
        self.assertEqual(parse_openings(reply(theme(artists=("A", "B", "A"))))[0]["artist"], "A, B")

    def test_skips_themes_without_usable_audio(self):
        self.assertEqual(parse_openings(reply(theme(link=None), theme(nsfw=True), theme(link="https://otra.test/x.ogg"))), [])
        self.assertEqual(parse_openings({"data": {"filterAnimeByExternalSite": []}}), [])

    def test_credits_only_who_performs_the_song(self):
        one = theme()
        one["song"]["staff"].append({"role": "Composer", "alias": None, "artist": {"name": {"main": "Otro"}}})
        self.assertEqual(parse_openings(reply(one))[0]["artist"], "Grupo")

    def test_a_service_that_changed_is_not_a_series_without_music(self):
        for broken in ({"data": None, "errors": [{"message": "Unknown field"}]}, {"errors": []}, {"data": {"filterAnimeByExternalSite": None}}):
            with self.assertRaises(ValueError):
                parse_openings(broken)

    def test_only_reads_audio_from_the_known_server(self):
        self.assertTrue(is_opening_audio(AUDIO))
        for url in ("http://a.animethemes.moe/x.ogg", "https://a.animethemes.moe.evil.test/x", "file:///c:/x", "https://a.animethemes.moe:99999/x", None, 7):
            self.assertFalse(is_opening_audio(url), url)

    def test_bridge_returns_a_chunk_and_the_total(self):
        bridge = object.__new__(AurionBridge)
        with mock.patch("urllib.request.urlopen", return_value=FakeAudio(b"abc", 9)):
            chunk = bridge.get_opening_audio(AUDIO, 0)
        self.assertEqual((base64.b64decode(chunk["data"]), chunk["total"]), (b"abc", 9))
        for fake in (FakeAudio(b"abc", 10 ** 9), FakeAudio(b"<html>", 6, "text/html")):
            with mock.patch("urllib.request.urlopen", return_value=fake):
                self.assertIsNone(bridge.get_opening_audio(AUDIO, 0))

    def test_bridge_survives_bad_input_and_no_connection(self):
        bridge = object.__new__(AurionBridge)
        with mock.patch("urllib.request.urlopen", side_effect=TimeoutError()) as urlopen:
            self.assertIsNone(bridge.get_opening_audio("https://otra.test/x.ogg", 0))
            self.assertIsNone(bridge.get_opening_audio(AUDIO, -1))
            self.assertIsNone(bridge.get_opening_audio(AUDIO, "0"))
            self.assertEqual(bridge.get_openings("1535"), [])
            urlopen.assert_not_called()
            self.assertIsNone(bridge.get_openings(1535))  # sin red: distinto de «no tiene»


if __name__ == "__main__":
    unittest.main()
