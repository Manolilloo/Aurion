"""Las series largas que AniList guarda enteras, repartidas en sus temporadas."""
import unittest
from unittest import mock

from core.anime_catalog import AnimeCatalog
from core.bridge import AurionBridge
from core.season_guide import MAX_SCENES, SeasonGuide, read_episodes, read_fanart, read_guide, read_scenes
from tests.test_anime_catalog import FakeAniList, anime


def guide(show, *seasons, start=1):
    """`seasons`: (número de temporada, episodios)."""
    episodes, number = {}, start
    for season, count in seasons:
        for position in range(1, count + 1):
            episodes[str(number)] = {
                "seasonNumber": season, "episodeNumber": position, "airdate": f"{2000 + (season or 0)}-04-01", "image": f"https://img.test/{number}.jpg",
            }
            number += 1
    return {"episodes": episodes, "mappings": {"thetvdb_id": show}}


def split(entries_api, anime_id, guides):
    asked = []

    def fetch(one):
        asked.append(one)
        if one not in guides:
            raise OSError("sin red")
        return guides[one]
    catalog = AnimeCatalog(entries_api, SeasonGuide(fetch))
    return catalog, asked, catalog.collection(anime_id)


def seen(collection):
    return [(e["label"], e["season"], e.get("first"), e.get("last"), e["episodes"], e["year"]) for e in collection["entries"] if e["kind"] == "season"]


class ReadGuideTests(unittest.TestCase):
    def test_unassigned_episodes_go_with_the_previous_season(self):
        found = read_guide(guide(7, (None, 1), (1, 3), (0, 1), (1, 2), (2, 4), (None, 1)))
        self.assertEqual([(v["season"], v["first"], v["last"]) for v in found["volumes"]], [(1, 1, 7), (2, 8, 12)])

    def test_unclear_data_is_not_used(self):
        self.assertIsNone(read_guide(guide(7, (1, 3), (2, 3), (1, 3))))
        self.assertIsNone(read_guide(guide(7, (3, 3), (2, 3))))
        for bad in (None, {}, {"episodes": []}, {"episodes": {"S1": {"seasonNumber": 1}}}, {"episodes": {"1": {"seasonNumber": None}}}):
            self.assertIsNone(read_guide(bad))


class ScenesTests(unittest.TestCase):
    def test_only_the_first_episodes_of_each_season(self):
        found = read_scenes(guide(7, (1, 30), (2, 3)))
        self.assertEqual(found[1], [f"https://img.test/{n}.jpg" for n in range(1, MAX_SCENES + 1)])
        self.assertEqual(found[2], [f"https://img.test/{n}.jpg" for n in (31, 32, 33)])

    def test_odd_addresses_and_broken_data_are_left_out(self):
        images = ["http://img.test/1.jpg", 'https://img.test/a".jpg', "https://img.test/a) b.jpg", None, 5, "https://img.test/ok.jpg", "https://img.test/ok.jpg"]
        episodes = {str(n): {"image": image} for n, image in enumerate(images, 1)}
        self.assertEqual(read_scenes({"episodes": {**episodes, "S1": {"image": "https://img.test/s.jpg"}, "9": 3}}), {1: ["https://img.test/ok.jpg"]})
        for bad in (None, {}, {"episodes": []}):
            self.assertEqual(read_scenes(bad), {})

    def test_the_illustration_is_the_wide_one(self):
        images = [{"coverType": "Poster", "url": "https://img.test/p.jpg"}, 5, {"coverType": "Fanart", "url": "http://img.test/a.jpg"}, {"coverType": "Fanart", "url": "https://img.test/f.jpg"}]
        self.assertEqual(read_fanart({"images": images}), "https://img.test/f.jpg")
        for bad in (None, {}, {"images": {}}, {"images": [{"coverType": "Fanart"}]}):
            self.assertEqual(read_fanart(bad), "")

    def test_the_guide_is_asked_only_once_and_an_unknown_season_uses_the_first(self):
        asked = []
        seasons = SeasonGuide(lambda one: (asked.append(one), guide(7, (1, 2), (2, 2)))[1])
        self.assertEqual(seasons.scenes(5, 2)["shots"], ["https://img.test/3.jpg", "https://img.test/4.jpg"])
        self.assertEqual(seasons.scenes(5, 9)["shots"], ["https://img.test/1.jpg", "https://img.test/2.jpg"])
        self.assertEqual(asked, [5])

    def test_without_network_there_are_no_scenes(self):
        self.assertEqual(SeasonGuide(mock.Mock(side_effect=OSError("sin red"))).scenes(5), {"art": "", "shots": []})
        bridge = object.__new__(AurionBridge)
        bridge._catalog = mock.Mock()
        for bad in (None, 0, -1, True, "5"):
            self.assertIsNone(bridge.get_anime_scenes(bad))
        bridge._catalog.scenes.assert_not_called()


