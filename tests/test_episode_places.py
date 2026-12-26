"""Las webs cortan las series a su manera: cada episodio tiene que acabar en su temporada de verdad."""
import unittest
from unittest import mock

from core.bridge import AurionBridge
from core.episode_places import entry_of_page, likeness, place, place_from, read_layout


def season(number, episodes, part=None, **extra):
    return {"kind": "season", "season": number, "part": part, "episodes": episodes, "released": True, **extra}


def layout(*rows):
    return read_layout([{"season": s, "first": a, "last": b} for s, a, b in rows])


class PlaceTests(unittest.TestCase):
    def test_a_web_that_cuts_one_season_in_two_and_keeps_counting(self):
        """Shangri-La Frontier en VerAnime: 1-13, 14-25 y 26-50 son dos temporadas de 25."""
        entries = [season(1, 25), season(2, 25), season(3, None, released=False)]
        found = place(entries, layout((1, 1, 13), (2, 14, 25), (3, 26, 50)), [(1, 1), (1, 13), (2, 14), (2, 25), (3, 26), (3, 50)])
        self.assertEqual(found, [(0, 1, 1), (0, 1, 13), (0, 1, 14), (0, 1, 25), (1, 2, 1), (1, 2, 25)])

    def test_the_same_cut_starting_again_each_time(self):
        entries = [season(1, 25), season(2, 25)]
        found = place(entries, layout((1, 1, 13), (2, 1, 12), (3, 1, 25)), [(2, 1), (3, 1)])
        self.assertEqual(found, [(0, 1, 14), (1, 2, 1)])

    def test_everything_in_a_single_season(self):
        self.assertEqual(place([season(1, 25), season(2, 25)], layout((1, 1, 50)), [(1, 25), (1, 26)]), [(0, 1, 25), (1, 2, 1)])

    def test_equal_seasons_stay_as_they_are(self):
        """Jujutsu Kaisen: 24, 23 y 12."""
        entries = [season(1, 24), season(2, 23), season(3, 12)]
        self.assertEqual(place(entries, layout((1, 1, 24), (2, 1, 23), (3, 1, 12)), [(1, 24), (2, 1), (3, 12)]), [(0, 1, 24), (1, 2, 1), (2, 3, 12)])
        self.assertEqual(place(entries, layout((1, 1, 24), (2, 1, 23), (3, 1, 4)), [(3, 4)]), [(2, 3, 4)], "en emisión")

    def test_a_season_with_parts_keeps_counting(self):
        """Ataque a los Titanes: la 3 tiene 12 y 10; la 4, 16, 12, 1 y 1."""
        entries = [season(1, 25), season(2, 12), season(3, 12, 1), season(3, 10, 2), season(4, 16, 1), season(4, 12, 2), season(4, 1, 3), season(4, 1, 4)]
        cut = layout((1, 1, 25), (2, 1, 12), (3, 1, 22), (4, 1, 30))
        self.assertEqual(place(entries, cut, [(3, 12), (3, 13), (3, 22), (4, 17), (4, 30)]), [(2, 3, 12), (3, 3, 13), (3, 3, 22), (5, 4, 17), (7, 4, 30)])

    def test_a_web_that_counts_each_part_as_a_season(self):
        """Kimetsu no Yaiba: valen las temporadas de la web, que son las de Plex y Jellyfin."""
        entries = [season(1, 26), season(2, 7, 1), season(2, 11, 2), season(3, 11), season(4, 8)]
        cut = layout((1, 1, 26), (2, 1, 7), (3, 1, 11), (4, 1, 11), (5, 1, 8))
        self.assertEqual(place(entries, cut, [(2, 7), (3, 1), (4, 1), (5, 8)]), [(1, 2, 7), (2, 3, 1), (3, 4, 1), (4, 5, 8)])

    def test_a_long_series_keeps_its_numbers(self):
        """One Piece ya viene repartida y cuenta de corrido."""
        entries = [season(1, 61, first=1, last=61), season(2, 16, first=62, last=77), season(3, None, first=78, last=None)]
        self.assertEqual(place(entries, layout((1, 1, 61), (2, 62, 77), (3, 78, 1180)), [(1, 61), (2, 62), (3, 1180)]), [(0, 1, 61), (1, 2, 62), (2, 3, 1180)])

    def test_what_nobody_knows(self):
        self.assertEqual(place([], layout((1, 1, 12)), [(1, 1)]), [None])
        self.assertEqual(place([season(1, 12)], [], [(1, 1)]), [None])
        self.assertEqual(place([season(1, 12)], layout((1, 1, 12), (7, 1, 9)), [(1, 3), (7, 1)]), [(0, 1, 3), None])
        self.assertEqual(place([season(1, 12)], layout((1, 1, 14)), [(1, 14)]), [(0, 1, 14)], "la web tiene más de los que AniList dice")

    def test_a_layout_that_makes_no_sense_is_ignored(self):
        for wrong in (None, [], "x", [1], [{"season": 1}], [{"season": 1, "first": 5, "last": 2}], [{"season": True, "first": 1, "last": 2}],
                      [{"season": 1, "first": 1, "last": 2}] * 2, [{"season": 1, "first": 1, "last": 10 ** 9}]):
            self.assertEqual(read_layout(wrong), [])

    def test_the_long_name_of_the_web_is_the_same_series(self):
        long_name = "Shangri-La Frontier: Kusoge Hunter, Kamige ni Idoman to su"
        self.assertGreater(likeness(long_name, ["Shangri-La Frontier"]), 0.8)
        self.assertLess(likeness("Uzumaki", ["Naruto Shippuuden"]), 0.1)
        self.assertLess(likeness("Look Back", ["Back Street Girls"]), 0.6)


