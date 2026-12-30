"""Catálogo de anime: reúne las temporadas, películas y OVAs de cada serie con las relaciones de AniList."""
import html
import json
import re
import ssl
import threading
import unicodedata
import urllib.request

from .season_guide import SeasonGuide

API_URL = "https://graphql.anilist.co"
MAX_RESPONSE = 3 * 1024 * 1024
SEARCH_SIZE = 20
PAGE_SIZE = 50      # máximo de AniList
MAX_ROUNDS = 24     # saltos por la cadena precuela-secuela: Pokémon necesita más de diez
MAX_NODES = 220

STORY = {"PREQUEL", "SEQUEL"}
SIDE = {"PARENT", "SIDE_STORY", "SUMMARY", "ALTERNATIVE"}
SERIES_FORMATS = {"TV", "TV_SHORT"}
STATUS = {"FINISHED": "TERMINADO", "RELEASING": "EN EMISIÓN"}
EXTRA_LABELS = {"MOVIE": "Película", "OVA": "OVA", "ONA": "ONA", "SPECIAL": "Especial"}

_FIELDS = """
  id format isAdult status averageScore seasonYear episodes synonyms bannerImage
  title { romaji english native }
  coverImage { extraLarge large color }
  startDate { year month day }
  relations { edges { relationType(version: 2) node { id type format } } }
"""
_SEARCH = "query ($search: String, $size: Int) { Page(page: 1, perPage: $size) { media(search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {%s} } }" % _FIELDS
_BY_ID = "query ($ids: [Int], $size: Int) { Page(page: 1, perPage: $size) { media(id_in: $ids, type: ANIME) {%s} } }" % _FIELDS
_CARD = """query ($ids: [Int], $size: Int) { Page(page: 1, perPage: $size) { media(id_in: $ids, type: ANIME) {
  id format isAdult averageScore seasonYear episodes genres description(asHtml: false)
  title { romaji english } coverImage { extraLarge large } studios(isMain: true) { nodes { name } }
} } }"""

_SEASON_PATTERNS = [
    re.compile(r"\b(\d{1,2})(?:st|nd|rd|th|ª|a)\s+(?:season|temporada)\b", re.I),
    re.compile(r"\b(?:season|temporada)\s*(\d{1,2})\b", re.I),
    re.compile(r"\bS(\d{1,2})\b"),
]
_PART = re.compile(r"\b(?:part|parte|cour)\s*(\d{1,2})\b", re.I)
_FINAL = re.compile(r"final\s*season|temporada\s*final", re.I)
_ROMAN = re.compile(r"\s(II|III|IV)(?=$|[\s:])")
_TRAILING = re.compile(r"(?<!movie)(?<!film)(?<!pelicula)\s([2-9])$", re.I)


# ---------------------------------------------------------------- leer títulos
def read_season(title):
    """(temporada, parte) que dice un título. La temporada puede ser "final"; None es que no lo dice."""
    text = str(title or "")
    match = _PART.search(text)
    part = int(match[1]) if match else None
    text = _PART.sub("", text).strip()
    if _FINAL.search(text):
        return "final", part
    for pattern in _SEASON_PATTERNS:
        match = pattern.search(text)
        if match:
            return int(match[1]), part
    match = _ROMAN.search(text)
    if match:
        return {"II": 2, "III": 3, "IV": 4}[match[1]], part
    match = _TRAILING.search(text)
    return (int(match[1]) if match else None), part


def _words(text):
    plain = unicodedata.normalize("NFD", str(text or "").lower())
    plain = "".join(c for c in plain if not unicodedata.combining(c))
    # El guion bajo separa: Windows no admite «86: Eighty Six» y la carpeta se llama «86_ Eighty Six»
    return [word for word in re.findall(r"[^\W_]+", plain) if word not in {"the", "a", "no"}]


def _names(node):
    title = node.get("title") or {}
    return [name for name in (title.get("romaji"), title.get("english")) if name]


def _base(node):
    """El nombre sin su temporada: "Haikyuu!! TO THE TOP 2" y "Haikyuu!! TO THE TOP" son lo mismo."""
    text = _PART.sub("", (_names(node) or [""])[0]).strip()
    for pattern in [*_SEASON_PATTERNS, _ROMAN, _TRAILING]:
        text = pattern.sub("", text)
    return " ".join(_words(text))


