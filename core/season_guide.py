"""Reparte en temporadas los animes que AniList guarda como una sola entrega larga.

AniList tiene One Piece como una serie única de más de mil episodios. ani.zip, gratuita y sin clave,
dice a qué temporada de TheTVDB pertenece cada episodio. Solo se le envía el número de la serie.
"""
import html
import json
import re
import ssl
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

_SAFE_IMAGE = re.compile(r"https://[^\"'()\\\s]{1,500}")
GUIDE_URL = "https://api.ani.zip/mappings?anilist_id={}"
MAX_RESPONSE = 6 * 1024 * 1024
MIN_EPISODES = 40       # por debajo no merece la pena preguntar: cabe en una temporada
MAX_GUIDES = 40
MAX_SCENES = 7          # solo de los primeros episodios: que no destripen la serie
RETRY_SECONDS = 60      # tras un fallo no se insiste en cada clic


def fetch_guide(anime_id, timeout=10):
    request = urllib.request.Request(GUIDE_URL.format(int(anime_id)), headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, context=ssl.create_default_context(), timeout=timeout) as response:
        body = response.read(MAX_RESPONSE + 1)
    if len(body) > MAX_RESPONSE:
        raise ValueError("respuesta demasiado grande")
    return json.loads(body.decode("utf-8"))


def _year(episode):
    text = str(episode.get("airdate") or episode.get("airDate") or "")[:4]
    return int(text) if text.isdigit() else None


def read_guide(data):
    """{show, volumes: [{season, first, last, year, still}]}, o None si los datos no están claros."""
    if not isinstance(data, dict) or not isinstance(data.get("episodes"), dict):
        return None
    episodes = sorted(
        (int(key), value) for key, value in data["episodes"].items() if key.isdigit() and int(key) > 0 and isinstance(value, dict)
    )
    if not episodes:
        return None
    volumes = []
    for number, episode in episodes:
        season = episode.get("seasonNumber")
        if not isinstance(season, int) or isinstance(season, bool) or season <= 0:
            season = volumes[-1]["season"] if volumes else None  # sin asignar: va con el anterior
        if season is None:
            continue
        if not volumes or volumes[-1]["season"] != season:
            if any(volume["season"] == season for volume in volumes) or (volumes and season < volumes[-1]["season"]):
                return None  # temporadas mezcladas: no hay un reparto fiable
            volumes.append({"season": season, "first": number, "last": number, "year": None, "still": ""})
        volume = volumes[-1]
        volume["last"] = number
        volume["year"] = volume["year"] or _year(episode)
        image = str(episode.get("image") or "")
        if not volume["still"] and image.startswith("https://"):
            volume["still"] = image
    if not volumes:
        return None
    volumes[0]["first"] = 1
    return {"show": (data.get("mappings") or {}).get("thetvdb_id"), "volumes": volumes}


def read_scenes(data):
    """Un fotograma de cada uno de los primeros episodios: {temporada: [url]}."""
    episodes = data.get("episodes") if isinstance(data, dict) else None
    scenes = {}
    for key, episode in sorted((episodes if isinstance(episodes, dict) else {}).items(), key=lambda row: (len(row[0]), row[0])):
        if not key.isdigit() or not isinstance(episode, dict) or not isinstance(episode.get("image"), str):
            continue
        season = episode.get("seasonNumber")
        shots = scenes.setdefault(season if type(season) is int and season > 0 else 1, [])
        if len(shots) < MAX_SCENES and _SAFE_IMAGE.fullmatch(episode["image"]) and episode["image"] not in shots:
            shots.append(episode["image"])
    return {season: shots for season, shots in scenes.items() if shots}


def read_fanart(data):
    """La ilustración grande de la serie, o ""."""
    images = data.get("images") if isinstance(data, dict) else None
    for image in images if isinstance(images, list) else []:
        url = image.get("url") if isinstance(image, dict) and image.get("coverType") == "Fanart" else None
        if isinstance(url, str) and _SAFE_IMAGE.fullmatch(url):
            return url
    return ""


# «Episodio 7» no es un título
_NO_TITLE = re.compile(r"(?:episode|episodio|cap[ií]tulo|tba|tbd)?[\s.#-]*\d*", re.IGNORECASE)


def read_episodes(data):
    """{número: {season, episode, title, image, overview}} de cada episodio, con el título en español si lo hay."""
    episodes = data.get("episodes") if isinstance(data, dict) else None
    found = {}
    for key, episode in (episodes if isinstance(episodes, dict) else {}).items():
        if not key.isdigit() or not isinstance(episode, dict):
            continue
        names = episode.get("title") if isinstance(episode.get("title"), dict) else {}
        title = next((html.unescape(names[code]).strip() for code in ("es", "en", "x-jat") if isinstance(names.get(code), str) and names[code].strip()), "")
        image, overview = episode.get("image"), episode.get("overview")
        found[int(key)] = {
            "season": episode.get("seasonNumber"), "episode": episode.get("episodeNumber"),
            "title": "" if _NO_TITLE.fullmatch(title) else title,
            "image": image if isinstance(image, str) and _SAFE_IMAGE.fullmatch(image) else "",
            "overview": html.unescape(overview).strip() if isinstance(overview, str) else "",
        }
    return found


def may_be_split(entry):
    """Serie larga, o en emisión sin que se sepa cuántos episodios tendrá."""
    episodes = entry.get("episodes")
    if episodes is None:
        year = entry.get("year")
        return isinstance(year, int) and year <= time.localtime().tm_year - 2
    return episodes >= MIN_EPISODES


