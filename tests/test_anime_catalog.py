import unittest

from core.anime_catalog import AnimeCatalog, read_description, read_season


def anime(node_id, title, year, fmt="TV", links=(), episodes=12, **more):
    return {
        "id": node_id, "format": fmt, "title": {"romaji": title}, "episodes": episodes, "status": "FINISHED",
        "startDate": {"year": year, "month": 1, "day": 1}, "averageScore": 80, "synonyms": [],
        "relations": {"edges": [
            {"relationType": kind, "node": {"id": target, "type": "ANIME", "format": target_format}}
            for kind, target, target_format in links
        ]}, **more,
    }


class FakeAniList:
    def __init__(self, *nodes, found):
        self.nodes = {node["id"]: node for node in nodes}
        self.found = found
        self.calls = 0

    def __call__(self, _query, variables):
        self.calls += 1
        ids = variables["ids"] if "ids" in variables else self.found
        return [self.nodes[i] for i in ids if i in self.nodes]


def labels(group):
    return [(entry["label"], entry["id"]) for entry in group["entries"]]


class ReadSeasonTests(unittest.TestCase):
    def test_reads_the_usual_ways_to_name_a_season(self):
        self.assertEqual(read_season("Shingeki no Kyojin Season 3 Part 2"), (3, 2))
        self.assertEqual(read_season("Mob Psycho 100 II"), (2, None))
        self.assertEqual(read_season("Oshi no Ko 2nd Season"), (2, None))
        self.assertEqual(read_season("Kaguya-sama 3ª temporada"), (3, None))
        self.assertEqual(read_season("The Final Season Part 2"), ("final", 2))

    def test_other_numbers_are_not_seasons(self):
        for title in ("Mob Psycho 100", "Steins;Gate 0", "ONE PIECE", "Naruto Movie 2", "86"):
            self.assertEqual(read_season(title), (None, None), title)


