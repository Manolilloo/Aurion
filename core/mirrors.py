"""De qué reproductor bajar un episodio cuando la web ofrece varios, y cuándo pasar al siguiente."""
import re
import time
from urllib.parse import urlparse

from .stream_links import DownloadFailure, is_jkanime_player, is_mixdrop_page, is_okru_player
from .validation import is_http_url

MAX_PLAYERS = 16
FAST_FIRST = -1
SLOW_LAST = 9

# Los que Aurion abre por su cuenta, del más rápido al más lento (medidos el 25/12/2026).
# Mega limita lo que se puede bajar gratis: cuando se agota, pasa al final un rato.
_RANK = {"JKAnime": 0, "Mega": 1, "VOE": 2, "YourUpload": 3, "LuluStream": 4, "MixDrop": 5, "OK.ru": 6, "Mp4upload": SLOW_LAST}


def _rank(name):
    """«VOE 2» es otra copia en VOE."""
    return _RANK[name.removesuffix(" 2")]

# Los demás solo valen cuando el enlace lo trae el navegador
_OTHERS = (
    ("Doodstream", SLOW_LAST, r"dood|d000d|ds2play|dsvplay|playmogo|(?:^|\.)d-s\.io$"),
    ("Streamtape", 5, r"streamtape|tapecontent"),
    ("Streamwish", FAST_FIRST, r"wish|hgcloud|hglamioz"),
    ("Filemoon", FAST_FIRST, r"filemoon|byse|kerapoxy"),
    ("Uqload", 5, r"uqload"),
)

DIFFERENT, SLOW = "different", "slow"
TRY_NEXT = object()     # lo que devuelve una descarga cuando toca probar el siguiente


def player_name(url):
    """JKAnime, VOE, Mega, MixDrop, YourUpload, LuluStream, OK.ru o Mp4upload; '' si es otro."""
    host = (urlparse(url or "").hostname or "").lower()
    if is_jkanime_player(url) or host == "nika.playmudos.com":
        return "JKAnime"
    if host == "voe.sx" or host.endswith(".voe.sx"):
        return "VOE"
    if host in {"mega.nz", "www.mega.nz"}:
        return "Mega"
    if host.endswith("yourupload.com") or host.endswith("vidcache.net"):
        return "YourUpload"
    if re.search(r"(?:^|\.)(?:lulu\w*|lplaygo|luplaylu|tnmr)\.\w+$", host):
        return "LuluStream"
    if host == "mp4upload.com" or host.endswith(".mp4upload.com"):
        return "Mp4upload"
    if is_okru_player(url) or host.endswith(".okcdn.ru"):
        return "OK.ru"
    return "MixDrop" if is_mixdrop_page(url) or host.endswith("mxcontent.net") else ""


def _video_key(url):
    """Lo que identifica el vídeo en la dirección de su reproductor: /e/abc123 o /embed-abc123.html"""
    parsed = urlparse(url)
    if is_jkanime_player(url):
        return parsed.query.removeprefix("e=")
    if is_okru_player(url):
        return re.search(r"\d{6,}", parsed.path)[0]
    text = parsed.path + ("#" + parsed.fragment if player_name(url) == "Mega" else "")
    found = re.search(r"/(?:(?:e|v|d|embed|file)/|embed-)#?!?([\w-]{6,})", text) or re.fullmatch(r"/([a-z0-9]{12})", text)
    return found.group(1) if found else ""


def known_players(urls, copies=1):
    """[{name, url}] con los que Aurion sabe abrir. `copies`: hasta cuántos vídeos del mismo reproductor (1 o 2)."""
    found = {}
    for url in urls[:MAX_PLAYERS] if isinstance(urls, list) else []:
        if not is_http_url(url) or len(url) > 2048:
            continue
        name, key = player_name(url), _video_key(url)
        if not name or not key or any(_video_key(known) == key for known in found.values()):
            continue
        if name in found:
            if copies < 2 or f"{name} 2" in found:
                continue
            name = f"{name} 2"
        # La página de descarga de Mp4upload pide pulsar botones; la del reproductor no
        found[name] = f"https://www.mp4upload.com/embed-{key}.html" if name.startswith("Mp4upload") else url
    return [{"name": name, "url": url} for name, url in found.items()]


def _opened(task):
    """Nombre y puesto del reproductor que se abrió en el navegador."""
    addresses = [task.get(field) or "" for field in ("url", "playerUrl", "pageUrl")]
    for address in addresses:
        name = player_name(address)
        if name:
            return name, _rank(name)
    hosts = [(urlparse(address).hostname or "").lower() for address in addresses]
    for name, rank, clue in _OTHERS:
        if any(re.search(clue, host) for host in hosts):
            return name, rank
    return "", FAST_FIRST


