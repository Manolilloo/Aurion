import io
import unittest
import urllib.error
from unittest import mock

from core.bridge import AurionBridge


class CheckSitesTests(unittest.TestCase):
    def check(self, urls, replies):
        def fake_urlopen(request, timeout):
            reply = replies[request.full_url]
            if isinstance(reply, int):
                if reply >= 400:
                    raise urllib.error.HTTPError(request.full_url, reply, "", {}, None)
                return io.BytesIO()
            raise reply

        with mock.patch("urllib.request.urlopen", fake_urlopen):
            return object.__new__(AurionBridge).check_sites(urls)

    def test_separates_sites_that_answer_from_the_ones_that_are_down(self):
        replies = {
            "https://ok.test/": 200,
            "https://blocks-bots.test/": 403,
            "https://origin-down.test/": 522,
            "https://gone.test/": urllib.error.URLError("getaddrinfo failed"),
            "https://slow.test/": TimeoutError(),
        }
        self.assertEqual(self.check(list(replies), replies), {
            "https://ok.test/": True,
            "https://blocks-bots.test/": True,
            "https://origin-down.test/": False,
            "https://gone.test/": False,
            "https://slow.test/": False,
        })

    def test_confirms_a_failure_with_a_normal_request(self):
        def only_get(request, timeout):
            if request.get_method() == "HEAD":
                raise urllib.error.HTTPError(request.full_url, 500, "", {}, None)
            return io.BytesIO()

        with mock.patch("urllib.request.urlopen", only_get):
            self.assertEqual(object.__new__(AurionBridge).check_sites(["https://a.test/"]), {"https://a.test/": True})

    def test_makes_no_claim_without_connection(self):
        replies = {"https://a.test/": TimeoutError(), "https://b.test/": TimeoutError()}
        self.assertEqual(self.check(list(replies), replies), {})

    def test_ignores_anything_that_is_not_a_web_address(self):
        self.assertEqual(self.check(["file:///c:/x", 7, None], {}), {})
        self.assertEqual(self.check("https://a.test/", {}), {})


if __name__ == "__main__":
    unittest.main()