class SplitTests(unittest.TestCase):
    def test_a_long_series_on_air_shows_every_season(self):
        api = FakeAniList(anime(21, "ONE PIECE", 1999, episodes=None, status="RELEASING", links=[("SIDE_STORY", 9, "MOVIE")]),
                          anime(9, "ONE PIECE Film", 2009, "MOVIE", [("PARENT", 21, "TV")], 1), found=[21, 9])
        catalog, asked, found = split(api, 21, {21: guide(5, (1, 8), (2, 22), (3, 10))})
        self.assertEqual(seen(found), [
            ("Temporada 1", 1, 1, 8, 8, 2001), ("Temporada 2", 2, 9, 30, 22, 2002), ("Temporada 3", 3, 31, None, None, 2003),
        ])
        self.assertEqual(found["entries"][-1]["label"], "Película")
        self.assertEqual({e["id"] for e in found["entries"][:3]}, {21})
        catalog.collection(9)
        self.assertEqual(asked, [21])

    def test_what_follows_keeps_the_same_numbering(self):
        api = FakeAniList(
            anime(1, "BLEACH", 2004, episodes=60, links=[("SEQUEL", 2, "TV")]),
            anime(2, "BLEACH: Kessen", 2022, links=[("PREQUEL", 1, "TV"), ("SEQUEL", 3, "TV")]),
            anime(3, "BLEACH: Kessen 2", 2023, links=[("PREQUEL", 2, "TV"), ("SEQUEL", 4, "TV")]),
            anime(4, "Otra", 2024, links=[("PREQUEL", 3, "TV")]), found=[1, 2, 3, 4])
        _catalog, _asked, found = split(api, 1, {1: guide(5, (1, 30), (2, 30)), 2: guide(5, (3, 12)), 3: guide(5, (3, 12)), 4: guide(6, (1, 12))})
        self.assertEqual([(e["label"], e["season"]) for e in found["entries"]], [
            ("Temporada 1", 1), ("Temporada 2", 2), ("Temporada 3, parte 1", 3), ("Temporada 3, parte 2", 3), ("", None),
        ])

    def test_short_series_are_never_asked(self):
        api = FakeAniList(anime(1, "Corta", 2020), found=[1])
        _catalog, asked, found = split(api, 1, {})
        self.assertEqual((asked, seen(found)), ([], [("", 1, None, None, 12, 2020)]))

    def test_a_single_season_stays_as_it_was(self):
        api = FakeAniList(anime(1, "Boruto", 2017, episodes=293), found=[1])
        _catalog, _asked, found = split(api, 1, {1: guide(5, (1, 293))})
        self.assertEqual(seen(found), [("", 1, None, None, 293, 2017)])

    def test_without_an_answer_it_stays_as_it_was_and_tries_again(self):
        api = FakeAniList(anime(1, "Larga", 1999, episodes=200), found=[1])
        clock = [0]
        answers = [OSError("sin red"), guide(5, (1, 100), (2, 100))]
        fetch = mock.Mock(side_effect=answers)
        catalog = AnimeCatalog(api, SeasonGuide(fetch, clock=lambda: clock[0]))
        self.assertEqual(len(catalog.collection(1)["entries"]), 1)
        self.assertEqual(len(catalog.collection(1)["entries"]), 1)
        self.assertEqual(fetch.call_count, 1)
        clock[0] = 100
        self.assertEqual(len(catalog.collection(1)["entries"]), 2)

    def test_the_last_season_ends_where_anilist_says(self):
        api = FakeAniList(anime(1, "Cerrada", 1999, episodes=95), found=[1])
        _catalog, _asked, found = split(api, 1, {1: guide(5, (1, 50), (2, 50), (3, 4))})
        self.assertEqual(seen(found), [("Temporada 1", 1, 1, 50, 50, 2001), ("Temporada 2", 2, 51, 95, 45, 2002)])


