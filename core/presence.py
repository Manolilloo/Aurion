"""La tarjeta de Discord: mira qué episodio se está viendo, averigua de qué anime es y lo enseña en el perfil.

Solo cuentan los vídeos de la carpeta de anime y los que ha bajado Aurion: cualquier otra cosa que se esté
viendo no se mira, no se pregunta y no se enseña. Nada llega a Discord hasta que se enciende.
"""
import os
import re
import textwrap
import threading
import time

from . import now_playing
from .anime_catalog import read_season
from .discord_link import SHOW_DETAILS, SHOW_NAME, WATCHING, DiscordLink, DiscordRefused
from .library import describe_file, scan_library
from .season_guide import MIN_EPISODES
from .spanish import Spanish

# Número público de la aplicación «Aurion» en discord.com/developers. No es una clave
APP_ID = os.environ.get("AURION_DISCORD_APP", "1586496982242041938")

REPOSITORY = "https://github.com/Manolilloo/Aurion"
ICON = "https://raw.githubusercontent.com/Manolilloo/Aurion/main/assets/icon.png"
BUTTONS = [                                             # Discord no admite más de dos
    {"label": "⬇️ Conseguir Aurion", "url": REPOSITORY + "/releases/latest"},
    {"label": "⭐ Dar una estrella", "url": REPOSITORY},
]

LOOK_EVERY = 3          # segundos
REST = 6                # sin nada en marcha se mira menos
MIN_GAP = 4             # Discord admite cinco cambios cada veinte segundos
JUMP = 4                # segundos de diferencia que ya son un salto en el vídeo
LONG_AGO = 3600         # así tampoco se mueve en un equipo con el reloj algo atrasado
TURN = 20               # lo que dura cada imagen si se han elegido las dos
LONGEST = 128           # letras que admite Discord en cada texto
PAUSED_TOO_LONG = 600   # en pausa tanto rato ya no se está viendo
RETRY = 60              # tras un fallo de red
SCAN_EVERY = 60

_SEASON_IN_NAME = re.compile(
    r"[\s:,-]*(?:\b\d{1,2}(?:st|nd|rd|th)\s+season\b|\b(?:season|temporada)\s*\d{1,2}\b)[\s:,-]*", re.IGNORECASE
)
_LAST_NUMBER = re.compile(r"\s(?:II|III|IV|[2-9])$")
_FORMATS = {"MOVIE": "Película", "OVA": "OVA", "SPECIAL": "Especial"}


# ---------------------------------------------------------------- textos
def show_name(title, season):
    """«Koori no Jouheki 2nd Season» es «Koori no Jouheki»: la temporada va debajo."""
    name = _SEASON_IN_NAME.sub(" ", title).strip()
    if season > 1 and read_season(title)[0] == season:     # el III de Lupin III no es una temporada
        name = _LAST_NUMBER.sub("", name)
    return name or title


def _total(playing):
    """Los episodios de la temporada. En una serie larga AniList los junta todos: ahí el total no dice nada."""
    number, total = playing["episode"], playing["card"].get("episodes")
    return total if number is not None and total and 1 < total < MIN_EPISODES and number <= total else None


def lines(playing):
    """(«Temporada 1», «Episodio 7 / 14»): Discord pone la primera en negrita y la segunda más apagada."""
    first, second = _place_words(playing)
    if playing["paused"]:
        second = " · ".join(filter(None, (second, "⏸ En pausa")))
    return first, second


def _place_words(playing):
    kind = _FORMATS.get(playing["card"].get("format"))
    number, total = playing["episode"], _total(playing)
    first = kind or f"Temporada {playing['season']}"
    if number is None or kind == "Película":
        return first, ""
    return first, f"Episodio {number} / {total}" if total else f"Episodio {number}"


def picture(playing):
    """La portada, la escena del episodio, o una y otra."""
    scene = (playing.get("detail") or {}).get("image")
    wants_scene = playing.get("picture") == "scene" or playing.get("picture") == "both" and playing.get("moment", 0) // TURN % 2 == 0
    return scene if scene and wants_scene else playing["card"].get("image") or ""


def _fits(text, limit=LONGEST):
    text = text if len(text) <= limit else text[:limit - 1].rstrip() + "…"
    return text if len(text) > 1 else text + " "   # Discord pide dos letras