def _declared_season(node, last):
    """Lo que dicen sus títulos y, si callan, sus otros nombres cuando encajan tras la temporada `last`."""
    season = part = None
    for name in _names(node):
        found_season, found_part = read_season(name)
        season = season or found_season
        part = part or found_part
    if season is None and not (part and part > 1):
        found = [read_season(name) for name in node.get("synonyms") or []]
        numbers = [number for number, _part in found if number in (max(last, 1), last + 1)]
        if numbers:
            season = max(set(numbers), key=numbers.count)
            part = part or next((p for number, p in found if number == season and p), None)
    return season, part


# ---------------------------------------------------------------- agrupar
def _edges(node, kinds):
    for edge in (node.get("relations") or {}).get("edges") or []:
        target = edge.get("node") or {}
        if edge.get("relationType") in kinds and target.get("type") == "ANIME" and target.get("format") != "MUSIC":
            yield edge["relationType"], target


def _is_side_link(node, target):
    """Dos series con la misma historia (un remake) son animes distintos; una película es de su serie."""
    return node.get("format") not in SERIES_FORMATS or target.get("format") not in SERIES_FORMATS


def missing_links(nodes, start_ids):
    """Identificadores relacionados que faltan por pedir."""
    wanted = []
    for node in nodes.values():
        is_series = node.get("format") in SERIES_FORMATS
        for kind, target in _edges(node, STORY | SIDE):
            if kind in SIDE and not (_is_side_link(node, target) and (is_series or node["id"] in start_ids)):
                continue
            if target["id"] not in nodes and target["id"] not in wanted:
                wanted.append(target["id"])
    return wanted


def _date(node):
    start = node.get("startDate") or {}
    return start.get("year") or node.get("seasonYear") or 9999, start.get("month") or 13, start.get("day") or 32, node["id"]


def group_nodes(nodes):
    """Grupos de identificadores: cada cadena de precuelas y secuelas, con sus películas y OVAs."""
    owner = {node_id: node_id for node_id in nodes}

    def find(node_id):
        while owner[node_id] != node_id:
            node_id = owner[node_id]
        return node_id

    for node in nodes.values():
        for _kind, target in _edges(node, STORY):
            if target["id"] in nodes:
                owner[find(target["id"])] = find(node["id"])

    chains = {}
    for node_id in nodes:
        chains.setdefault(find(node_id), []).append(node_id)
    has_series = {root: any(nodes[i].get("format") in SERIES_FORMATS for i in ids) for root, ids in chains.items()}

    # Una cadena sin serie propia (OVAs, películas) se une a la serie de la que sale, y solo a una.
    # Se repite porque un especial puede salir de una película que a su vez sale de la serie.
    side_links = [
        (node["id"], target["id"]) for node in nodes.values() for _kind, target in _edges(node, SIDE)
        if target["id"] in nodes and _is_side_link(node, target)
    ]
    is_joining = True
    while is_joining:
        is_joining = False
        for one, other in side_links:
            mine, theirs = find(one), find(other)
            if mine == theirs or has_series[mine] == has_series[theirs]:
                continue
            extra, series = (mine, theirs) if has_series[theirs] else (theirs, mine)
            chains[series] += chains.pop(extra)
            owner[extra] = series
            is_joining = True
    return list(chains.values())


def _find_seasons(entries):
    """Las series de televisión y lo que las continúa como temporada aunque se emitiera de otra forma."""
    seasons = {node["id"] for node in entries if node.get("format") in SERIES_FORMATS}
    is_growing = True
    while is_growing:
        is_growing = False
        for node in entries:
            if node["id"] in seasons or node.get("format") == "MOVIE":
                continue
            continues = any(target["id"] in seasons for _kind, target in _edges(node, STORY))
            says_season = any(read_season(name)[0] is not None for name in _names(node))
            is_long = node.get("format") == "ONA" and (node.get("episodes") or 0) >= 6
            if continues and (says_season or is_long):
                seasons.add(node["id"])
                is_growing = True
    if not seasons:  # anime estrenado solo en internet
        seasons = {node["id"] for node in entries if node.get("format") == "ONA"}
    return [node for node in entries if node["id"] in seasons]


