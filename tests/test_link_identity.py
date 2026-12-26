"""Hay servidores que solo entregan el vídeo al navegador que pidió el enlace."""
import unittest
from unittest import mock

from core.downloader import AurionDownloader
from core.stream_links import is_mixdrop_page
from core.validation import DEFAULT_LANGUAGE, DEFAULT_USER_AGENT, browser_language, browser_user_agent

LINK = "https://abc.mxcontent.net/v2/366mgneecnm3ex.mp4?s=viejo&e=1"
FRESH = "https://abc.mxcontent.net/v2/366mgneecnm3ex.mp4?s=nuevo&e=2"


class LinkIdentityTests(unittest.TestCase):
    def download(self, page_ref, resolved, accepted):
        """Descarga con un servidor que solo acepta `accepted`. Devuelve si ha ido bien y las páginas consultadas."""
        downloader = object.__new__(AurionDownloader)
        with mock.patch.object(downloader, "_resolve_embed_to_direct_stream", return_value=resolved) as resolve, \
                mock.patch.object(downloader, "_download_short_ranges", side_effect=lambda url, *_args: url == accepted) as ranges:
            done = downloader._download_ranges_or_refresh(LINK, page_ref, "", {"User-Agent": "Mozilla/5.0 x"}, "salida.mp4")
        self.assertTrue(all(call.args[2] == "Mozilla/5.0 x" for call in resolve.call_args_list))
        return done, [call.args[0] for call in resolve.call_args_list], ranges.call_count

    def test_an_accepted_link_is_not_requested_again(self):
        self.assertEqual(self.download("https://mxdrop.st", FRESH, LINK), (True, [], 1))

    def test_a_rejected_link_is_renewed_from_its_player(self):
        self.assertEqual(self.download("https://mxdrop.st", FRESH, FRESH), (True, ["https://mxdrop.st/e/366mgneecnm3ex"], 2))
        self.assertEqual(self.download("https://anime.example/ver/1", FRESH, FRESH)[1], ["https://mixdrop.ag/e/366mgneecnm3ex"])

    def test_it_gives_up_when_the_player_has_nothing_new(self):
        page = "https://mxdrop.st/e/366mgneecnm3ex"
        for resolved in (page, LINK, ""):
            self.assertEqual(self.download("https://mxdrop.st", resolved, FRESH), (False, [page], 1))

    def test_mixdrop_domains(self):
        for url, expected in {
            "https://mixdrop.ag/e/a": True, "https://mxdrop.st": True, "https://m1xdrop.net/e/a": True, "https://www.mixdrp.co/": True,
            "https://example.com/mixdrop.ag": False, "https://example.com": False, "": False,
        }.items():
            self.assertEqual(is_mixdrop_page(url), expected, url)

    def test_only_a_clean_browser_name_is_used(self):
        brave = DEFAULT_USER_AGENT.replace("131", "159")
        self.assertEqual(browser_user_agent(brave), brave)
        for bad in (None, 5, "", "curl/8", "Mozilla/5.0 a\r\nX: 1", "Mozilla/" + "a" * 400):
            self.assertEqual(browser_user_agent(bad), DEFAULT_USER_AGENT)

    def test_the_languages_of_the_browser_are_kept_exactly(self):
        for value in ("es-ES,es;q=0.6", "en-US,en;q=0.9", "es", "*"):
            self.assertEqual(browser_language(value), value)
        for bad in (None, 5, "", "es\r\nX: 1", "e" * 200, "es: x"):
            self.assertEqual(browser_language(bad), DEFAULT_LANGUAGE)


if __name__ == "__main__":
    unittest.main()
