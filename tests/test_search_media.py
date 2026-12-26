import json
import unittest
from unittest.mock import patch

from core.bridge import AurionBridge


class SearchMediaTests(unittest.TestCase):
    def setUp(self):
        self.bridge = AurionBridge.__new__(AurionBridge)

    def search(self, query, media):
        answer = json.dumps({"data": {"Page": {"media": media}}}).encode()
        with patch("core.bridge.urllib.request.urlopen") as urlopen, \
                patch.object(AurionBridge, "_read_limited_response", return_value=answer):
            return self.bridge.search_media("anime", query), urlopen.call_count

    def test_results_carry_year_and_episodes(self):
        found, _ = self.search("Koori", [{"id": 1, "title": {"romaji": "Koori"}, "seasonYear": 2026, "episodes": 14}])
        self.assertEqual((found[0]["title"], found[0]["year"], found[0]["episodes"]), ("Koori", 2026, 14))

    def test_an_unknown_name_is_an_empty_list(self):
        found, calls = self.search("Zzqxv Wplmn Abcde", [])
        self.assertEqual(found, [])
        self.assertGreater(calls, 1)

    def test_no_answer_is_not_an_empty_list_and_is_not_repeated(self):
        with patch("core.bridge.urllib.request.urlopen", side_effect=OSError("429")) as urlopen:
            self.assertIsNone(self.bridge.search_media("anime", "Sousou no Frieren Season 2"))
        self.assertEqual(urlopen.call_count, 1)


if __name__ == "__main__":
    unittest.main()
