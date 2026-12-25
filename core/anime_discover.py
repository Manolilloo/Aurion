"""Animes por descubrir y calendario de estrenos, con datos de AniList.

Parte de los títulos que hay en la carpeta: con ellos busca qué recomienda la gente a quien le
gustaron, y sabe qué estrenos y episodios son de series que ya se tienen. Todo se guarda en
disco un tiempo, así que abrir la pantalla no espera a la red y sin conexión sigue habiendo algo.
"""
import hashlib
import json
import os
import threading
import time
from datetime import date, datetime, timedelta

from .anime_catalog import (
    _BY_ID, _FIELDS, EXTRA_LABELS, PAGE_SIZE, SERIES_FORMATS, SIDE, STORY,
    _date, _edges, _names, _words, ask_anilist, missing_links, read_season, to_item,
)

MAX_TITLES = 60
TITLES_PER_REQUEST = 12
SOURCES = 25                # animes propios de los que se piden recomendaciones
SUGGESTIONS = 40
PER_SOURCE = 25             # recomendaciones que se leen de cada uno (el máximo de AniList)
MAX_FAMILY = 200
CHAIN_ROUNDS = 4
HOUR = 3600
KEEP = {"ids": 30 * 24 * HOUR, "family": 72 * HOUR, "discover": 20 * HOUR, "month": 6 * HOUR, "day": 2 * HOUR}
MAX_CACHED = 80

GENRES = {
    "Action": "Acción", "Adventure": "Aventura", "Comedy": "Comedia", "Drama": "Drama", "Ecchi": "Ecchi",
    "Fantasy": "Fantasía", "Horror": "Terror", "Mahou Shoujo": "Chicas mágicas", "Mecha": "Mecha", "Music": "Música",
    "Mystery": "Misterio", "Psychological": "Psicológico", "Romance": "Romance", "Sci-Fi": "Ciencia ficción",
    "Slice of Life": "Vida cotidiana", "Sports": "Deportes", "Supernatural": "Sobrenatural", "Thriller": "Suspense",
}

_MORE = _FIELDS + " genres popularity isAdult nextAiringEpisode { episode airingAt }"
_FIRST = _MORE + " airingSchedule(page: 1, perPage: 1) { nodes { episode airingAt } }"
_RECOMMENDED = (
    "query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids, type: ANIME) { id title { romaji }"
    " recommendations(sort: RATING_DESC, perPage: %d) { nodes { rating mediaRecommendation { type %s } } } } } }" % (PER_SOURCE, _MORE)
)
_TRENDING = (
    "query { Page(perPage: 36) { media(type: ANIME, status: RELEASING, isAdult: false, sort: TRENDING_DESC) { %s } } }" % _MORE
)
_EPISODES = "airingSchedules(airingAt_greater: $from, airingAt_lesser: $to, sort: TIME%s) { episode airingAt media { %s } }"


def _key(title):
    return "".join(_words(title))


def label_of(node):
    """Qué es lo que se estrena, en pocas palabras."""
    kind = node.get("format")
    if kind in ("MOVIE", "OVA", "SPECIAL"):
        return EXTRA_LABELS[kind]
    season = next((number for number, _part in map(read_season, _names(node)) if number and number > 1), None)
    if season:
        return f"Temporada {season}"
    if any(target.get("format") in SERIES_FORMATS | {"ONA"} for _kind, target in _edges(node, {"PREQUEL"})):
        return "Nueva temporada"
    return "Serie corta" if kind == "TV_SHORT" else "Serie nueva"


def describe(node, family=()):
    """La ficha de siempre más lo que enseñan estas pantallas."""
    start = node.get("startDate") or {}
    first = next(iter((node.get("airingSchedule") or {}).get("nodes") or []), None) or {}
    upcoming = node.get("nextAiringEpisode") or {}
    has_day = all(start.get(part) for part in ("year", "month", "day"))
    return {
        **to_item(node),
        "label": label_of(node),
        "genres": [GENRES.get(name, name) for name in (node.get("genres") or [])[:3]],
        "status": node.get("status"),
        "date": "{year:04}-{month:02}-{day:02}".format(**start) if has_day else "",
        "at": first.get("airingAt") if first.get("episode") == 1 else None,
        "next": {"episode": upcoming["episode"], "at": upcoming["airingAt"]} if upcoming.get("airingAt") else None,
        "owned": is_from(node, family),
    }