def arrange(ids, nodes):
    """Entradas de un anime en orden: temporadas de la primera a la última y después el resto."""
    entries = sorted((nodes[i] for i in ids), key=_date)
    seasons = _find_seasons(entries)
    extras = [node for node in entries if node not in seasons]
    numbered = []
    last = 0
    family = {word for name in (_names(seasons[0]) if seasons else []) for word in _words(name)[:1]}
    # El número de "Lupin III" es parte del nombre: lo llevan la primera y casi todas las demás
    said = [next((s for s in (read_season(name)[0] for name in _names(node)) if s), None) for node in seasons]
    is_name = bool(said) and said[0] not in (None, 1, "final") and said.count(said[0]) >= 3
    for node in seasons:
        season, part = _declared_season(node, last)
        if is_name:
            season = part = None
        elif isinstance(season, int) and season <= last and _base(node) != _base(seasons[0]):
            # "TO THE TOP 2" es la segunda parte de "TO THE TOP", no la temporada 2
            season = next((row[1] for row in reversed(numbered) if row[1] and _base(row[0]) == _base(node)), season)
        is_family = any(_words(name)[:1] and _words(name)[0] in family for name in _names(node))
        if season == "final":
            season = last if numbered and numbered[-1][3] == "final" else last + 1
            said = "final"
        elif season is None:
            # "Part 2" sin temporada es la continuación de la anterior
            if part and part > 1 and numbered:
                season = numbered[-1][1]
            else:
                season = last + 1 if is_family else None
            said = ""
        else:
            said = "number"
        numbered.append([node, season, part, said])
        last = max(last, season or 0)

    result = []
    for node, season, _part, _said in numbered:
        same = [row for row in numbered if row[1] == season]
        part = [row[0] for row in same].index(node) + 1 if season and len(same) > 1 else None
        if len(numbered) == 1 and season == 1:
            label = ""
        elif season:
            label = f"Temporada {season}" + (f", parte {part}" if part else "")
        else:
            label = "Secuela"
        result.append({**to_item(node), "kind": "season", "season": season, "part": part, "label": label})
    for node in extras:
        label = EXTRA_LABELS.get(node.get("format"), "Otra historia")
        result.append({**to_item(node), "kind": "extra", "season": None, "part": None, "label": label})
    return result


def to_item(node):
    """Misma forma que los resultados de search_media, con lo que hace falta para ordenar."""
    title = node.get("title") or {}
    cover = node.get("coverImage") or {}
    score = node.get("averageScore")
    status = node.get("status")
    return {
        "id": node["id"],
        "title": title.get("romaji") or title.get("english") or "Desconocido",
        "alt_title": title.get("english") or "",
        "synonyms": (node.get("synonyms") or [])[:5],
        "image": cover.get("extraLarge") or cover.get("large") or "",
        "color": cover.get("color"),
        "banner": node.get("bannerImage") or "",
        "meta": f"{STATUS.get(status, status)} • ★ {f'{score / 10:.1f}' if score else 'N/A'}",
        "year": (node.get("startDate") or {}).get("year") or node.get("seasonYear"),
        "episodes": node.get("episodes"),
        "released": status != "NOT_YET_RELEASED",
    }


def read_description(text):
    """La sinopsis de AniList sin etiquetas, sin destripes marcados y sin decir de dónde sale."""
    text = re.sub(r"~!.*?!~", " ", str(text or ""), flags=re.S)
    text = html.unescape(re.sub(r"<[^>]*>", "", re.sub(r"<br\s*/?>", " ", text, flags=re.I)))
    text = re.split(r"\(Source:|\n\s*(?:Note|Notes|Source)s?:", text, flags=re.I)[0]
    return " ".join(re.sub(r"[*_]{1,3}", "", text).split())


# ---------------------------------------------------------------- preguntar a AniList
def ask_anilist(query, variables, timeout=6):
    request = urllib.request.Request(
        API_URL,
        data=json.dumps({"query": query, "variables": variables}).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"},
    )
    with urllib.request.urlopen(request, context=ssl.create_default_context(), timeout=timeout) as response:
        body = response.read(MAX_RESPONSE + 1)
    if len(body) > MAX_RESPONSE:
        raise ValueError("respuesta demasiado grande")
    return json.loads(body.decode("utf-8"))["data"]