class SeasonGuide:
    def __init__(self, fetch=fetch_guide, clock=time.monotonic):
        self._fetch = fetch
        self._clock = clock
        self._known = {}
        self._scenes = {}
        self._episodes = {}
        self._failed = {}
        self._lock = threading.Lock()

    def of(self, anime_id):
        """La guía de una entrega; None si no la tiene o no se ha podido leer."""
        with self._lock:
            if anime_id in self._known:
                return self._known[anime_id]
            if self._clock() < self._failed.get(anime_id, 0):
                return None
        try:
            data = self._fetch(anime_id)
            guide, scenes, episodes = read_guide(data), (read_fanart(data), read_scenes(data)), read_episodes(data)
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                return self._fail(anime_id, exc)
            guide, scenes, episodes = None, ("", {}), {}
        except Exception as exc:
            return self._fail(anime_id, exc)
        with self._lock:
            self._known[anime_id] = guide
            self._scenes[anime_id] = scenes
            self._episodes[anime_id] = episodes
        return guide

    def scenes(self, anime_id, season=1):
        """{art, shots}: la ilustración y los fotogramas de esa temporada, o de la primera que tenga."""
        self.of(anime_id)
        art, found = self._scenes.get(anime_id, ("", {}))
        return {"art": art, "shots": found.get(season) or (found[min(found)] if found else [])}

    def episode(self, anime_id, season, number):
        """{title, image, overview} de un episodio, o None. El número puede contar desde el principio o desde su temporada."""
        guide = self.of(anime_id)
        episodes = self._episodes.get(anime_id, {})
        found = episodes.get(number)
        if guide and len(guide["volumes"]) > 1 and (not found or found["season"] != season):
            found = next((one for one in episodes.values() if (one["season"], one["episode"]) == (season, number)), None)
        return {name: found[name] for name in ("title", "image", "overview")} if found else None

    def _fail(self, anime_id, exc):
        print(f"[Temporadas] Sin guía para {anime_id}: {exc}")
        with self._lock:
            self._failed[anime_id] = self._clock() + RETRY_SECONDS

    def knows(self, anime_id):
        return anime_id in self._known

    def volumes(self, anime_id, episodes=None):
        """Las temporadas de una entrega larga: [{season, first, last}]. Vacía si es una sola."""
        guide = self.of(anime_id)
        if not guide or len(guide["volumes"]) < 2:
            return []
        return _close(guide["volumes"], episodes)

    def _ask_all(self, ids):
        ids = ids[:MAX_GUIDES]
        if not ids:
            return {}
        with ThreadPoolExecutor(max_workers=min(8, len(ids)), thread_name_prefix="Aurion-Temporadas") as pool:
            return dict(zip(ids, pool.map(self.of, ids)))

    def split(self, entries):
        """(entregas, completo): cada temporada de una serie larga pasa a ser una entrega propia.

        Si ninguna se reparte, quedan como estaban. Si alguna lo hace, todas usan la misma numeración:
        "BLEACH: Sennen Kessen-hen" es la 17, no la 2.
        """
        seasons = [entry for entry in entries if entry["kind"] == "season"]
        long_ones = [entry["id"] for entry in seasons if may_be_split(entry)]
        guides = self._ask_all(long_ones)
        if not any(guide and len(guide["volumes"]) > 1 for guide in guides.values()):
            return entries, all(self.knows(i) for i in long_ones)
        guides.update(self._ask_all([entry["id"] for entry in seasons if entry["id"] not in guides]))

        result = []
        for entry in seasons:
            guide = guides.get(entry["id"])
            if not guide:
                result.append({**entry, "season": None, "part": None, "label": "" if entry["season"] else entry["label"], "show": None})
                continue
            volumes = guide["volumes"]
            if len(volumes) == 1:
                result.append({**entry, "season": volumes[0]["season"], "part": None, "show": guide["show"]})
                continue
            for volume in _close(volumes, entry.get("episodes")):
                last = volume["last"]
                result.append({
                    **entry, "season": volume["season"], "part": None, "show": guide["show"], "first": volume["first"], "last": last,
                    "episodes": last - volume["first"] + 1 if last else None,
                    "year": volume["year"] or entry["year"], "still": volume["still"],
                })
        _label(result)
        return result + [entry for entry in entries if entry["kind"] != "season"], all(self.knows(entry["id"]) for entry in seasons)


def _close(volumes, episodes):
    """La última temporada de una serie en emisión no tiene final todavía."""
    volumes = [dict(volume) for volume in volumes if not episodes or volume["first"] <= episodes]
    volumes[-1]["last"] = episodes or None
    return volumes


def _label(entries):
    shows = {}
    for entry in entries:
        if entry["show"] is not None and entry["season"]:
            shows.setdefault(entry["show"], []).append(entry)
    for same_show in shows.values():
        if len({entry["season"] for entry in same_show}) == 1 and same_show[0]["season"] == 1 and len(same_show) == 1:
            same_show[0].update(season=None, label="")  # una serie de una sola temporada no se numera
            continue
        for entry in same_show:
            parts = [other for other in same_show if other["season"] == entry["season"]]
            entry["part"] = next(i for i, other in enumerate(parts, 1) if other is entry) if len(parts) > 1 else None
            entry["label"] = f"Temporada {entry['season']}" + (f", parte {entry['part']}" if entry["part"] else "")
    for entry in entries:
        if entry["show"] is None:
            entry["season"] = None
        del entry["show"]