def plan_sources(task):
    """
    El episodio desde cada reproductor, en el orden en que se prueban: [{name, is_opened, task}].
    El que se abrió va primero si no es de los lentos: ya se ha visto que funciona.
    """
    mirrors = task.get("mirrors")
    players = known_players([one.get("url") for one in mirrors if isinstance(one, dict)] if isinstance(mirrors, list) else [], 2 if task.get("best") else 1)
    addresses = " ".join(str(task.get(field) or "") for field in ("url", "playerUrl", "pageUrl"))
    name, rank = _opened(task)
    opened = dict(task)
    others = []
    for player in players:
        if _video_key(player["url"]) in addresses or player["name"] == name:
            # Es el mismo que se abrió. VOE cambia de dominio: así se sabe cuál es y dónde renovar su enlace
            name, rank = player["name"], _rank(player["name"])
            if player["name"] != "Mega" and not opened.get("playerUrl"):
                opened["playerUrl"] = player["url"]
            continue
        others.append((_rank(player["name"]), {
            "name": player["name"], "is_opened": False,
            "task": {
                **task, "url": player["url"], "pageUrl": player["url"], "playerUrl": player["url"],
                "protocol": "",
            },
        }))
    first = (rank, {"name": name or "El que abriste", "is_opened": True, "task": opened})
    return [source for _rank, source in sorted([first, *others], key=lambda pair: pair[0])]


def _is_same_length(one, other):
    return abs(one - other) <= max(one, other) * 0.03 + 5


def best_first(sources, found):
    """
    Los mismos, del que da mejor calidad al que menos; a igual calidad manda el más rápido, que es el
    orden en que llegan. `found`: {nombre: {"height", "seconds"} o None si no se ha podido mirar}.
    Cada uno sale con su `tier`, igual para los de la misma calidad. Devuelve (orden, segundos que dura).
    """
    known = {name: media for name, media in found.items() if media and media["height"]}
    lengths = [media["seconds"] for media in known.values() if media["seconds"]]
    agreed = max(lengths, key=lambda one: sum(_is_same_length(one, other) for other in lengths), default=0)
    if sum(_is_same_length(agreed, other) for other in lengths) < 2:
        agreed = 0      # con uno solo no se sabe si es el episodio
    # Un tráiler en 4K no es la mejor copia del episodio
    odd = {name for name, media in known.items() if agreed and media["seconds"] and not _is_same_length(agreed, media["seconds"])}

    tiers, top = {}, 0
    for name in sorted((name for name in known if name not in odd), key=lambda name: -known[name]["height"]):
        if not tiers or known[name]["height"] < top * 0.9:
            top = known[name]["height"]
            tiers[name] = len(set(tiers.values()))
        else:
            tiers[name] = max(tiers.values())
    ordered = [{**source, "tier": tiers.get(source["name"], 98 if source["name"] not in odd else 99)} for source in sources]
    return sorted(ordered, key=lambda source: source["tier"]), agreed


def names_of(task):
    """Los nombres en orden, para enseñarlos en la cola."""
    return [source["name"] for source in plan_sources(task)]


def height_of(label):
    found = re.fullmatch(r"(\d{3,4})p", str(label or ""))
    return int(found[1]) if found else {"2K": 1440, "4K": 2160}.get(label, 0)


class Trial:
    """Un intento con un reproductor. Dice si lo bajado sirve y si va tan lento que conviene cambiar."""
    WARM_UP = 12            # segundos hasta juzgar la velocidad
    SLOW_SPEED = 1.5 * 1024 * 1024
    WORTH_WAITING = 60      # si le queda menos que esto, cambiar no compensa

    def __init__(self, is_patient=True, is_last=True, reference=None, can_be_slow=False, clock=time.monotonic):
        self.is_patient = is_patient      # agota los reintentos en vez de pasar al siguiente
        self.is_last = is_last
        self.reference = reference        # función: {"height", "seconds"} del que se abrió, o None
        self.can_be_slow = can_be_slow
        self.reason = ""
        self._clock = clock
        self._started = None

    def check(self, media):
        """Nunca otro vídeo ni peor calidad en lugar de lo que se pidió."""
        expected = self.reference() if self.reference and media else None
        if not expected:
            return
        if media["height"] < (expected.get("height") or 0) * 0.9:
            raise DownloadFailure(DIFFERENT, f"Es de {media['height']}p y se pidió {expected['height']}p.")
        seconds = expected.get("seconds") or 0
        if seconds and media["seconds"] and abs(media["seconds"] - seconds) > seconds * 0.03 + 5:
            raise DownloadFailure(DIFFERENT, f"Dura {media['seconds']:.0f} segundos y se esperaban {seconds:.0f}.")

    def watch(self, done, total):
        """Se llama con cada avance. Lanza DownloadFailure si va lento y aún le queda mucho."""
        if not self.can_be_slow:
            return
        now = self._clock()
        if self._started is None:
            self._started = (now, done)
            return
        began, had = self._started
        if now - began < self.WARM_UP:
            return
        speed = max(done - had, 1) / (now - began)
        self._started = (now, done)
        if speed < self.SLOW_SPEED and max(total - done, 0) / speed > self.WORTH_WAITING:
            raise DownloadFailure(SLOW, f"Va a {speed / 1024 / 1024:.1f} MB/s.")