class CatalogTests(unittest.TestCase):
    def test_finds_missing_seasons_and_sorts_them_before_the_extras(self):
        api = FakeAniList(
            anime(1, "Kyojin", 2013, links=[("SEQUEL", 2, "TV"), ("SIDE_STORY", 9, "OVA")]),
            anime(2, "Kyojin Season 2", 2017, links=[("PREQUEL", 1, "TV"), ("SEQUEL", 3, "TV")]),
            anime(3, "Kyojin Season 3", 2018, links=[("PREQUEL", 2, "TV"), ("SEQUEL", 4, "TV")]),
            anime(4, "Kyojin Season 3 Part 2", 2019, links=[("PREQUEL", 3, "TV"), ("SEQUEL", 5, "TV")]),
            anime(5, "Kyojin: The Final Season", 2020, links=[("PREQUEL", 4, "TV"), ("SEQUEL", 6, "SPECIAL")]),
            anime(6, "Kyojin: The Final Season - Kanketsu-hen", 2023, "SPECIAL", [("PREQUEL", 5, "TV")], 1),
            anime(9, "Kyojin OVA", 2014, "OVA", [("PARENT", 1, "TV")]),
            found=[3, 1],
        )
        (group,) = AnimeCatalog(api).search("kyojin")
        self.assertEqual(labels(group), [
            ("Temporada 1", 1), ("Temporada 2", 2), ("Temporada 3, parte 1", 3), ("Temporada 3, parte 2", 4),
            ("Temporada 4, parte 1", 5), ("Temporada 4, parte 2", 6), ("OVA", 9),
        ])
        self.assertEqual(group["matches"], [3, 1])

    def test_a_remake_is_another_anime(self):
        api = FakeAniList(
            anime(1, "Hagane", 2003, links=[("ALTERNATIVE", 2, "TV")]),
            anime(2, "Hagane: Brotherhood", 2009, links=[("ALTERNATIVE", 1, "TV"), ("SIDE_STORY", 3, "MOVIE")]),
            anime(3, "Hagane: Milos", 2011, "MOVIE", [("PARENT", 2, "TV")], 1),
            anime(4, "Hagane: Milos Tokubetsu", 2011, "SPECIAL", [("PARENT", 3, "MOVIE")], 4),
            found=[2, 1, 4, 3],
        )
        groups = AnimeCatalog(api).search("hagane")
        self.assertEqual([labels(group) for group in groups], [
            [("", 2), ("Película", 3), ("Especial", 4)], [("", 1)],
        ])

    def test_a_sequel_with_another_name_is_not_given_a_number(self):
        api = FakeAniList(
            anime(1, "Naruto", 2002, links=[("SEQUEL", 2, "TV")]),
            anime(2, "Naruto: Shippuuden", 2007, links=[("PREQUEL", 1, "TV"), ("SEQUEL", 3, "TV")]),
            anime(3, "Boruto", 2017, links=[("PREQUEL", 2, "TV"), ("SEQUEL", 4, "TV")]),
            anime(4, "Boruto Part 2", 2030, links=[("PREQUEL", 3, "TV")]),
            found=[1],
        )
        (group,) = AnimeCatalog(api).search("naruto")
        self.assertEqual([label for label, _id in labels(group)], ["Temporada 1", "Temporada 2", "Secuela", "Secuela"])

    def test_synonyms_correct_the_count(self):
        api = FakeAniList(
            anime(1, "Kimetsu", 2019, links=[("SEQUEL", 2, "TV")]),
            anime(2, "Kimetsu: Mugen", 2021, links=[("PREQUEL", 1, "TV"), ("SEQUEL", 3, "TV")]),
            anime(3, "Kimetsu: Yuukaku", 2022, links=[("PREQUEL", 2, "TV")], synonyms=["Demon Slayer Season 2"]),
            found=[1],
        )
        (group,) = AnimeCatalog(api).search("kimetsu")
        self.assertEqual([label for label, _id in labels(group)],
                         ["Temporada 1", "Temporada 2, parte 1", "Temporada 2, parte 2"])

    def test_synonyms_that_do_not_fit_are_ignored(self):
        api = FakeAniList(
            anime(1, "Jojo", 2012, links=[("SEQUEL", 2, "TV")]),
            anime(2, "Jojo Part 2", 2013, links=[("PREQUEL", 1, "TV"), ("SEQUEL", 3, "TV")], synonyms=["Jojo Season 2"]),
            anime(3, "Jojo: Stone", 2021, links=[("PREQUEL", 2, "TV")], synonyms=["Jojo Season 6"]),
            found=[1],
        )
        (group,) = AnimeCatalog(api).search("jojo")
        self.assertEqual([label for label, _id in labels(group)],
                         ["Temporada 1, parte 1", "Temporada 1, parte 2", "Temporada 2"])

    def test_keeps_what_it_has_when_anilist_stops_answering(self):
        node = anime(1, "Kyojin", 2013, links=[("SEQUEL", 2, "TV")])

        def ask(_query, variables):
            if "ids" in variables:
                raise OSError("429")
            return [node]

        (group,) = AnimeCatalog(ask).search("kyojin")
        self.assertEqual([entry["id"] for entry in group["entries"]], [1])

    def test_collection_is_remembered(self):
        api = FakeAniList(
            anime(1, "Kyojin", 2013, links=[("SEQUEL", 2, "TV")]),
            anime(2, "Kyojin Season 2", 2017, links=[("PREQUEL", 1, "TV")]), found=[],
        )
        catalog = AnimeCatalog(api)
        self.assertEqual([e["id"] for e in catalog.collection(2)["entries"]], [1, 2])
        calls = api.calls
        self.assertEqual([e["id"] for e in catalog.collection(1)["entries"]], [1, 2])
        self.assertEqual(api.calls, calls)
        self.assertIsNone(catalog.collection(77))


class CardTests(unittest.TestCase):
    def test_the_card_has_what_discord_shows(self):
        api = FakeAniList(anime(1, "Koori", 2026, genres=["Drama"], seasonYear=2026, studios={"nodes": [{"name": "Studio KAI"}]}), anime(2, "Pelada", 2020), found=[])
        catalog = AnimeCatalog(api)
        card = catalog.card(1)
        self.assertEqual((card["score"], card["genres"], card["studio"], card["year"], card["adult"]), (80, ["Drama"], "Studio KAI", 2026, False))
        self.assertEqual((catalog.card(2)["genres"], catalog.card(2)["studio"]), ([], ""))
        self.assertIsNone(catalog.card(3))

    def test_the_description_has_no_tags_spoilers_or_credits(self):
        text = "Koyuki is <i>alone</i>.<br><br>\n~!She dies!~ Then __Minato__ comes &amp; stays.\n<br>(Source: Margaret, translated)"
        self.assertEqual(read_description(text), "Koyuki is alone. Then Minato comes & stays.")
        self.assertEqual(read_description(None), "")


if __name__ == "__main__":
    unittest.main()