def named(title, entry, alt="", synonyms=()):
    return {**entry, "title": title, "alt_title": alt, "synonyms": list(synonyms)}


class PageTests(unittest.TestCase):
    """JKAnime, TioAnime, MonosChinos, AnimeAV1 y AnimeFLV tienen una página por temporada."""
    TITANS = [named("Shingeki no Kyojin", season(1, 25), "Attack on Titan"), named("Shingeki no Kyojin Season 2", season(2, 12)),
              named("Shingeki no Kyojin Season 3", season(3, 12, 1)), named("Shingeki no Kyojin Season 3 Part 2", season(3, 10, 2))]
    DEMONS = [named("Kimetsu no Yaiba", season(1, 26), "Demon Slayer"), named("Kimetsu no Yaiba: Mugen Ressha-hen (TV)", season(2, 7, 1)),
              named("Kimetsu no Yaiba: Yuukaku-hen", season(2, 11, 2)), named("Kimetsu no Yaiba: Katanakaji no Sato-hen", season(3, 11)),
              named("Kimetsu no Yaiba Movie: Mugen Ressha-hen", {"kind": "extra", "season": None, "episodes": 1, "released": True})]

    def places(self, title, entries, first, last, *numbers):
        at = entry_of_page(title, entries)
        return at if at is None else place_from(entries, at, layout((1, first, last)), [(1, number) for number in numbers])

    def test_the_title_says_which_season_the_page_is(self):
        self.assertEqual(self.places("Shingeki no Kyojin 2nd Season", self.TITANS, 1, 12, 1, 12), [(1, 2, 1), (1, 2, 12)])
        self.assertEqual(self.places("Shingeki no Kyojin Season 3 Part 2", self.TITANS, 1, 10, 1, 10), [(3, 3, 13), (3, 3, 22)])
        self.assertEqual(self.places("Shingeki no Kyojin Season 3", self.TITANS, 1, 22, 12, 13), [(2, 3, 12), (3, 3, 13)], "las dos partes juntas")

    def test_the_first_season_and_whole_series_are_placed_as_always(self):
        for title in ("Shingeki no Kyojin", "Shingeki no Kyojin (TV)", "Otra cosa", "Otra cosa 2nd Season", ""):
            self.assertIsNone(entry_of_page(title, self.TITANS), title)

    def test_an_arc_with_its_own_name_starts_at_one(self):
        self.assertEqual(self.places("Kimetsu no Yaiba: Yuukaku-hen", self.DEMONS, 1, 11, 1, 11), [(2, 2, 1), (2, 2, 11)])
        self.assertEqual(entry_of_page("Kimetsu no Yaiba: Mugen Ressha-hen", self.DEMONS), 1, "la serie, no la película")
        self.assertEqual(self.places("Kimetsu no Yaiba Movie: Mugen Ressha-hen", self.DEMONS, 0, 0, 0), [(4, 1, 1)])

    def test_a_season_that_keeps_counting(self):
        entries = [named("Shangri-La Frontier", season(1, 25)), named("Shangri-La Frontier 2nd Season", season(2, 25))]
        self.assertEqual(self.places("Shangri-La Frontier 2nd Season", entries, 26, 50, 26, 50), [(1, 2, 1), (1, 2, 25)])
        long = [named("One Piece", season(1, 61, first=1, last=61)), named("One Piece", season(2, 16, first=62, last=77))]
        self.assertIsNone(entry_of_page("One Piece", long))


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.bridge = object.__new__(AurionBridge)
        entries = [{"id": 1, "title": "Shangri-La Frontier", **season(1, 25)}, {"id": 2, "title": "Shangri-La Frontier 2nd Season", **season(2, 25)}]
        self.bridge._catalog = mock.MagicMock()
        self.bridge._catalog.search.return_value = [{"entries": entries, "matches": [2]}]
        self.bridge._catalog.collection.return_value = {"title": "Shangri-La Frontier", "entries": entries}
        self.cut = [{"season": 1, "first": 1, "last": 13}, {"season": 2, "first": 14, "last": 25}, {"season": 3, "first": 26, "last": 50}]

    def test_the_whole_series_at_once(self):
        plan = self.bridge.plan_episodes("Shangri-La Frontier: Kusoge Hunter", self.cut, [[2, 14], [3, 26]])
        self.assertEqual((plan["places"], plan["isSure"]), ([(0, 1, 14), (1, 2, 1)], True))

    def test_a_page_of_the_second_season(self):
        cut = [{"season": 1, "first": 1, "last": 25}]
        plan = self.bridge.plan_episodes("Shangri-La Frontier 2nd Season", cut, [[1, 1], [1, 25]])
        self.assertEqual((plan["places"], plan["isSure"]), ([(1, 2, 1), (1, 2, 25)], True))
        plan = self.bridge.plan_episodes("Shangri-La Frontier", cut, [[1, 1]])
        self.assertEqual(plan["places"], [(0, 1, 1)])

    def test_another_series_chosen_by_hand(self):
        self.bridge.plan_episodes("Shangri-La Frontier", self.cut, [[1, 1]], 77)
        self.bridge._catalog.search.assert_not_called()
        self.bridge._catalog.collection.assert_called_with(77)

    def test_without_answer_there_is_no_plan(self):
        self.bridge._catalog.search.side_effect = OSError("sin red")
        self.assertIsNone(self.bridge.plan_episodes("Shangri-La", self.cut, [[1, 1]]))
        for wrong in ((None, self.cut, [[1, 1]]), ("Serie", [], [[1, 1]]), ("Serie", self.cut, []), ("Serie", self.cut, [[1, 1]], "x")):
            self.assertIsNone(self.bridge.plan_episodes(*wrong))

    def test_the_same_page_does_not_ask_twice(self):
        for _ in range(3):
            self.bridge.plan_episodes("Shangri-La Frontier", self.cut, [[1, 1]])
        self.bridge._catalog.search.assert_called_once()

    def test_the_series_a_web_says_is_cleaned(self):
        web = {"title": "  Shangri-La \n Frontier ", "season": 2, "episode": 14, "layout": self.cut, "extra": "x"}
        self.assertEqual(AurionBridge._web_series(web), {"title": "Shangri-La Frontier", "season": 2, "episode": 14, "layout": self.cut})
        for wrong in (None, "x", {**web, "title": 3}, {**web, "episode": 99}, {**web, "season": True}, {**web, "layout": "x"}, {**web, "episode": "14"}):
            self.assertIsNone(AurionBridge._web_series(wrong))


