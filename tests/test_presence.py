import json
import os
import struct
import sys
import tempfile
import threading
import unittest
import uuid
from unittest.mock import patch

from core import now_playing, presence
from core.database import AurionDatabase
from core.discord_link import DiscordLink, DiscordRefused
from core.presence import Presence, build_activity, guess, lines, picture, show_name


def entry(number, title, season=1, kind="season", episodes=12, alt_title="", synonyms=()):
    return {"id": number, "title": title, "alt_title": alt_title, "synonyms": list(synonyms), "season": season, "kind": kind, "episodes": episodes}


KOORI = [{"title": "Koori no Jouheki", "matches": [1], "entries": [entry(1, "Koori no Jouheki"), entry(2, "Koori no Jouheki 2nd Season", 2)]}]


class FakeCatalog:
    def __init__(self):
        self.asked, self.is_down, self.overview = [], False, ""
        self.cards = {
            1: {"id": 1, "title": "Koori no Jouheki", "image": "https://s4.anilist.co/1.jpg", "format": "TV", "episodes": 12, "adult": False, "genres": [], "about": ""},
            2: {"id": 2, "title": "Koori no Jouheki 2nd Season", "image": "https://s4.anilist.co/2.jpg", "format": "TV", "episodes": 13, "adult": False, "genres": ["Drama"], "score": 83, "about": "The anime."},
            9: {"id": 9, "title": "Otra cosa", "image": "https://s4.anilist.co/9.jpg", "format": "TV", "adult": True},
        }

    def search(self, query):
        self.asked.append(query)
        if self.is_down:
            raise OSError("sin red")
        return KOORI if "Koori" in query else []

    def card(self, number):
        if self.is_down:
            raise OSError("sin red")
        return self.cards.get(number)

    def episode(self, anime_id, season, number):
        return {"title": f"Capítulo {anime_id}", "image": "https://artworks.thetvdb.com/a.jpg", "overview": self.overview} if number == 2 else None


class FakeSpanish:
    def __init__(self):
        self.asked, self.answer = [], ""

    def of(self, text):
        self.asked.append(text)
        return self.answer


class FakeEyes:
    def __init__(self):
        self.mpv, self.titles = None, []

    def read_mpv(self):
        return dict(self.mpv) if self.mpv else None

    def read_titles(self):
        return self.titles


class FakeLink:
    def __init__(self):
        self.is_open, self.sent, self.fails, self.renames = False, [], None, True

    def connect(self):
        if self.fails:
            raise self.fails
        self.is_open = True

    def show(self, activity):
        self.sent.append(activity)
        return {"name": activity.get("name") if self.renames else "Aurion"}

    def close(self):
        self.is_open = False


class PresenceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = os.path.join(folder.name, "animes")
        self.outside = os.path.join(folder.name, "Vacaciones.mp4")
        self.own = self.add("Koori no Jouheki", "Temporada 2", "Koori no Jouheki 2nd Season - Ep 2.mp4")
        self.foreign = self.add("Koori no Jouheki", "Temporada 2", "Koori no Jouheki 05.mkv")
        self.odd = self.add("Serie rara", "Serie rara 01.mkv")
        with patch.object(AurionDatabase, "__init__", lambda one: None):
            self.db = AurionDatabase()
        self.db.db_path = os.path.join(folder.name, "a.db")
        self.db._lock = threading.RLock()
        with patch("builtins.print"):
            self.db._init_db()
        self.catalog, self.eyes, self.link = FakeCatalog(), FakeEyes(), FakeLink()
        self.answer, self.now, self.told, self.picture = True, 1000.0, [], "cover"
        self.spanish = FakeSpanish()
        self.presence = Presence(
            self.db, self.catalog, lambda: self.root, lambda: self.answer, self.told.append,
            app_id="1", link=self.link, eyes=self.eyes, clock=lambda: self.now, picture=lambda: self.picture, spanish=self.spanish,
        )

    def add(self, *parts):
        path = os.path.join(self.root, *parts)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as file:
            file.write(b"x" * 5000)     # la carpeta no cuenta los vacíos
        return path

    def watch(self, path, position=60.0, paused=False, after=10):
        self.now += after
        self.eyes.mpv = path and {"path": path, "position": position, "duration": 1440.0, "paused": paused, "speed": 1.0}
        with patch("builtins.print"):
            self.presence.step()
        return self.presence.state

    def test_an_episode_of_the_folder_is_shown_with_its_season_and_its_links(self):
        state = self.watch(self.own)
        self.assertEqual((state["discord"], state["playing"]["status"]), ("on", "ok"))
        card = self.link.sent[-1]
        self.assertEqual((card["type"], card["name"], card["details"]), (3, "Koori no Jouheki", "Temporada 2"))
        self.assertEqual(card["state"], "Episodio 2 / 13")
        self.assertEqual(card["timestamps"], {"start": 950, "end": 2390})
        self.assertEqual(card["assets"]["large_image"], "https://s4.anilist.co/2.jpg")
        self.assertEqual(card["details_url"], "https://anilist.co/anime/2")
        self.assertEqual(len(card["buttons"]), 2)
        self.assertTrue(all(len(button["label"]) <= 32 for button in card["buttons"]))

    def test_personal_videos_are_never_looked_up_or_shown(self):
        open(self.outside, "wb").close()
        self.assertIsNone(self.watch(self.outside)["playing"])
        self.eyes.titles = ["Vacaciones"]
        self.assertIsNone(self.watch(None)["playing"])
        self.assertEqual((self.link.sent, self.catalog.asked), ([], []))

    def test_nothing_leaves_until_the_person_says_yes_and_no_stops_even_looking(self):
        self.answer = None
        self.assertEqual(self.watch(self.own)["playing"]["title"], "Koori no Jouheki")
        self.assertFalse(self.link.is_open)
        self.answer = False
        self.eyes.read_mpv = self.fail
        with patch("builtins.print"):
            self.presence.step()
        self.assertIsNone(self.presence.state["playing"])

    def test_a_doubtful_series_waits_for_an_answer_and_is_asked_only_once(self):
        state = self.watch(self.foreign)
        self.assertEqual((state["playing"]["status"], state["playing"]["id"]), ("confirm", 2))
        self.assertEqual(self.link.sent, [])
        self.assertTrue(self.presence.choose(state["playing"]["key"], 2))
        self.assertEqual(self.watch(self.foreign)["playing"]["status"], "ok")
        self.assertEqual((self.link.sent[-1]["details"], self.link.sent[-1]["state"]), ("Temporada 2", "Episodio 5 / 13"))
        self.assertEqual(len(self.catalog.asked), 1)

    def test_an_unknown_series_can_be_written_by_hand_or_hidden(self):
        key = self.watch(self.odd)["playing"]["key"]
        self.assertEqual(self.presence.state["playing"]["status"], "unknown")
        self.assertFalse(self.presence.choose(key, 12345))
        self.assertTrue(self.presence.choose(key, None))
        self.assertEqual(self.watch(self.odd)["playing"]["status"], "hidden")
        self.assertTrue(self.presence.choose(key, 1))
        self.assertEqual(self.watch(self.odd)["discord"], "on")

    def test_adult_titles_are_never_shown(self):
        key = self.watch(self.odd)["playing"]["key"]
        self.presence.choose(key, 9)
        self.assertEqual(self.watch(self.odd)["playing"]["status"], "hidden")
        self.db.tag_episode(self.own, 9, 1, 1)
        self.assertEqual(self.watch(self.own)["playing"]["status"], "hidden")
        self.assertEqual(self.link.sent, [])

    def test_what_aurion_downloaded_is_known_without_searching(self):
        self.db.tag_episode(self.odd, 1, 3, 40)
        self.watch(self.odd)
        self.assertEqual((self.link.sent[-1]["details"], self.link.sent[-1]["state"]), ("Temporada 3", "Episodio 40"))
        self.assertEqual(self.catalog.asked, [])

    def test_the_picture_can_be_the_scene_of_the_episode(self):
        self.watch(self.own)
        self.picture = "scene"
        self.assertEqual(self.watch(self.own)["picture"], "scene")
        self.assertIn("thetvdb", self.link.sent[-1]["assets"]["large_image"])
        self.db.tag_episode(self.odd, 1, 1, 7)      # sin escena: la portada
        self.watch(self.odd)
        self.assertEqual(self.link.sent[-1]["assets"]["large_image"], "https://s4.anilist.co/1.jpg")
        self.assertEqual(self.link.sent[-1]["details"], "Temporada 1")

    @patch.object(presence, "TURN", 20)
    def test_both_pictures_take_turns_without_moving_the_bar(self):
        self.picture = "both"
        for position in (60, 81, 99):
            self.watch(self.own, position, after=20)
        self.assertEqual(["thetvdb" in one["assets"]["large_image"] for one in self.link.sent], [True, False, True])
        self.assertEqual(len({one["timestamps"]["start"] for one in self.link.sent}), 1)
        self.watch(self.own, 140, paused=True, after=20)
        count = len(self.link.sent)
        for _ in range(3):
            self.watch(self.own, 140, paused=True, after=20)
        self.assertEqual(len(self.link.sent), count)        # en pausa se queda quieta

    def test_the_synopsis_shows_over_the_picture(self):
        self.catalog.overview = "Koyuki asks him."
        self.spanish.answer = "Tras reflexionar sobre su propia soledad, Koyuki le pregunta por sus sentimientos."
        playing = self.watch(self.own)["playing"]
        self.assertEqual((playing["below"], playing["third"]), ("Temporada 2", "Episodio 2 / 13"))
        self.assertEqual(self.link.sent[-1]["assets"]["large_text"], self.spanish.answer)
        self.watch(self.own, 180, after=120)
        self.assertEqual(len(self.link.sent), 1)        # nada rota: no se vuelve a mandar
        self.assertEqual(set(self.spanish.asked), {"Koyuki asks him."})
        self.catalog.overview = ""      # sin la del capítulo, la del anime
        self.watch(self.own, 190)
        self.assertEqual(self.spanish.asked[-1], "The anime.")
        self.spanish.answer = "Una frase muy larga. " * 20
        self.watch(self.own, 200)
        shown = self.link.sent[-1]["assets"]["large_text"]
        self.assertTrue(100 < len(shown) <= 128 and shown.endswith("…"), shown)
        self.spanish.answer = ""
        self.watch(self.own, 210)
        self.assertEqual(self.link.sent[-1]["assets"]["large_text"], "Ver en AniList")

    def test_nothing_is_translated_before_the_person_says_yes(self):
        self.answer = None
        self.watch(self.own)
        self.assertEqual(self.spanish.asked, [])

    def test_a_card_saved_by_the_first_version_learns_its_episodes(self):
        self.db.tag_episode(self.own, 2, 2, 2)
        self.db.set_show("id:2", {name: value for name, value in self.catalog.cards[2].items() if name not in ("episodes", "about")})
        self.catalog.is_down = True
        self.assertEqual(self.watch(self.own)["playing"]["third"], "Episodio 2")
        self.catalog.is_down = False
        self.presence._waiting.clear()
        self.assertEqual(self.watch(self.own)["playing"]["third"], "Episodio 2 / 13")
        self.assertEqual(self.db.get_show("id:2")["episodes"], 13)

    @patch.object(presence, "TURN", 10 ** 9)
    def test_only_real_changes_are_sent(self):
        self.watch(self.own, 60)
        self.watch(self.own, 70)
        self.watch(self.own, 80)
        self.assertEqual(len(self.link.sent), 1)
        self.watch(self.own, 600)                       # un salto
        self.watch(self.own, 600, paused=True, after=1)  # demasiado pronto: espera al siguiente
        self.assertEqual(len(self.link.sent), 2)
        self.watch(self.own, 600, paused=True)
        self.assertEqual(self.link.sent[-1]["state"], "Episodio 2 / 13 · ⏸ En pausa")
        stopped = lambda: (self.link.sent[-1]["timestamps"]["end"] - self.link.sent[-1]["timestamps"]["start"], self.link.sent[-1]["timestamps"]["end"] < self.now - 60)
        self.assertEqual(stopped(), (600, True))        # una barra que ya acabó: no se mueve
        self.watch(self.own, 600, paused=True, after=5)
        self.watch(self.own, 600, paused=True, after=60)
        self.assertEqual(len(self.link.sent), 3)
        self.assertEqual(self.watch(self.own, 723.9, paused=True)["playing"]["third"], "Episodio 2 / 13 · ⏸ En pausa")    # se mueve estando parado
        self.assertEqual(self.link.sent[-1]["state"], "Episodio 2 / 13 · ⏸ En pausa")
        self.assertEqual((stopped(), self.told[-1]["playing"]["position"]), ((723, True), 723.9))
        self.watch(self.own, 726, after=5)                      # sigue: la barra vuelve en su sitio
        self.assertEqual((self.link.sent[-1]["state"], self.link.sent[-1]["timestamps"]["start"]), ("Episodio 2 / 13", int(self.now) - 726))
        self.assertEqual(len(self.link.sent), 5)
        self.watch(self.own, 726, paused=True)
        self.assertTrue(self.link.is_open)
        self.watch(self.own, 600, paused=True, after=700)
        self.assertFalse(self.link.is_open)
        self.watch(self.own, 600)
        self.assertEqual(self.watch(None)["discord"], "idle")
        self.assertFalse(self.link.is_open)

    def test_closed_discord_and_no_network_are_tried_again(self):
        self.link.fails = OSError("cerrado")
        self.assertEqual(self.watch(self.own)["discord"], "closed")
        self.link.fails = DiscordRefused("no")
        self.assertEqual(self.watch(self.own)["discord"], "refused")
        self.link.fails = None
        self.assertEqual(self.watch(self.own)["discord"], "on")
        self.catalog.is_down = True
        self.assertEqual(self.watch(self.foreign)["playing"]["status"], "looking")
        self.catalog.is_down = False
        self.assertEqual(self.watch(self.foreign)["playing"]["status"], "looking")
        self.presence._waiting.clear()
        self.assertEqual(self.watch(self.foreign)["playing"]["status"], "confirm")

    def test_a_discord_that_keeps_the_app_name_still_says_the_anime(self):
        self.link.renames = False
        self.watch(self.own)
        self.assertNotIn("name", self.link.sent[-1])
        self.assertEqual((self.link.sent[-1]["details"], self.link.sent[-1]["status_display_type"]), ("Koori no Jouheki", 2))

    def test_other_players_are_found_by_their_window(self):
        self.eyes.titles = ["Koori no Jouheki 2nd Season - Ep 2"]
        self.watch(None)
        self.assertEqual(self.link.sent[-1]["timestamps"], {"start": int(self.now)})

    @patch.object(presence, "TURN", 10 ** 9)
    def test_the_interface_only_hears_about_changes(self):
        for position in (60, 70, 80):
            self.watch(self.own, position)
        self.assertEqual(len(self.told), 1)
        json.dumps(self.told)