def build_activity(playing, now, can_rename=True):
    """Lo que se manda a Discord. Sin `can_rename`, el anime baja a la segunda línea y arriba queda «Aurion»."""
    card = playing["card"]
    page = f"https://anilist.co/anime/{int(card['id'])}"
    name, (first, second) = _fits(show_name(card["title"], playing["season"])), lines(playing)
    synopsis = textwrap.shorten(playing.get("synopsis") or "", LONGEST, placeholder="…")
    activity = {
        "type": WATCHING,
        "assets": {
            "large_image": picture(playing), "large_text": _fits(synopsis or "Ver en AniList"), "large_url": page,
            "small_image": ICON, "small_text": "Visto con Aurion", "small_url": REPOSITORY,
        },
        "buttons": BUTTONS,
        "instance": False,
    }
    if can_rename:
        activity.update(name=name, status_display_type=SHOW_NAME, details=_fits(first), details_url=page)
        if second:
            activity["state"] = _fits(second)
    else:
        activity.update(
            status_display_type=SHOW_DETAILS, details=name, details_url=page,
            state=_fits(" · ".join(filter(None, (first, second)))),
        )
    if playing["paused"] and playing["position"] is not None:
        # Discord no sabe de pausas, pero una barra que ya ha terminado no se mueve: se le manda una que acabó
        # hace rato y que dura justo hasta el minuto parado. Sin barra pondría un contador suyo.
        end = int(now) - LONG_AGO
        activity["timestamps"] = {"start": end - max(1, int(playing["position"])), "end": end}
    elif playing["position"] is not None:
        speed = playing.get("speed") or 1
        start = now - playing["position"] / speed
        activity["timestamps"] = {"start": int(start)}
        if playing["duration"]:
            activity["timestamps"]["end"] = int(start + playing["duration"] / speed)
    else:
        activity["timestamps"] = {"start": int(playing["since"])}
    return activity


def name_key(series, season):
    return " ".join(re.findall(r"\w+", series.casefold())) + f"|{season}"


# ---------------------------------------------------------------- averiguar el anime
def guess(groups, series, season, episode, is_own):
    """(entrega de AniList, si es seguro) para el nombre de una serie. (None, False) si no hay ninguna."""
    def plain(name):
        return name_key(name.replace("_", " "), 0)  # en una carpeta, «86: Eighty Six» es «86_ Eighty Six»

    def names(entry):
        return {plain(name) for name in (entry["title"], entry["alt_title"], *entry["synonyms"]) if name}

    key = plain(series)
    exact = [
        entry for main_only in (True, False) for group in groups for entry in group["entries"]
        if key in ({plain(entry["title"])} if main_only else names(entry))
    ]
    if exact:
        entry = exact[0]
        # Aurion guarda cada archivo con el nombre exacto de su entrega. Los de fuera llevan el de la serie
        if is_own or season == 1:
            return entry, len({one["id"] for one in exact if one["title"] == entry["title"]}) == 1
        if read_season(entry["title"])[0] == season:
            return entry, True
        siblings = next(group["entries"] for group in groups if entry in group["entries"])
        for other in siblings:
            fits = episode is None or not other["episodes"] or episode <= other["episodes"]
            if other["kind"] == "season" and other["season"] == season and fits:
                return other, False
        return entry, False
    if not groups:
        return None, False
    first = groups[0]
    return next((entry for entry in first["entries"] if entry["id"] in first["matches"]), first["entries"][0]), False