class NumberingTests(unittest.TestCase):
    def labels(self, *titles):
        nodes = [anime(i, title, 2000 + i, links=[("PREQUEL", i - 1, "TV")] * (i > 1) + [("SEQUEL", i + 1, "TV")] * (i < len(titles))) for i, title in enumerate(titles, 1)]
        found = AnimeCatalog(FakeAniList(*nodes, found=[n["id"] for n in nodes]), SeasonGuide(mock.Mock(side_effect=OSError))).collection(1)
        return [e["label"].replace("Temporada ", "T") for e in found["entries"]]

    def test_the_number_of_a_subtitle_is_a_part(self):
        self.assertEqual(self.labels("Haikyuu", "Haikyuu 2nd Season", "Haikyuu: Karasuno", "Haikyuu TO THE TOP", "Haikyuu TO THE TOP 2"),
                         ["T1", "T2", "T3", "T4, parte 1", "T4, parte 2"])

    def test_a_number_in_the_name_is_not_a_season(self):
        self.assertEqual(self.labels("Lupin III", "Lupin III: Part II", "Lupin III: Part III", "Lupin III: PART 5"), ["T1", "T2", "T3", "T4"])


class BridgeTests(unittest.TestCase):
    def test_only_asks_for_long_series_with_valid_data(self):
        bridge = object.__new__(AurionBridge)
        bridge._catalog = AnimeCatalog(lambda *_: [], SeasonGuide(lambda _id: guide(5, (1, 50), (2, 50))))
        self.assertEqual(bridge.get_volumes(1, 100), [{"season": 1, "first": 1, "last": 50}, {"season": 2, "first": 51, "last": 100}])
        self.assertIsNone(bridge.get_volumes(1)[-1]["last"])
        for bad in ((1, 12), ("1", 100), (True, 100), (-1, None), (1, "100")):
            self.assertEqual(bridge.get_volumes(*bad), [], bad)


class EpisodeTests(unittest.TestCase):
    def test_the_title_is_clean_and_in_spanish_when_there_is_one(self):
        shot = "https://img.test/1.jpg"
        found = read_episodes({"episodes": {
            "1": {"title": {"en": "Hello", "es": "Hola"}, "image": shot, "seasonNumber": 1, "episodeNumber": 1, "overview": "He &amp; she. "},
            "2": {"title": {"en": "3+(&lt;-)1", "es": " "}, "image": "http://img.test/2.jpg"},
            "3": {"title": {"en": "Episode 3"}}, "4": {"title": None}, "5": "roto", "S1": {"title": {"en": "Especial"}},
        }})
        self.assertEqual([(n, one["title"], one["image"]) for n, one in found.items()], [(1, "Hola", shot), (2, "3+(<-)1", ""), (3, "", ""), (4, "", "")])
        self.assertEqual([one["overview"] for one in found.values()], ["He & she.", "", "", ""])
        for broken in (None, [], {"episodes": []}):
            self.assertEqual(read_episodes(broken), {})

    def test_an_episode_is_found_by_either_numbering(self):
        data = guide(1, (1, 50), (2, 50))
        for number, episode in data["episodes"].items():
            episode["title"] = {"en": f"Título {number}"}
        seasons = SeasonGuide(lambda _id: data)
        self.assertEqual(seasons.episode(1, 2, 60)["title"], "Título 60")     # contando desde el principio
        self.assertEqual(seasons.episode(1, 2, 10)["title"], "Título 60")     # contando desde su temporada
        self.assertIsNone(seasons.episode(1, 3, 10))

    def test_without_network_there_is_no_episode(self):
        def fail(_id):
            raise OSError("sin red")
        self.assertIsNone(SeasonGuide(fail).episode(1, 1, 1))


if __name__ == "__main__":
    unittest.main()