class NameTests(unittest.TestCase):
    def test_the_season_leaves_the_title_but_other_numbers_stay(self):
        for title, season, shown in (
            ("Koori no Jouheki 2nd Season", 2, "Koori no Jouheki"), ("Overlord III", 3, "Overlord"),
            ("Shingeki no Kyojin Season 2", 2, "Shingeki no Kyojin"), ("Mob Psycho 100", 1, "Mob Psycho 100"),
            ("86", 1, "86"), ("Lupin III", 1, "Lupin III"), ("NARUTO", 4, "NARUTO"),
        ):
            self.assertEqual(show_name(title, season), shown)

    def test_films_have_no_season(self):
        self.assertEqual(lines({"card": {"format": "MOVIE"}, "season": 1, "episode": 1, "paused": False}), ("Película", ""))
        self.assertEqual(lines({"card": {"format": "MOVIE"}, "season": 1, "episode": 1, "paused": True, "position": 3943.6})[1], "⏸ En pausa")
        self.assertEqual(lines({"card": {"format": "OVA"}, "season": 1, "episode": 2, "paused": False}), ("OVA", "Episodio 2"))
        self.assertEqual(lines({"card": {"format": "TV"}, "season": 2, "episode": None, "paused": True, "position": None}), ("Temporada 2", "⏸ En pausa"))
        film = {"card": {"title": "Kimi no Na wa.", "format": "MOVIE", "episodes": 1, "score": 86, "genres": ["Ecchi"], "studio": "CoMix Wave"}, "season": 1, "episode": 1, "paused": False}
        self.assertEqual(picture({**film, "picture": "scene"}), "")

    def test_the_total_is_only_said_when_it_means_something(self):
        for total, number, shown in ((14, 7, "Episodio 7 / 14"), (220, 60, "Episodio 60"), (12, 13, "Episodio 13"), (None, 1, "Episodio 1")):
            self.assertEqual(lines({"card": {"format": "TV", "episodes": total}, "season": 1, "episode": number, "paused": False}), ("Temporada 1", shown))

    def test_the_guess_is_sure_only_with_the_exact_name(self):
        self.assertEqual([guess(KOORI, *what)[1] for what in (
            ("Koori no Jouheki", 1, 1, False), ("Koori no Jouheki", 2, 1, False), ("koori jouheki", 1, 1, False),
        )], [True, False, False])
        self.assertEqual(guess([], "x", 1, 1, True), (None, False))

    def test_a_name_that_windows_changed_is_still_the_exact_name(self):
        entry = {"id": 1, "title": "86: Eighty Six", "alt_title": "", "synonyms": [], "kind": "season", "season": 1, "episodes": 11}
        self.assertEqual(guess([{"entries": [entry], "matches": [1]}], "86_ Eighty Six", 1, 2, True), (entry, True))

    def test_long_names_fit(self):
        card = {"id": 1, "title": "a" * 300, "image": "", "format": "TV"}
        playing = {"card": card, "season": 1, "episode": 1, "paused": True, "position": 1, "duration": 2, "since": 0}
        self.assertEqual(len(build_activity(playing, 0)["name"]), 128)

    def test_the_file_is_read_from_the_window_title(self):
        for program, title, name in (
            ("vlc.exe", "NARUTO - T2 Ep 60.mkv - Reproductor multimedia VLC", "NARUTO - T2 Ep 60"),
            ("vlc.exe", "Reproductor multimedia VLC", None), ("mpc-hc64.exe", "NARUTO - Ep 60.mkv", "NARUTO - Ep 60"),
            ("mpvnet.exe", "NARUTO - Ep 60.mkv - mpv.net 7.1", "NARUTO - Ep 60"), ("chrome.exe", "a.mkv", None),
        ):
            self.assertEqual(now_playing.file_in_title(program, title), name, title)