class AnimeCatalog:
    def __init__(self, ask=None, guide=None):
        self._ask = ask or self._ask_anilist
        self._guide = guide or SeasonGuide()
        self._nodes = {}  # lo ya pedido en esta sesión
        self._collections = {}
        self._lock = threading.Lock()

    @staticmethod
    def _ask_anilist(query, variables):
        return ask_anilist(query, variables)["Page"]["media"]

    def _keep(self, media):
        with self._lock:
            self._nodes.update({node["id"]: node for node in media})

    def _complete(self, start_ids):
        """Las entradas pedidas y todas las de sus animes. Si AniList falla, lo que se tenga."""
        nodes = {i: self._nodes[i] for i in start_ids if i in self._nodes}
        for _round in range(MAX_ROUNDS):
            wanted = missing_links(nodes, start_ids)[:MAX_NODES - len(nodes)]
            if not wanted:
                break
            unknown = [i for i in wanted if i not in self._nodes][:PAGE_SIZE]
            if unknown:
                try:
                    self._keep(self._ask(_BY_ID, {"ids": unknown, "size": PAGE_SIZE}))
                except Exception as exc:
                    print(f"[Catálogo] No se pudieron completar las temporadas: {exc}")
                    unknown = []
            found = {i: self._nodes[i] for i in wanted if i in self._nodes}
            if not found:
                break
            nodes.update(found)
        return nodes

    def search(self, query):
        """Animes que coinciden, el más parecido primero: [{title, entries, matches}]."""
        media = self._ask(_SEARCH, {"search": query, "size": SEARCH_SIZE})
        media = [node for node in media if node.get("format") != "MUSIC"]
        self._keep(media)
        order = [node["id"] for node in media]
        nodes = self._complete(order)
        groups = []
        for ids in group_nodes(nodes):
            ranks = [order.index(i) for i in ids if i in order]
            if ranks:
                entries = arrange(ids, nodes)
                groups.append((min(ranks), {
                    "title": entries[0]["title"], "entries": entries, "matches": [i for i in order if i in ids]
                }))
        return [group for _rank, group in sorted(groups, key=lambda pair: pair[0])]

    def scenes(self, anime_id, season=1):
        return self._guide.scenes(anime_id, season)

    def volumes(self, anime_id, episodes=None):
        """Las temporadas en que se reparte una entrega larga, con sus episodios; vacía si es una sola."""
        return self._guide.volumes(anime_id, episodes)

    def card(self, anime_id):
        """Lo justo para enseñar una entrega, o None si AniList no la tiene."""
        node = next(iter(self._ask(_CARD, {"ids": [anime_id], "size": 1})), None)
        if not node:
            return None
        item = to_item(node)
        studios = (node.get("studios") or {}).get("nodes") or []
        return {
            "id": item["id"], "title": item["title"], "image": item["image"], "format": node.get("format"),
            "episodes": node.get("episodes"), "adult": node.get("isAdult") is True, "score": node.get("averageScore"),
            "genres": node.get("genres") or [], "studio": studios[0]["name"] if studios else "",
            "year": node.get("seasonYear"), "about": read_description(node.get("description")),
        }

    def episode(self, anime_id, season, number):
        """{title, image, overview} de un episodio, o None si no se conoce."""
        return self._guide.episode(anime_id, season, number)

    def collection(self, anime_id):
        """El anime completo al que pertenece una entrada, o None si no se conoce."""
        if anime_id in self._collections:
            return self._collections[anime_id]
        if anime_id not in self._nodes:
            self._keep(self._ask(_BY_ID, {"ids": [anime_id], "size": 1}))
        if anime_id not in self._nodes:
            return None
        # Buscar por su nombre trae casi todo de una vez; si no, habría que ir de secuela en secuela
        name = re.split(r"[:(]", (_names(self._nodes[anime_id]) or [""])[0])[0].strip()
        if missing_links({anime_id: self._nodes[anime_id]}, [anime_id]) and len(name) > 1:
            try:
                self._keep(self._ask(_SEARCH, {"search": name, "size": PAGE_SIZE}))
            except Exception as exc:
                print(f"[Catálogo] Falló la búsqueda de {anime_id}: {exc}")
        nodes = self._complete([anime_id])
        ids = next(ids for ids in group_nodes(nodes) if anime_id in ids)
        entries, is_whole = self._guide.split(arrange(ids, nodes))
        collection = {"title": entries[0]["title"], "entries": entries}
        if is_whole and not missing_links(nodes, [anime_id]):  # completa: vale para cualquiera de sus entregas
            self._collections.update(dict.fromkeys(ids, collection))
        return collection