class Presence:
    """Un hilo que mira, averigua y enseña. `notify` recibe el estado cada vez que cambia algo.

    La respuesta de la persona es `None` (aún no se le ha preguntado), `True` o `False`; con `False` no se mira nada.
    """

    def __init__(self, db, catalog, folder, answer, notify, app_id=APP_ID, link=None, eyes=now_playing, clock=time.time, picture=lambda: "both", spanish=None):
        self._db, self._catalog = db, catalog
        self._folder, self._answer, self._notify = folder, answer, notify
        self.app_id = app_id
        self._link = link or DiscordLink(app_id)
        self._spanish = spanish or Spanish(db)
        self._eyes, self._clock, self._picture = eyes, clock, picture
        self._wake, self._stop = threading.Event(), threading.Event()
        self._lock = threading.RLock()
        self._thread = None
        self._files, self._scanned_at = {}, -SCAN_EVERY   # nombre de archivo -> ruta
        self._waiting = {}          # serie -> no volver a preguntar a AniList hasta entonces
        self._guesses = {}          # serie -> (tarjeta o None): lo que falta por confirmar
        self._seen = None           # lo último visto, para saber desde cuándo y si se ha saltado
        self._shown, self._shown_at = None, 0.0
        self._can_rename = True
        self.state = {"isReady": bool(app_id), "answer": None, "discord": "unknown", "playing": None, "picture": picture()}

    # ------------------------------------------------------------ interfaz
    def start(self):
        if self.app_id and not self._thread:
            self._thread = threading.Thread(target=self._run, name="Aurion-Discord", daemon=True)
            self._thread.start()

    def stop(self):
        self._stop.set()
        self._wake.set()
        if self._thread and self._thread is not threading.current_thread():
            self._thread.join(timeout=1)

    def refresh(self):
        """Ha cambiado algo desde la interfaz: se mira ya."""
        self._wake.set()

    def choose(self, key, anime_id):
        """La persona dice qué anime es (o confirma el propuesto). Con None, esa serie no se enseña."""
        with self._lock:
            if anime_id is None:
                card = {**(self._guesses.get(key) or self._db.get_show(key) or {}), "hidden": True}
            else:
                card = self._catalog.card(anime_id)
                if not card:
                    return False
            self._guesses.pop(key, None)
            self._waiting.pop(key, None)
            if not self._db.set_show(key, card):
                return False
        self.refresh()
        return True

    # ------------------------------------------------------------ mirar
    def _run(self):
        while not self._stop.is_set():
            try:
                self.step()
            except Exception as exc:
                print(f"[Discord] {type(exc).__name__}: {exc}")
            self._wake.wait(LOOK_EVERY if self.state["playing"] else REST)
            self._wake.clear()
        self._link.close()

    def step(self):
        answer = self._answer()
        if answer is False:
            self._hide()
            self._set(answer=False, discord="unknown", playing=None, picture=self._picture())
            return
        playing = self._complete(self._identify(self._look()), bool(answer))
        discord = self.state["discord"]
        if answer and playing and playing["status"] == "ok":
            discord = self._show(playing)
        elif answer:
            discord = self._hide() or discord
        self._set(answer=answer, discord=discord, playing=playing and self._public(playing), picture=self._picture())

    def _look(self):
        """El episodio que se está viendo, con el reloj puesto en hora."""
        found = self._eyes.read_mpv()
        place = found and self._place(found["path"])
        if not place:
            found = next(({"path": path} for path in map(self._path_of, self._eyes.read_titles()) if path), None)
            place = found and self._place(found["path"])
        if not place:
            self._seen = None
            return None
        now = self._clock()
        playing = {"position": None, "duration": None, "paused": False, "speed": 1.0, **found, **place}
        seen = self._seen if self._seen and self._seen["path"] == playing["path"] else None
        playing["since"] = seen["since"] if seen else now
        playing["pausedAt"] = (seen and seen["pausedAt"] or now) if playing["paused"] else None
        self._seen = playing
        if playing["paused"] and now - playing["pausedAt"] > PAUSED_TOO_LONG:
            return None
        return playing

    def _place(self, path):
        """{key, series, season, episode, animeId} de un archivo de anime, o None si no lo es."""
        tag = self._db.get_episode_tag(path)
        place = describe_file(self._folder(), path)
        if not tag and not place:
            return None
        place = place or {"series": os.path.splitext(os.path.basename(path))[0], "season": 1, "episode": None, "own": False}
        if tag:
            place["season"] = tag["season"] or place["season"]
            place["episode"] = place["episode"] if tag["episode"] is None else tag["episode"]
        return {
            **place, "animeId": tag["anime_id"] if tag else None,
            "key": f"id:{tag['anime_id']}" if tag else name_key(place["series"], place["season"]),
        }

    def _path_of(self, stem):
        """La ruta de un archivo de la carpeta de anime por su nombre."""
        key = stem.casefold()
        if key not in self._files and time.monotonic() - self._scanned_at > SCAN_EVERY:
            self._scanned_at = time.monotonic()
            self._files = {item["title"].casefold(): item["file_path"] for item in scan_library(self._folder())["items"]}
        return self._files.get(key)

    # ------------------------------------------------------------ averiguar
    def _identify(self, playing):
        """Añade `card` y `status`: ok, confirm (hay una idea), unknown, hidden o looking (sin red todavía)."""
        if not playing:
            return None
        key = playing["key"]
        card = self._db.get_show(key)
        if card:
            card = self._refresh_card(key, card)
            return {**playing, "card": card, "status": "hidden" if card.get("hidden") or card.get("adult") else "ok"}
        if key not in self._guesses:
            if self._waiting.get(key, 0) > time.monotonic():
                return {**playing, "card": None, "status": "looking"}
            try:
                card, is_sure = self._find(playing)
            except Exception as exc:
                print(f"[Discord] Sin datos de AniList: {type(exc).__name__}: {exc}")
                self._waiting[key] = time.monotonic() + RETRY
                return {**playing, "card": None, "status": "looking"}
            if is_sure:
                self._db.set_show(key, card)
                return {**playing, "card": card, "status": "hidden" if card.get("adult") else "ok"}
            self._guesses[key] = card
        card = self._guesses[key]
        return {**playing, "card": card, "status": "confirm" if card else "unknown"}

    def _refresh_card(self, key, card):
        """Lo guardado con las primeras versiones no sabe la nota, el estudio ni la sinopsis."""
        if "about" in card or not card.get("id") or self._waiting.get(key, 0) > time.monotonic():
            return card
        try:
            fresh = self._catalog.card(card["id"])
        except Exception:
            fresh = None
        if not fresh:
            self._waiting[key] = time.monotonic() + RETRY
            return card
        card = {**card, **fresh}
        self._db.set_show(key, card)
        return card

    def _complete(self, playing, can_ask):
        """Añade `detail` (título y escena del episodio), la sinopsis, qué imagen se ha elegido y por dónde va la cuenta.

        En pausa la cuenta se para. La sinopsis se traduce fuera: solo cuando ya se ha dicho que sí a enseñarlo."""
        if not playing or playing["status"] not in ("ok", "confirm"):
            return playing
        detail = None
        if playing["episode"] is not None and playing["card"].get("format") != "MOVIE":
            detail = self._catalog.episode(playing["card"]["id"], playing["season"], playing["episode"])
        english = (detail or {}).get("overview") or playing["card"].get("about")
        return {
            **playing, "detail": detail, "synopsis": self._spanish.of(english) if can_ask and english else "",
            "picture": self._picture(), "moment": (playing["pausedAt"] or self._clock()) - playing["since"],
        }

    def _find(self, playing):
        if playing["animeId"]:
            card = self._catalog.card(playing["animeId"])
            return card, card is not None
        groups = self._catalog.search(playing["series"])
        entry, is_sure = guess(groups, playing["series"], playing["season"], playing["episode"], playing["own"])
        return (self._catalog.card(entry["id"]), is_sure) if entry else (None, False)

    # ------------------------------------------------------------ enseñar
    def _show(self, playing):
        """Manda la tarjeta si ha cambiado algo que se note. Devuelve cómo está Discord."""
        now = self._clock()
        look = (
            playing["path"], playing["card"]["id"], playing["season"], playing["episode"], playing["paused"], playing["duration"],
            playing["speed"], picture(playing), playing["synopsis"],
            int(playing["position"] or 0) if playing["paused"] else None,
        )
        start = None if playing["paused"] or playing["position"] is None else now - playing["position"] / playing["speed"]
        if self._link.is_open and self._shown:
            old_look, old_start = self._shown
            is_near = start is None or old_start is None or abs(start - old_start) < JUMP
            if old_look == look and is_near or now - self._shown_at < MIN_GAP:
                return "on"
            if is_near and start is not None and old_start is not None:
                start = old_start       # solo cambia el dato: que la barra no dé tirones
                playing = {**playing, "position": (now - start) * playing["speed"]}
        try:
            if not self._link.is_open:
                self._shown = None
                self._link.connect()
            answer = self._link.show(build_activity(playing, now, self._can_rename))
            wanted = _fits(show_name(playing["card"]["title"], playing["season"]))
            if self._can_rename and answer.get("name") not in (None, wanted):
                self._can_rename = False    # este Discord no deja cambiar el nombre de arriba
                self._link.show(build_activity(playing, now, False))
        except DiscordRefused as exc:
            print(f"[Discord] {exc}")
            self._link.close()
            return "refused"
        except OSError:
            return "closed"
        self._shown, self._shown_at = (look, start), now
        return "on"

    def _hide(self):
        if not self._link.is_open:
            return None
        self._shown = None
        self._link.close()
        return "idle"

    # ------------------------------------------------------------ contarlo
    @staticmethod
    def _public(playing):
        card = playing["card"] or {}
        known = {**playing, "card": card}
        first, second = lines(known)
        return {
            "key": playing["key"], "file": os.path.basename(playing["path"]), "status": playing["status"], "isAdult": bool(card.get("adult")),
            "id": card.get("id"), "title": show_name(card["title"], playing["season"]) if card.get("title") else playing["series"],
            "image": card.get("image") or "", "scene": (playing.get("detail") or {}).get("image") or "",
            "art": picture(known), "below": first, "third": second,
            "paused": playing["paused"], "position": playing["position"], "duration": playing["duration"],
        }

    def _set(self, **values):
        def steady(state):
            playing = state["playing"]
            return {**state, "playing": playing and {name: value for name, value in playing.items() if name != "position" or playing["paused"]}}
        old, self.state = self.state, {**self.state, **values}
        if steady(old) != steady(self.state):
            self._notify(self.state)