def is_from(node, family):
    return node["id"] in family or any(target["id"] in family for _kind, target in _edges(node, STORY | SIDE))


def rank(sources):
    """[(nodo, animes propios que lo recomiendan)], del más al menos recomendado.

    Cada anime propio reparte lo mismo: si no, uno muy popular taparía a los demás.
    """
    found = {}
    for source in sources:
        votes = [
            (item.get("rating") or 0, item["mediaRecommendation"])
            for item in (source.get("recommendations") or {}).get("nodes") or [] if item.get("mediaRecommendation")
        ]
        best = max((rating for rating, _node in votes), default=0)
        for rating, node in votes:
            if rating <= 0 or node.get("type") not in (None, "ANIME") or node.get("isAdult") or node.get("format") == "MUSIC":
                continue
            entry = found.setdefault(node["id"], {"node": node, "score": 0, "why": []})
            entry["score"] += rating / best
            entry["why"].append((rating / best, (source.get("title") or {}).get("romaji") or ""))
    ordered = sorted(found.values(), key=lambda entry: -entry["score"] * (.5 + (entry["node"].get("averageScore") or 60) / 200))
    return [(entry["node"], [name for _weight, name in sorted(entry["why"], reverse=True) if name]) for entry in ordered]


def one_per_anime(ranked, extra):
    """Deja una entrada por anime, la primera que salió, aunque se recomiende su cuarta temporada."""
    nodes = {**extra, **{node["id"]: node for node, _why in ranked}}
    owner = {}

    def find(node_id):
        while owner.setdefault(node_id, node_id) != node_id:
            node_id = owner[node_id]
        return node_id

    for node in nodes.values():
        for _kind, target in _edges(node, STORY):
            owner[find(target["id"])] = find(node["id"])
    groups = {}
    for node in nodes.values():
        groups.setdefault(find(node["id"]), []).append(node)
    result = {}
    for node, why in ranked:
        root = find(node["id"])
        if root in result:
            result[root][1].extend(name for name in why if name not in result[root][1])
            continue
        series = [one for one in groups[root] if one.get("format") in SERIES_FORMATS] or groups[root]
        result[root] = (min(series, key=_date), list(why))
    return list(result.values())


