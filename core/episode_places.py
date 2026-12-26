"""A qué temporada de verdad pertenece cada episodio de una web.

Las webs cortan las series a su manera: Shangri-La Frontier sale en tres trozos numerados de corrido
(1-13, 14-25 y 26-50) y son dos temporadas de 25. Aquí se compara el reparto de la web con el de
AniList. No se pregunta nada a la red: recibe los dos repartos y devuelve dónde va cada episodio.
"""
import re

from .anime_catalog import _PART, _ROMAN, _SEASON_PATTERNS, _TRAILING, _words, read_season

MAX_EPISODES = 3000
MAX_SEASONS = 100
LIKELY = 0.6        # parecido del nombre a partir del que no se pregunta si es esa serie


def _count(value, top):
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= top


def read_layout(value):
    """El reparto que dice la extensión: [(temporada, primero, último)], o [] si no se entiende."""
    if not isinstance(value, list) or not 0 < len(value) <= MAX_SEASONS:
        return []
    layout = []
    for row in value:
        if not isinstance(row, dict):
            return []
        season, first, last = (row.get(key) for key in ("season", "first", "last"))
        if not (_count(season, 999) and _count(first, 9999) and _count(last, 9999)) or first > last:
            return []
        layout.append((season, first, last))
    layout.sort()
    return layout if len({season for season, *_ in layout}) == len(layout) else []


def _parts(entries):
    """Las temporadas estrenadas, en orden, con el primer y el último episodio contando desde el principio."""
    parts, offset = [], 0
    for index, entry in enumerate(entries):
        season = entry.get("season")
        if entry.get("kind") != "season" or not isinstance(season, int) or entry.get("released") is False:
            continue
        # Una serie larga ya viene repartida con los números de toda la serie
        long_first = entry.get("first")
        same = [part for part in parts if part["season"] == season]
        size = entry.get("episodes")
        first = offset + 1
        parts.append({
            "entry": index, "season": season, "size": size, "first": first, "last": offset + size if size else None,
            "keeps_number": bool(long_first), "before": sum(part["size"] or 0 for part in same),
        })
        offset += size or 0
    return parts


def _in_a_row(parts, number):
    """El episodio que hace `number` desde el principio de la serie."""
    part = next((part for part in parts if part["last"] is None or number <= part["last"]), parts[-1])
    episode = number if part["keeps_number"] else part["before"] + number - part["first"] + 1
    return part["entry"], part["season"], max(0, episode)


def _in_season(parts, season, number):
    """El episodio `number` de esa temporada, que puede tener varias partes."""
    same = [part for part in parts if part["season"] == season]
    if not same:
        return None
    part = next((part for part in same if part["size"] is None or number <= part["before"] + part["size"]), same[-1])
    return part["entry"], season, number


def place(entries, layout, episodes):
    """
    `entries`: las entregas de AniList. `layout`: read_layout(). `episodes`: [(temporada, número)] de la web.
    Devuelve [(entrega, temporada, episodio) o None], uno por episodio.
    """
    parts = _parts(entries)
    if not parts or not layout:
        return [None] * len(episodes)
    is_running = _is_running(layout)
    sizes = [last for _season, _first, last in layout]
    before, total = {}, 0
    for season, _first, last in layout:
        before[season] = total
        total += last

    if not is_running:
        # Cada temporada de la web es justo una entrega: valen sus números, que son los de Plex y Jellyfin
        is_same = len(parts) >= len(layout) and not any(part["keeps_number"] for part in parts) and all(
            part["size"] is None or size == part["size"] or (at == len(layout) - 1 and size < part["size"])
            for at, (size, part) in enumerate(zip(sizes, parts)))
        if is_same:
            entry_of = {season: part["entry"] for (season, *_), part in zip(layout, parts)}
            return [(entry_of[season], season, number) if season in entry_of else None for season, number in episodes]

        def capacity(season):
            same = [part["size"] for part in parts if part["season"] == season]
            return float("inf") if None in same else sum(same)

        fits = all(size <= capacity(season) for (season, *_), size in zip(layout, sizes))
        # Solo se cuenta de corrido si los cortes de un reparto caen en los del otro y no sobra nada
        web_ends = {before[season] + last for season, _first, last in layout[:-1]}
        real_ends = {part["last"] for part in parts if part["last"] and part["last"] < total}
        has_room = parts[-1]["last"] is None or total <= parts[-1]["last"]
        is_aligned = has_room and (web_ends <= real_ends or real_ends <= web_ends)
        if fits or not is_aligned:
            return [_in_season(parts, season, number) for season, number in episodes]
        return [_in_a_row(parts, before[season] + number) if season in before else None for season, number in episodes]
    return [_in_a_row(parts, number) for _season, number in episodes]


def _bare_words(name):
    """Las palabras del nombre sin su temporada ni lo que va entre paréntesis."""
    text = _PART.sub("", re.sub(r"\([^)]*\)", " ", str(name or ""))).strip()
    for pattern in (*_SEASON_PATTERNS, _ROMAN, _TRAILING):
        text = pattern.sub("", text).strip()
    return set(_words(text))


def _is_running(layout):
    """La web no vuelve a empezar en 1 con cada temporada."""
    return len(layout) > 1 and all(now[1] == before[2] + 1 for before, now in zip(layout, layout[1:]))