@unittest.skipUnless(sys.platform == "win32", "tuberías de Windows")
class PipeTests(unittest.TestCase):
    """Con tuberías de verdad y un programa de mentira al otro lado."""

    def serve(self, act):
        import _winapi
        name = f"aurion-prueba-{uuid.uuid4().hex}"
        pipe = _winapi.CreateNamedPipe(rf"\\.\pipe\{name}", _winapi.PIPE_ACCESS_DUPLEX, 0, 1, 65536, 65536, 0, 0)

        def run():
            try:
                try:
                    _winapi.ConnectNamedPipe(pipe)
                except OSError:
                    pass    # ya se había conectado
                act(lambda size: _winapi.ReadFile(pipe, size)[0], lambda data: _winapi.WriteFile(pipe, data))
            except OSError:
                pass
            finally:
                _winapi.CloseHandle(pipe)

        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 3)
        return name

    def link(self, answers):
        got = []

        def act(read, write):
            def take():
                code, size = struct.unpack("<II", read(8))
                got.append((code, json.loads(read(size))))
                return got[-1][1]

            def give(code, payload):
                body = json.dumps(payload).encode()
                write(struct.pack("<II", code, len(body)) + body)

            answers(take, give)

        name = self.serve(act)
        from core.named_pipe import NamedPipe

        def open_pipe(wanted):
            if wanted != "discord-ipc-0":
                raise FileNotFoundError
            return NamedPipe(name)

        return DiscordLink("123", open_pipe), got

    def test_discord_gets_the_card_and_pings_are_answered(self):
        def answers(take, give):
            take()
            give(1, {"cmd": "DISPATCH", "evt": "READY"})
            order = take()
            give(3, {"hola": 1})
            take()
            give(1, {"cmd": "SET_ACTIVITY", "nonce": order["nonce"], "data": order["args"]["activity"]})

        link, got = self.link(answers)
        link.connect()
        self.assertEqual(link.show({"name": "Ñandú ⭐"}), {"name": "Ñandú ⭐"})
        link.close()
        self.assertEqual(got[0], (0, {"v": 1, "client_id": "123"}))
        self.assertEqual((got[1][1]["cmd"], got[1][1]["args"]["pid"], got[2]), ("SET_ACTIVITY", os.getpid(), (4, {"hola": 1})))

    def test_a_refusal_is_not_a_closed_discord(self):
        link, _ = self.link(lambda take, give: (take(), give(2, {"code": 4000, "message": "Invalid Client ID"})))
        with self.assertRaisesRegex(DiscordRefused, "Invalid Client ID"):
            link.connect()
        self.assertFalse(link.is_open)

    def test_mpv_answers_between_its_own_notices(self):
        values = {"path": r"C:\a\b.mkv", "working-directory": "C:\\", "time-pos": 61.5, "duration": 1440, "pause": False, "speed": 1}

        def act(read, write):
            text = b""
            while text.count(b"\n") < len(values):
                text += read(4096)
            write(b'{"event":"seek"}\n')
            for line in text.splitlines():
                order = json.loads(line)
                write(json.dumps({"request_id": order["request_id"], "error": "success", "data": values[order["command"][1]]}).encode() + b"\n")
            read(1)

        name = self.serve(act)
        with patch.object(now_playing, "_THUMBNAILS", now_playing.re.compile("nunca")):
            found = now_playing.read_mpv([name, "otra"], lambda pipe, wanted: now_playing.ask_mpv(name, wanted) if pipe == name else {})
            self.assertIsNone(found)    # no lleva «mpv» en el nombre: no se toca
            found = now_playing.read_mpv(["mi-mpv"], lambda _pipe, wanted: now_playing.ask_mpv(name, wanted))
        self.assertEqual((found["path"], found["position"], found["paused"]), (r"C:\a\b.mkv", 61.5, False))

    def test_thumbnail_players_and_streams_are_ignored(self):
        def ask(name, _wanted):
            self.assertNotIn("glaz", name)
            return {"path": "https://web/video", "working-directory": None, "time-pos": 1, "duration": 1, "pause": False, "speed": 1}
        self.assertIsNone(now_playing.read_mpv(["mpv-glaz-123-4", "mpvthumb", "karasu-mpv"], ask))


if __name__ == "__main__":
    unittest.main()