class AnimeDiscover:
    def __init__(self, cache_file, ask=ask_anilist, now=time.time):
        self._file = cache_file
        self._ask = ask
        self._now = now
        self._lock = threading.Lock()
        self._cache = None

    # ------------------------------------------------------------ memoria en disco
    def _load(self):
        if self._cache is None:
            try:
                with open(self._file, encoding="utf-8") as file:
                    data = json.load(file)
                self._cache = data if isinstance(data, dict) else {}
            except (OSError, ValueError):
                self._cache = {}
        return self._cache

    def _save(self, key, value):
        with self._lock:
            cache = self._load()
            cache[key] = {"t": self._now(), "v": value}
            for old in sorted(cache, key=lambda name: cache[name]["t"])[:-MAX_CACHED]:
                del cache[old]
            partial = self._file + ".tmp"
            try:
                with open(partial, "w", encoding="utf-8") as file:
                    json.dump(cache, file, ensure_ascii=False)
                os.replace(partial, self._file)
            except OSError as error:
                print(f"[Descubrir] No se pudo guardar la caché: {error}")

    def _cached(self, kind, name, make):
        """Lo guardado si es reciente; si no, lo nuevo; y si AniList no responde, lo guardado aunque sea viejo."""
        key = f"{kind}:{name}"
        with self._lock:
            entry = self._load().get(key)
        if entry and 0 <= self._now() - entry["t"] < KEEP[kind]:
            return entry["v"]
        try:
            value = make()
        except Exception as error:
            if entry:
                print(f"[Descubrir] AniList no responde ({error}); se usa lo guardado.")
                return entry["v"]
            raise
        self._save(key, value)
        return value

    # ------------------------------------------------------------ lo que ya se tiene
    def _owned_ids(self, titles):
        """Identificador de cada título de la carpeta; solo pregunta por los que no conoce."""
        with self._lock:
            entry = self._load().get("ids:all")
        known = dict(entry["v"]) if entry and self._now() - entry["t"] < KEEP["ids"] else {}
        unknown = [title for title in titles if _key(title) and _key(title) not in known]
        for start in range(0, len(unknown), TITLES_PER_REQUEST):
            part = unknown[start:start + TITLES_PER_REQUEST]
            names = ", ".join(f"$t{i}: String" for i in range(len(part)))
            pages = " ".join(
                f"p{i}: Page(perPage: 5) {{ media(search: $t{i}, type: ANIME) {{ id synonyms title {{ romaji english }} }} }}"
                for i in range(len(part))
            )
            data = self._ask(f"query ({names}) {{ {pages} }}", {f"t{i}": title for i, title in enumerate(part)})
            for i, title in enumerate(part):
                match = next((
                    node["id"] for node in data[f"p{i}"]["media"]
                    if _key(title) in {_key(name) for name in _names(node) + (node.get("synonyms") or [])}
                ), 0)
                known[_key(title)] = match
        if unknown:
            self._save("ids:all", known)
        return [known[_key(title)] for title in titles if known.get(_key(title))]

    def _family(self, ids):
        """Lo que se tiene y todo lo que cuelga de ello: otras temporadas, películas y OVAs."""
        if not ids:
            return set()

        def make():
            nodes = {}
            wanted = list(ids)
            for _round in range(CHAIN_ROUNDS):
                wanted = [i for i in wanted if i not in nodes][:MAX_FAMILY - len(nodes)]
                if not wanted:
                    break
                for start in range(0, len(wanted), PAGE_SIZE):
                    data = self._ask(_BY_ID, {"ids": wanted[start:start + PAGE_SIZE], "size": PAGE_SIZE})
                    nodes.update({node["id"]: node for node in data["Page"]["media"]})
                wanted = missing_links(nodes, ids)
            return sorted({*ids, *nodes, *wanted})

        return set(self._cached("family", _fingerprint(sorted(ids)), make))

    def _mine(self, titles):
        titles = titles[:MAX_TITLES]
        ids = self._owned_ids(titles) if titles else []
        return ids, self._family(ids)

    # ------------------------------------------------------------ pantallas
    def suggestions(self, titles, hidden=()):
        """{for_you, trending}: recomendado a partir de lo que se tiene, y lo que más se sigue ahora."""
        def make():
            ids, family = self._mine(titles)
            ranked = []
            if ids:
                ranked = rank(self._ask(_RECOMMENDED, {"ids": ids[:SOURCES]})["Page"]["media"])
                ranked = [(node, why) for node, why in ranked if not is_from(node, family)][:SUGGESTIONS + 20]
            chosen = one_per_anime(ranked, self._first_seasons(ranked))
            trending = self._ask(_TRENDING, {})["Page"]["media"]
            return {
                "for_you": [
                    {**describe(node), "why": why[:2]} for node, why in chosen if not is_from(node, family)
                ][:SUGGESTIONS],
                "trending": [describe(node, family) for node in trending if (node.get("coverImage") or {}).get("extraLarge")],
            }

        data = self._cached("discover", f"{date.today()}:{PER_SOURCE}:{_fingerprint(sorted(map(_key, titles[:MAX_TITLES])))}", make)
        hidden = set(hidden)
        return {name: [item for item in items if item["id"] not in hidden] for name, items in data.items()}

    def _first_seasons(self, ranked):
        """Las precuelas de lo recomendado, para poder proponer el anime desde el principio."""
        known = {node["id"]: node for node, _why in ranked}
        extra = {}
        for _round in range(CHAIN_ROUNDS):
            nodes = {**known, **extra}
            wanted = list(dict.fromkeys(
                target["id"] for node in nodes.values() for _kind, target in _edges(node, {"PREQUEL"}) if target["id"] not in nodes
            ))[:PAGE_SIZE]
            if not wanted:
                break
            query = _BY_ID.replace(_FIELDS, _MORE)
            found = self._ask(query, {"ids": wanted, "size": PAGE_SIZE})["Page"]["media"]
            if not found:
                break
            extra.update({node["id"]: node for node in found})
        return extra

    def month(self, year, month, titles):
        """Estrenos de un mes y los episodios de lo que se tiene. Lo que aún no tiene día va aparte."""
        after = date(year + month // 12, month % 12 + 1, 1)

        def make():
            _ids, family = self._mine(titles)
            # Un estreno de madrugada en Japón cae aquí el día antes: se miran también los dos primeros del mes que viene
            media = "media(type: ANIME, isAdult: false, startDate_greater: $%s, startDate_lesser: $%s, sort: POPULARITY_DESC) { " + _FIRST + " }"
            query = "query ($a: FuzzyDateInt, $b: FuzzyDateInt, $c: FuzzyDateInt, $d: FuzzyDateInt%s) { %s %s }"
            pages = " ".join(f"p{n}: Page(page: {n}, perPage: 50) {{ {media % ('a', 'b')} }}" for n in (1, 2))
            pages += f" next: Page(perPage: 20) {{ {media % ('c', 'd')} }}"
            start = year * 10000 + month * 100
            follow = after.year * 10000 + after.month * 100
            variables = {"a": start - 1, "b": start + 32, "c": follow, "d": follow + 3}
            mine, kinds = "", ""
            if family:
                kinds = ", $ids: [Int], $from: Int, $to: Int"
                mine = f"mine: Page(perPage: 50) {{ {_EPISODES % (', mediaId_in: $ids', _FIELDS)} }}"
                variables.update(
                    ids=sorted(family)[:MAX_FAMILY], **{"from": _stamp(date(year, month, 1)) - 1, "to": _stamp(after)}
                )
            data = self._ask(query % (kinds, pages, mine), variables)
            nodes = {node["id"]: node for name in ("p1", "p2", "next") for node in data[name]["media"] if node.get("format") != "MUSIC"}
            items = [describe(node, family) for node in nodes.values()]
            return {
                "premieres": [item for item in items if item["date"]],
                "undated": [item for item in items if not item["date"]],
                "mine": [_episode(entry, family) for entry in (data.get("mine") or {}).get("airingSchedules") or []],
            }

        return self._cached("month", f"{year}-{month:02}:{_fingerprint(sorted(map(_key, titles[:MAX_TITLES])))}", make)

    def day(self, day, titles):
        """Todos los episodios que se emiten un día, a la hora de este ordenador."""
        def make():
            _ids, family = self._mine(titles)
            pages = " ".join(f"p{n}: Page(page: {n}, perPage: 50) {{ {_EPISODES % ('', _FIELDS + ' isAdult')} }}" for n in (1, 2))
            data = self._ask(
                f"query ($from: Int, $to: Int) {{ {pages} }}",
                {"from": _stamp(day) - 1, "to": _stamp(day + timedelta(days=1))},
            )
            entries = data["p1"]["airingSchedules"] + data["p2"]["airingSchedules"]
            return [_episode(entry, family) for entry in entries if not entry["media"].get("isAdult")]

        return self._cached("day", f"{day}:{_fingerprint(sorted(map(_key, titles[:MAX_TITLES])))}", make)


def _episode(entry, family):
    return {**to_item(entry["media"]), "episode": entry["episode"], "at": entry["airingAt"], "owned": is_from(entry["media"], family)}


def _stamp(day):
    return int(datetime(day.year, day.month, day.day).timestamp())


def _fingerprint(values):
    return hashlib.sha256(json.dumps(values).encode()).hexdigest()[:12]