def show_of_page(title, entries, layout):
    """
    El trozo (desde, hasta) de `entries` de la serie que nombra la página: AniList junta Naruto con Shippuuden y
    Boruto, y Dragon Ball con Z, y cada una empieza a contar en 1. None si solo hay una serie o la página las
    trae todas.
    """
    wanted = _bare_words(title)
    def begins(index):
        entry = entries[index]
        return entry.get("kind") == "season" and (entry.get("season") or 1) == 1 and (entry.get("part") or 1) == 1
    starts = [index for index in range(len(entries)) if begins(index)]
    if not wanted or len(starts) < 2 or (read_season(title)[0] or 1) != 1:
        return None

    def shared(index):
        names = [words for words in map(_bare_words, names_of(entries[index])) if words]
        return max((len(wanted & words) / len(wanted | words) for words in names), default=0)

    start = max(starts, key=shared)
    if shared(start) < 0.85:
        return None
    last = next((index for index in range(start + 1, len(entries)) if entries[index].get("kind") != "season" or index in starts), len(entries))
    if start == starts[0]:
        sizes = [entry.get("episodes") for entry in entries[start:last]]
        total = layout[-1][2] if len(layout) == 1 or _is_running(layout) else sum(end for *_, end in layout)
        if None not in sizes and total > sum(sizes):
            return None
    return start, last


def place_in_show(entries, show, layout, episodes):
    """Como place(), solo con las entregas de esa serie."""
    start, last = show
    own = entries[start:last]
    if own[0].get("season") is None:
        before, total = {}, 0
        for season, _first, end in layout:
            before[season] = 0 if _is_running(layout) else total
            total += end
        return [(start, 1, max(1, before.get(season, 0) + number)) for season, number in episodes]
    parts = _parts(own)
    if len(layout) == 1 and parts and parts[0]["keeps_number"]:
        found = [_in_a_row(parts, number) for _season, number in episodes]
    else:
        found = place(own, layout, episodes)
    return [spot and (spot[0] + start, *spot[1:]) for spot in found]


def entry_of_page(title, entries):
    """
    La entrega de la que trata una página que solo tiene una: «… 2nd Season», «… Yuukaku-hen» o una OVA.
    None si es la primera o no se sabe: entonces se reparte como una serie entera.
    """
    said, wanted = read_season(title), _bare_words(title)
    if not wanted:
        return None
    first = next((index for index, entry in enumerate(entries) if entry.get("kind") == "season"), None)

    def shared(entry):
        """Parecido con el nombre que diga la misma temporada y parte."""
        same = (_bare_words(name) for name in names_of(entry) if read_season(name) == said)
        return max((len(wanted & words) / len(wanted | words) for words in same if words), default=0)

    scores = [shared(entry) for entry in entries]
    best = max(range(len(entries)), key=lambda index: scores[index], default=None)
    if best is not None and scores[best] >= 0.85:
        return None if best == first else best
    season, part = said
    if not isinstance(season, int) or season < 2 or first is None or likeness(" ".join(wanted), [" ".join(_bare_words(name)) for entry in entries for name in names_of(entry)]) < LIKELY:
        return None
    same = [index for index, entry in enumerate(entries) if entry.get("kind") == "season" and entry.get("season") == season]
    return same[min(part or 1, len(same)) - 1] if same else None


def place_from(entries, at, layout, episodes):
    """Como place(), cuando la página es solo de la entrega `at` y su lista empieza en ella."""
    if entries[at].get("kind") != "season":
        return [(at, 1, max(1, number)) for _season, number in episodes]
    parts = _parts(entries)
    part = next((part for part in parts if part["entry"] == at), None)
    if part is None or part["keeps_number"]:
        return place(entries, layout, episodes)
    # «Season 3 Part 2» sigue la cuenta de la parte 1; un arco con nombre propio empieza en 1, como en la web
    says_part = any(read_season(entries[at].get(key))[1] for key in ("title", "alt_title"))
    before = part["before"] if says_part else 0
    first = layout[0][1]
    if first > 1 and first == part["first"]:        # cuenta desde el principio de la serie
        return [_in_a_row(parts, number) for _season, number in episodes]
    if first > 1 and first == part["before"] + 1:   # cuenta desde el principio de la temporada
        return [_in_season(parts, part["season"], number) for _season, number in episodes]
    return [_in_a_row(parts, part["first"] - 1 + number) if part["size"] and number > part["size"]
            else (at, part["season"], before + number) for _season, number in episodes]


def likeness(title, names):
    """De 0 a 1, cuánto se parece el nombre de la web al que más de `names`."""
    wanted = set(_words(title))
    best = 0.0
    for name in names:
        words = set(_words(name))
        if wanted and words:
            shared = len(wanted & words)
            # «Shangri-La Frontier» está entero en el nombre largo de la web
            best = max(best, shared / max(len(wanted), len(words)), 0.9 * shared / len(words) if len(words) > 1 else 0)
    return best


def names_of(entry):
    return [name for name in (entry.get("title"), entry.get("alt_title"), *(entry.get("synonyms") or [])) if name]


def chosen_entries(entries, title, season):
    """
    Las entregas que tocan a la serie y la temporada puestas en Aurion: {índices}, vacío si es otra serie.
    «NARUTO» y «NARUTO: Shippuuden» van juntas y las dos tienen temporada 1: manda la que se llama igual.
    """
    said = _words(title)
    if not said or not isinstance(season, int) or isinstance(season, bool):
        return set()
    named = {entry["id"] for entry in entries if any(_words(name) == said for name in names_of(entry))}
    if not named:
        return set()
    same = [(index, entry) for index, entry in enumerate(entries) if entry.get("kind") == "season" and (entry.get("season") or 1) == season]
    own = {index for index, entry in same if entry["id"] in named}
    return own or {index for index, entry in same if entry.get("season")}