def volume(anime_id, title, number, first, last):
    return {"id": anime_id, "title": title, "label": f"Temporada {number}", **season(number, last - first + 1 if last else None, first=first, last=last)}


class GuideTests(unittest.TestCase):
    """AniList junta Naruto, Shippuuden y Boruto: tres series que empiezan a contar en 1."""
    NARUTO = [
        volume(20, "NARUTO", 1, 1, 35), volume(20, "NARUTO", 2, 36, 220),
        volume(1735, "NARUTO: Shippuuden", 1, 1, 32), volume(1735, "NARUTO: Shippuuden", 2, 33, 500),
        {"id": 97938, "title": "BORUTO: NARUTO NEXT GENERATIONS", "label": "", **season(None, 293)},
        {"id": 442, "title": "NARUTO: La película", "label": "Película", "kind": "extra", "season": None, "episodes": 1},
    ]

    def guide(self, title, count, active="", number=1, entries=None):
        bridge = object.__new__(AurionBridge)
        entries = entries or self.NARUTO
        bridge.config = {"anime": {"active_title": active, "season": number}}
        bridge._catalog = mock.MagicMock()
        bridge._catalog.search.return_value = [{"entries": entries, "matches": [entries[0]["id"]]}]
        bridge._catalog.collection.return_value = {"title": "x", "entries": entries}
        self.data = {"title": title, "layout": [{"season": 1, "first": 1, "last": count}], "episodes": [[1, n] for n in range(1, count + 1)]}
        self.plan = bridge.plan_episodes(self.data["title"], self.data["layout"], self.data["episodes"])
        return bridge.guide_page(self.data)

    def test_marks_the_season_chosen_in_aurion(self):
        first = self.guide("Naruto", 220, "NARUTO", 1)
        self.assertEqual([group["label"] for group in first["groups"]], ["Temporada 1", "Temporada 2"])
        self.assertEqual((first["places"].count(0), first["places"].index(1), first["marked"], first["isChosen"]), (35, 35, [0], True))
        self.assertEqual(self.guide("Naruto", 220, "NARUTO", 2)["marked"], [1])

    def test_another_series_in_aurion_does_not_choose(self):
        for active, number in (("BLEACH", 2), ("NARUTO: Shippuuden", 2), ("NARUTO", 9), ("", 2), (None, None), ("NARUTO", True)):
            found = self.guide("Naruto", 220, active, number)
            self.assertEqual((found["marked"], found["isChosen"]), ([0], False), (active, number))

    def test_a_series_on_air_starts_at_its_last_season(self):
        entries = [volume(21, "ONE PIECE", 1, 1, 61), volume(21, "ONE PIECE", 2, 62, None)]
        self.assertEqual(self.guide("One Piece", 1180, entries=entries)["marked"], [1])

    def test_a_sequel_counts_from_one(self):
        found = self.guide("Naruto Shippuuden", 500, "NARUTO: Shippuuden", 2)
        self.assertEqual((self.plan["places"][0], self.plan["places"][32], self.plan["places"][-1]), ((2, 1, 1), (3, 2, 33), (3, 2, 500)))
        self.assertEqual((len(found["groups"]), found["marked"], found["isChosen"]), (2, [1], True))
        self.guide("Boruto: Naruto Next Generations", 293)
        self.assertEqual((self.plan["places"][0], self.plan["places"][-1]), ((4, 1, 1), (4, 1, 293)))

    def test_the_first_series_does_not_run_into_the_next(self):
        ball = [volume(223, "Dragon Ball", n, first, last) for n, first, last in ((1, 1, 13), (2, 14, 153))]
        entries = ball + [volume(813, "Dragon Ball Z", n, first, last) for n, first, last in ((1, 1, 39), (2, 40, 291))]
        self.guide("Dragon Ball", 153, entries=entries)
        self.assertEqual((self.plan["places"][13], self.plan["places"][-1]), ((1, 2, 14), (1, 2, 153)))
        self.guide("Dragon Ball Z", 291, entries=entries)
        self.assertEqual((self.plan["places"][0], self.plan["places"][-1]), ((2, 1, 1), (3, 2, 291)))

    def test_a_web_that_cuts_a_series_without_seasons(self):
        cut = [{"season": 1, "first": 1, "last": 52}, {"season": 2, "first": 1, "last": 60}]
        bridge = object.__new__(AurionBridge)
        bridge._catalog = mock.MagicMock()
        bridge._catalog.search.return_value = [{"entries": self.NARUTO, "matches": [97938]}]
        bridge._catalog.collection.return_value = {"title": "x", "entries": self.NARUTO}
        plan = bridge.plan_episodes("Boruto: Naruto Next Generations", cut, [[1, 1], [2, 1]])
        self.assertEqual(plan["places"], [(4, 1, 1), (4, 1, 53)])

    def test_a_season_with_its_own_entry(self):
        titans = [{"id": n, "title": "Shingeki no Kyojin" + (f" Season {n}" if n > 1 else ""), "label": f"Temporada {n}", **season(n, size)} for n, size in ((1, 25), (2, 12))]
        found = self.guide("Shingeki no Kyojin", 37, "Shingeki no Kyojin", 2, titans)
        self.assertEqual((found["marked"], found["isChosen"], found["places"].count(1)), ([1], True, 12))

    def test_when_unsure_the_web_is_left_as_it_is(self):
        self.assertIsNone(self.guide("Otra cosa distinta", 12))
        bridge = object.__new__(AurionBridge)
        bridge.config = {}
        for wrong in ({}, {"title": 3}, {**self.data, "layout": "x"}, {**self.data, "episodes": None}):
            self.assertIsNone(bridge.guide_page(wrong))


if __name__ == "__main__":
    unittest.main()
