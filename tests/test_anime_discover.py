import os
import tempfile
import unittest
from datetime import date

from core.anime_discover import AnimeDiscover, describe, label_of, one_per_anime, rank


def anime(node_id, title, year=2020, kind="TV", links=(), **more):
    return {
        "id": node_id, "type": "ANIME", "format": kind, "status": "FINISHED", "averageScore": 80,
        "title": {"romaji": title, "english": None}, "synonyms": [],
        "coverImage": {"extraLarge": f"https://img/{node_id}.jpg"}, "startDate": {"year": year, "month": 1, "day": 5},
        "relations": {"edges": [{"relationType": how, "node": {"id": i, "type": "ANIME", "format": "TV"}} for how, i in links]},
        **more,
    }


def source(title, *votes):
    return {"title": {"romaji": title}, "recommendations": {"nodes": [{"rating": n, "mediaRecommendation": node} for node, n in votes]}}


class RankTests(unittest.TestCase):
    def test_every_owned_anime_weighs_the_same_and_reasons_are_kept(self):
        shared, popular, small = anime(1, "Compartido"), anime(2, "Popular"), anime(3, "Pequeño")
        ranked = rank([source("A", (popular, 5000), (shared, 4000)), source("B", (small, 10), (shared, 9))])
        self.assertEqual(ranked[0][0]["id"], 1)
        self.assertEqual(ranked[0][1], ["B", "A"])

    def test_negative_adult_and_missing_recommendations_are_ignored(self):
        self.assertEqual(rank([source("A", (anime(1, "X"), -3), (anime(2, "Y", isAdult=True), 5), (None, 9))]), [])

    def test_only_the_first_season_of_each_anime_is_proposed(self):
        fourth = anime(4, "Heroes 4", 2019, links=[("PREQUEL", 3)])
        third = anime(3, "Heroes 3", 2018, links=[("PREQUEL", 1), ("SEQUEL", 4)])
        first = anime(1, "Heroes", 2016, links=[("SEQUEL", 3)])
        other = anime(9, "Otro")
        chosen = one_per_anime([(fourth, ["A"]), (other, ["A"]), (third, ["B"])], {1: first})
        self.assertEqual([(node["id"], why) for node, why in chosen], [(1, ["A", "B"]), (9, ["A"])])


class LabelTests(unittest.TestCase):
    def test_labels(self):
        self.assertEqual(label_of(anime(1, "Algo 2nd Season")), "Temporada 2")
        self.assertEqual(label_of(anime(1, "Algo: Kai", links=[("PREQUEL", 2)])), "Nueva temporada")
        self.assertEqual(label_of(anime(1, "Algo")), "Serie nueva")
        self.assertEqual(label_of(anime(1, "Algo", kind="MOVIE")), "Película")
        self.assertEqual(label_of(anime(1, "Algo", kind="OVA")), "OVA")

    def test_dates_are_never_guessed(self):
        self.assertEqual(describe(anime(1, "Algo", startDate={"year": 2027, "month": 1, "day": None}))["date"], "")
        late = describe(anime(1, "Algo", airingSchedule={"nodes": [{"episode": 1, "airingAt": 55}]}))
        self.assertEqual((late["date"], late["at"]), ("2020-01-05", 55))
        self.assertIsNone(describe(anime(1, "Algo", airingSchedule={"nodes": [{"episode": 4, "airingAt": 55}]}))["at"])


class FakeAniList:
    def __init__(self):
        self.queries = []
        self.is_down = False
        self.clean = {}
        self.clock = 1_000_000

    def __call__(self, query, variables):
        self.queries.append(query)
        if self.is_down:
            raise OSError("sin red")
        if "recommendations" in query:
            return {"Page": {"media": [source("Mío", (anime(2, "Mío 2nd Season"), 90), (anime(7, "Nuevo"), 50), (anime(8, "Quitado"), 40))]}}
        if "TRENDING_DESC" in query:
            return {"Page": {"media": [anime(5, "De moda")]}}
        if "$t0" in query:
            found = {"Mio!": anime(1, "Mío"), **self.clean}
            return {f"p{i}": {"media": [found[name]] if name in found else []} for i, name in enumerate(variables.values())}
        if "startDate_greater" in query:
            data = {"p1": {"media": [anime(2, "Mío 2nd Season"), anime(6, "Sin día", startDate={"year": 2027, "month": 1})]}, "p2": {"media": []}, "next": {"media": []}}
            if "mine:" in query:
                data["mine"] = {"airingSchedules": [{"episode": 3, "airingAt": 99, "media": anime(1, "Mío")}]}
            return data
        if "airingSchedules" in query:
            return {"p1": {"airingSchedules": [{"episode": 1, "airingAt": 9, "media": anime(4, "Adulto", isAdult=True)}, {"episode": 2, "airingAt": 10, "media": anime(1, "Mío")}]}, "p2": {"airingSchedules": []}}
        return {"Page": {"media": [anime(i, "Mío" if i == 1 else "Mío 2", links=[("SEQUEL", 2)] if i == 1 else [("PREQUEL", 1)]) for i in variables["ids"] if i in (1, 2)]}}


class DiscoverTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.file = os.path.join(folder.name, "cache.json")
        self.net = FakeAniList()
        self.discover = self.open()

    def open(self):
        return AnimeDiscover(self.file, ask=self.net, now=lambda: self.net.clock)

    def test_never_proposes_what_is_owned_or_dismissed(self):
        data = self.discover.suggestions(["Mio!", "No existe"], hidden=[8])
        self.assertEqual([(item["id"], item["why"]) for item in data["for_you"]], [(7, ["Mío"])])
        self.assertEqual([item["id"] for item in data["trending"]], [5])

    def test_without_anime_there_is_nothing_personal(self):
        data = self.discover.suggestions([])
        self.assertEqual((data["for_you"], len(data["trending"])), ([], 1))
        self.assertFalse(any("recommendations" in query for query in self.net.queries))

    def test_recognises_a_name_that_windows_changed(self):
        # La carpeta de «Mío: Uno/Dos» se llama «Mío_ Uno_Dos»
        self.net.clean = {"Mío_ Uno_Dos": anime(1, "Mío: Uno/Dos")}
        self.assertEqual([item["id"] for item in self.discover.suggestions(["Mío_ Uno_Dos"])["for_you"]], [7, 8])

    def test_answers_from_disk_and_survives_without_network(self):
        first = self.discover.suggestions(["Mio!"])
        asked = len(self.net.queries)
        again = self.open()
        self.assertEqual(again.suggestions(["Mio!"]), first)
        self.assertEqual(len(self.net.queries), asked)
        self.net.is_down = True
        self.net.clock += 21 * 3600
        self.assertEqual(again.suggestions(["Mio!"]), first)
        with self.assertRaises(OSError):
            again.day(date(2027, 1, 1), ["Mio!"])

    def test_month_marks_what_belongs_to_owned_anime(self):
        data = self.discover.month(2027, 1, ["Mio!"])
        self.assertEqual([(item["id"], item["owned"], item["label"]) for item in data["premieres"]], [(2, True, "Temporada 2")])
        self.assertEqual([item["id"] for item in data["undated"]], [6])
        self.assertEqual([(item["episode"], item["owned"]) for item in data["mine"]], [(3, True)])

    def test_day_hides_adult_anime(self):
        self.assertEqual([item["episode"] for item in self.discover.day(date(2027, 1, 1), ["Mio!"])], [2])


if __name__ == "__main__":
    unittest.main()
