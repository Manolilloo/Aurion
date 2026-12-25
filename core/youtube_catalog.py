"""Búsquedas, canales, listas y fichas de YouTube, en español y con caché en memoria."""
from collections import OrderedDict
import json
import re
import ssl
import threading
import time
import urllib.error
import urllib.request

API_URL = "https://www.youtube.com/youtubei/v1/"
CLIENT = {"clientName": "WEB", "clientVersion": "2.20260815.01.00", "hl": "es", "gl": "ES"}
HEADERS = {
    "Content-Type": "application/json",
    "Origin": "https://www.youtube.com",
    "Accept-Language": "es-ES,es;q=0.9",
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36"
    ),
}
SEARCH_FILTERS = {"video": "EgIQAQ==", "playlist": "EgIQAw=="}
VIDEOS_TAB = "EgZ2aWRlb3PyBgQKAjoA"
MAX_RESPONSE_BYTES = 12 * 1024 * 1024
MAX_LIST_VIDEOS = 500
LISTING_TTL = 10 * 60
INFO_TTL = 30 * 60      # las direcciones de descarga caducan a las 6 horas
NO_SUBSCRIBERS = "--"

_VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_VIDEO_LINK = re.compile(r"(?:[?&]v=|youtu\.be/|/shorts/|/embed/|/live/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])")
_LIST_LINK = re.compile(r"[?&]list=([A-Za-z0-9_-]{10,60})")
_CLOCK = re.compile(r"\d+(?::\d{2}){1,2}")
_COUNT = re.compile(r"([\d.,]+\s*(?:K|M|mil|millones)?\s*(?:M\b)?)", re.IGNORECASE)
_LABEL = re.compile(r"(\d{3,4})p")

_ERRORS = (
    ("private video", "Este vídeo es privado."),
    ("privado", "Este vídeo es privado."),
    ("privada", "Esta lista es privada."),
    ("members-only", "Este vídeo es solo para miembros del canal."),
    ("miembros", "Este vídeo es solo para miembros del canal."),
    ("join this channel", "Este vídeo es solo para miembros del canal."),
    ("confirm your age", "YouTube pide iniciar sesión para comprobar la edad."),
    ("tu edad", "YouTube pide iniciar sesión para comprobar la edad."),
    ("eres un bot", "YouTube pide iniciar sesión antes de dejar ver este vídeo. Prueba dentro de un rato."),
    ("not a bot", "YouTube pide iniciar sesión antes de dejar ver este vídeo. Prueba dentro de un rato."),
    ("tu país", "Este vídeo no está disponible en tu país."),
    ("country", "Este vídeo no está disponible en tu país."),
    ("premieres in", "Este vídeo todavía no se ha estrenado."),
    ("live event will begin", "Este directo todavía no ha empezado."),
    ("copyright", "Este vídeo se retiró por derechos de autor."),
    ("removed", "Este vídeo ya no existe."),
    ("no existe", "No existe, o ya no está en YouTube."),
    ("no está disponible", "Este vídeo no está disponible."),
    ("unavailable", "Este vídeo no está disponible."),
    ("not available", "Este vídeo no está disponible."),
)
OFFLINE = "No se ha podido conectar con YouTube."


class _Silent:
    """Los fallos de yt-dlp se cuentan en la interfaz, no en la consola."""

    def debug(self, message):
        pass

    info = warning = error = debug


class YouTubeError(Exception):
    """Fallo con un mensaje que se puede enseñar tal cual."""


def friendly_error(error):
    text = str(error or "").lower()
    for marker, message in _ERRORS:
        if marker in text:
            return message
    if any(word in text for word in ("getaddrinfo", "urlopen", "timed out", "connection", "unable to download")):
        return OFFLINE
    return "YouTube no ha dejado abrir este vídeo."


def video_id_from(value):
    """Identificador del vídeo al que apunta un enlace o un identificador suelto."""
    text = str(value or "").strip()
    if _VIDEO_ID.fullmatch(text):
        return text
    match = _VIDEO_LINK.search(text)
    return match.group(1) if match else None


def list_id_from(value):
    text = str(value or "").strip()
    match = _LIST_LINK.search(text)
    found = match.group(1) if match else text
    if found.startswith("VL"):
        found = found[2:]
    return found if re.fullmatch(r"[A-Za-z0-9_-]{10,60}", found) else None


def clock(seconds):
    seconds = int(seconds or 0)
    if seconds <= 0:
        return "--:--"
    hours, rest = divmod(seconds, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes}:{secs:02d}"


def clock_seconds(text):
    match = _CLOCK.fullmatch(str(text or "").strip())
    if not match:
        return 0
    total = 0
    for part in match.group(0).split(":"):
        total = total * 60 + int(part)
    return total


def short_number(value):
    """1264000 -> '1,26 M': tres cifras y sin redondear hacia arriba, como YouTube."""
    if not isinstance(value, (int, float)) or value < 0:
        return ""
    value = int(value)
    for size, suffix in ((1_000_000, " M"), (1_000, " K")):
        if value >= size:
            whole = value // size
            decimals = 2 if whole < 10 else 1 if whole < 100 else 0
            rest = f"{value % size * 10 ** decimals // size:0{decimals}d}".rstrip("0") if decimals else ""
            return f"{whole},{rest}{suffix}" if rest else f"{whole}{suffix}"
    return str(value)


def long_number(value):
    """1392216 -> '1.392.216'"""
    return f"{int(value):,}".replace(",", ".") if isinstance(value, (int, float)) and value >= 0 else ""


def _count(text):
    match = _COUNT.search(str(text or "").replace("\xa0", " "))
    return match.group(1).strip() if match else ""


def _walk(node, key):
    """Todos los valores guardados bajo `key`, en el orden de la página."""
    stack = [node]
    while stack:
        current = stack.pop()
        if isinstance(current, dict):
            if key in current:
                yield current[key]
            stack.extend(value for name, value in reversed(current.items()) if name != key)
        elif isinstance(current, list):
            stack.extend(reversed(current))


def _first(node, key, default=None):
    return next(_walk(node, key), default)


def _text(node):
    if isinstance(node, str):
        return node.strip()
    if not isinstance(node, dict):
        return ""
    if isinstance(node.get("content"), str):
        return node["content"].strip()
    if isinstance(node.get("simpleText"), str):
        return node["simpleText"].strip()
    return "".join(run.get("text", "") for run in node.get("runs") or []).strip()


def _channel_link(node):
    for endpoint in _walk(node, "browseEndpoint"):
        browse_id = str(endpoint.get("browseId") or "")
        if browse_id.startswith("UC"):
            return f"https://www.youtube.com/channel/{browse_id}"
    return ""


def _picture(node):
    best = ""
    width = -1
    for sources in list(_walk(node, "sources")) + list(_walk(node, "thumbnails")):
        for source in sources if isinstance(sources, list) else []:
            url = source.get("url") if isinstance(source, dict) else None
            if url and int(source.get("width") or 0) > width:
                best, width = url, int(source.get("width") or 0)
    # Con sus parámetros, YouTube manda difuminadas las que marca como sensibles; sin ellos, la normal
    match = re.match(r"(?:https:)?//i\d*\.ytimg\.com/vi(?:_webp)?/([\w-]{11})/", best)
    if match:
        return f"https://i.ytimg.com/vi/{match.group(1)}/hqdefault.jpg"
    return "https:" + best if best.startswith("//") else best


def _video(video_id, title, seconds, **extra):
    return {
        "id": video_id,
        "is_playlist": False,
        "title": title,
        "uploader": extra.get("uploader") or "",
        "channel_url": extra.get("channel_url") or "",
        "duration": clock(seconds),
        "seconds": int(seconds or 0),
        "views": extra.get("views") or "",
        "published": extra.get("published") or "",
        "live": bool(extra.get("live")),
        "url": f"https://www.youtube.com/watch?v={video_id}",
        "thumbnail": extra.get("thumbnail") or f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg",
    }


def parse_video(renderer):
    """Resultado de búsqueda clásico (`videoRenderer`)."""
    video_id = str(renderer.get("videoId") or "")
    title = _text(renderer.get("title"))
    if not _VIDEO_ID.fullmatch(video_id) or not title:
        return None
    owner = renderer.get("ownerText") or renderer.get("shortBylineText") or {}
    length = _text(renderer.get("lengthText"))
    return _video(
        video_id, title, clock_seconds(length),
        uploader=_text(owner), channel_url=_channel_link(owner),
        views=_count(_text(renderer.get("shortViewCountText"))),
        published=_text(renderer.get("publishedTimeText")),
        live=not length, thumbnail=_picture(renderer.get("thumbnail")),
    )


def parse_lockup(lockup):
    """Ficha nueva de YouTube (`lockupViewModel`): un vídeo o una lista."""
    kind = str(lockup.get("contentType") or "")
    content_id = str(lockup.get("contentId") or "")
    metadata = _first(lockup, "lockupMetadataViewModel") or {}
    title = _text(metadata.get("title"))
    if not content_id or not title:
        return None
    parts = []
    for row in _first(metadata, "metadataRows") or []:
        parts.extend(row.get("metadataParts") or [])
    texts = [_text(part.get("text")) for part in parts]
    author = next((part for part in parts if _channel_link(part)), None)
    badges = [_text(badge.get("text")) for badge in _walk(lockup.get("contentImage"), "thumbnailBadgeViewModel")]
    uploader = _text(author.get("text")) if author else ""

    if kind.endswith("_PLAYLIST"):
        number = next((re.search(r"[\d.]+", badge) for badge in badges if re.search(r"\d", badge)), None)
        return {
            "id": content_id,
            "is_playlist": True,
            "title": title,
            "uploader": uploader or "YouTube",
            "channel_url": _channel_link(author),
            "item_count": int(number.group(0).replace(".", "")) if number else 0,
            "url": f"https://www.youtube.com/playlist?list={content_id}",
            "thumbnail": _picture(lockup.get("contentImage")),
        }
    if not kind.endswith("_VIDEO") or not _VIDEO_ID.fullmatch(content_id):
        return None
    seconds = next((clock_seconds(badge) for badge in badges if clock_seconds(badge)), 0)
    return _video(
        content_id, title, seconds,
        uploader=uploader, channel_url=_channel_link(author),
        views=next((_count(text) for text in texts if "visualiza" in text or "views" in text), ""),
        published=next((text for text in texts if re.match(r"(?:hace|emitido|estrenado)\b", text, re.I)), ""),
        live=not seconds, thumbnail=_picture(lockup.get("contentImage")),
    )


def _items(node, wanted):
    """Fichas del tipo pedido, sin repetir y en el orden de la página."""
    stack, found, seen = [node], [], set()
    while stack:
        current = stack.pop()
        if isinstance(current, dict):
            item = None
            if "videoRenderer" in current:
                item = parse_video(current["videoRenderer"])
            elif "lockupViewModel" in current:
                item = parse_lockup(current["lockupViewModel"])
            else:
                stack.extend(reversed([v for v in current.values() if isinstance(v, (dict, list))]))
            if item and item["is_playlist"] == (wanted == "playlist") and item["id"] not in seen:
                seen.add(item["id"])
                found.append(item)
        elif isinstance(current, list):
            stack.extend(reversed(current))
    return found


def _next_page(node):
    """Marca de la página siguiente: la del final de la lista, no la de los filtros."""
    token = None
    for item in _walk(node, "continuationItemRenderer"):
        token = _first(item, "token") or token
    if token:
        return token
    for item in _walk(node, "continuationItemViewModel"):
        token = _first(item, "token") or token
    return token


class _Listing:
    """Resultados que se van pidiendo por páginas y no se vuelven a descargar."""

    def __init__(self):
        self.lock = threading.Lock()
        self.born = time.monotonic()
        self.items = []
        self.seen = set()
        self.token = None
        self.started = False
        self.header = {}

    def add(self, items):
        fresh = [item for item in items if item["id"] not in self.seen]
        self.seen.update(item["id"] for item in fresh)
        self.items.extend(fresh)
        return len(fresh)


class YouTubeCatalog:
    def __init__(self, post=None, extract=None):
        self._post = post or self._post_api
        self._extract = extract or self._extract_with_yt_dlp
        self._context = None
        self._lock = threading.Lock()
        self._listings = OrderedDict()
        self._infos = OrderedDict()
        self._browse_ids = {}

    # ---------------------------------------------------------------- red

    def _post_api(self, endpoint, body):
        if self._context is None:
            self._context = ssl.create_default_context()
        payload = json.dumps({"context": {"client": CLIENT}, **body}).encode("utf-8")
        request = urllib.request.Request(f"{API_URL}{endpoint}?prettyPrint=false", payload, HEADERS)
        with urllib.request.urlopen(request, timeout=10, context=self._context) as response:
            data = response.read(MAX_RESPONSE_BYTES + 1)
        if len(data) > MAX_RESPONSE_BYTES:
            raise ValueError("Respuesta de YouTube demasiado grande.")
        return json.loads(data)

    def _call(self, endpoint, **body):
        try:
            return self._post(endpoint, body)
        except urllib.error.HTTPError as error:
            error.close()
            if error.code in (400, 404):
                raise YouTubeError("YouTube no encuentra esa página.") from error
            raise YouTubeError(f"YouTube ha respondido con un error {error.code}.") from error
        except (OSError, ValueError) as error:
            raise YouTubeError(OFFLINE) from error

    @staticmethod
    def _extract_with_yt_dlp(url, options=None):
        import yt_dlp

        base = {
            "quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True,
            "socket_timeout": 12, "logger": _Silent(), "extractor_args": {"youtube": {"lang": ["es"]}},
        }
        with yt_dlp.YoutubeDL({**base, **(options or {})}) as downloader:
            return downloader.extract_info(url, download=False)

    def _listing(self, key):
        with self._lock:
            listing = self._listings.get(key)
            if listing is None or time.monotonic() - listing.born > LISTING_TTL:
                listing = self._listings[key] = _Listing()
            self._listings.move_to_end(key)
            while len(self._listings) > 24:
                self._listings.popitem(last=False)
            return listing

    def _forget(self, key):
        with self._lock:
            self._listings.pop(key, None)

    def _fill(self, listing, needed, wanted, first, more):
        """Pide páginas hasta tener `needed` fichas o hasta que no haya más."""
        empty = 0
        while len(listing.items) < needed and (not listing.started or listing.token) and empty < 3:
            if listing.started:
                page = more(listing.token)
            else:
                page = first()
            token = _next_page(page)
            listing.started = True
            listing.token = token if token != listing.token else None
            empty = 0 if listing.add(_items(page, wanted)) else empty + 1

    # ------------------------------------------------------------ búsqueda

    def search(self, query, kind="video", start=0, count=12):
        """Devuelve {'items', 'more'}; lanza YouTubeError si no hay conexión."""
        kind = kind if kind in SEARCH_FILTERS else "video"
        key = ("search", kind, query.casefold())
        listing = self._listing(key)
        with listing.lock:
            try:
                self._fill(
                    listing, start + count, kind,
                    lambda: self._call("search", query=query, params=SEARCH_FILTERS[kind]),
                    lambda token: self._call("search", continuation=token),
                )
            except YouTubeError:
                if len(listing.items) <= start:
                    self._forget(key)
                    raise
            items = listing.items[start:start + count]
            return {"items": items, "more": len(listing.items) > start + count or bool(listing.token)}

    # -------------------------------------------------------------- canal

    def _browse_id(self, target):
        match = re.search(r"/channel/(UC[A-Za-z0-9_-]{22})", target)
        if match:
            return match.group(1)
        reply = self._call("navigation/resolve_url", url=target)
        endpoint = _first(reply, "browseEndpoint") or {}
        browse_id = str(endpoint.get("browseId") or "")
        if not browse_id.startswith("UC"):
            raise YouTubeError("Ese enlace no es de un canal.")
        return browse_id

    @staticmethod
    def _channel_header(page, browse_id):
        header = _first(page, "pageHeaderViewModel") or {}
        about = _first(page, "channelMetadataRenderer") or {}
        texts = [
            _text(part.get("text"))
            for row in _first(header.get("metadata"), "metadataRows") or []
            for part in row.get("metadataParts") or []
        ]
        avatar = _picture(header.get("image")) or _picture(about.get("avatar"))
        return {
            "title": about.get("title") or _text(_first(header, "text")) or "Canal",
            "url": f"https://www.youtube.com/channel/{browse_id}",
            "handle": next((text for text in texts if text.startswith("@")), ""),
            "avatar": re.sub(r"=s\d+-", "=s240-", avatar),
            "banner": _picture(header.get("banner")),
            "subscribers": next((_count(t) for t in texts if "suscriptor" in t), "") or NO_SUBSCRIBERS,
            "video_count": next((_count(t) for t in texts if "vídeo" in t or "video" in t), ""),
            "description": str(about.get("description") or "").strip()[:600],
        }

    def channel(self, target, start=0, count=24):
        browse_id = self._browse_ids.get(target) or self._browse_id(target)
        self._browse_ids[target] = browse_id
        key = ("channel", browse_id)
        listing = self._listing(key)

        def first():
            page = self._call("browse", browseId=browse_id, params=VIDEOS_TAB)
            listing.header = self._channel_header(page, browse_id)
            tabs = [tab for tab in _walk(page.get("contents"), "tabRenderer") if tab.get("selected")]
            return tabs[0] if tabs else page

        with listing.lock:
            try:
                self._fill(listing, start + count, "video", first, lambda t: self._call("browse", continuation=t))
            except YouTubeError:
                if len(listing.items) <= start:
                    self._forget(key)
                    raise
            title = listing.header.get("title", "")
            videos = [
                {**item, "uploader": item["uploader"] or title,
                 "channel_url": item["channel_url"] or listing.header.get("url", "")}
                for item in listing.items[start:start + count]
            ]
            more = len(listing.items) > start + count or bool(listing.token)
            return {**listing.header, "videos": videos, "more": more}

    # --------------------------------------------------------------- lista

    def playlist(self, list_id):
        if list_id.startswith("RD"):
            return self._playlist_with_yt_dlp(list_id)
        key = ("list", list_id)
        listing = self._listing(key)

        def first():
            page = self._call("browse", browseId="VL" + list_id)
            header = _first(page, "pageHeaderViewModel") or {}
            texts = [
                _text(part.get("text")) or _text(_first(part, "text"))
                for row in _first(header.get("metadata"), "metadataRows") or []
                for part in row.get("metadataParts") or []
            ]
            meta = _first(page, "playlistMetadataRenderer") or {}
            listing.header = {
                "title": meta.get("title") or _text(_first(header, "text")) or "Lista de YouTube",
                "uploader": re.sub(r"^de\s+", "", texts[0]) if texts else "",
                "description": str(meta.get("description") or "").strip()[:600],
            }
            return page.get("contents") or {}

        with listing.lock:
            try:
                self._fill(listing, MAX_LIST_VIDEOS, "video", first, lambda t: self._call("browse", continuation=t))
            except YouTubeError:
                if not listing.items:
                    self._forget(key)
                    raise
            videos = [dict(item) for item in listing.items[:MAX_LIST_VIDEOS]]
            header = dict(listing.header)
        if not videos:
            self._forget(key)
            return self._playlist_with_yt_dlp(list_id)
        return self._playlist_result(list_id, header, videos)

    @staticmethod
    def _playlist_result(list_id, header, videos):
        return {
            "id": list_id,
            "title": header.get("title") or "Lista de YouTube",
            "uploader": header.get("uploader") or "YouTube",
            "description": header.get("description") or "",
            "url": f"https://www.youtube.com/playlist?list={list_id}",
            "thumbnail": videos[0]["thumbnail"] if videos else "",
            "item_count": len(videos),
            "seconds": sum(video["seconds"] for video in videos),
            "videos": videos,
        }

    def _playlist_with_yt_dlp(self, list_id):
        url, limit = f"https://www.youtube.com/playlist?list={list_id}", MAX_LIST_VIDEOS
        if list_id.startswith("RD") and _VIDEO_ID.fullmatch(list_id[-11:]):
            # Las mezclas automáticas no acaban nunca y solo se abren desde su vídeo
            url, limit = f"https://www.youtube.com/watch?v={list_id[-11:]}&list={list_id}", 50
        try:
            info = self._extract(url, {
                "extract_flat": "in_playlist", "noplaylist": False, "ignoreerrors": True,
                "playlist_items": f"1-{limit}",
            }) or {}
        except Exception as error:
            raise YouTubeError(friendly_error(error)) from error
        videos = [
            _video(
                entry["id"], entry["title"], entry.get("duration"),
                uploader=entry.get("channel") or entry.get("uploader"),
                channel_url=entry.get("channel_url"),
            )
            for entry in info.get("entries") or []
            if entry and entry.get("title") and _VIDEO_ID.fullmatch(str(entry.get("id") or ""))
            and entry["title"].lower() not in ("[private video]", "[deleted video]")
        ]
        if not videos:
            raise YouTubeError("Esta lista es privada o está vacía.")
        return self._playlist_result(list_id, {
            "title": info.get("title"), "uploader": info.get("uploader") or info.get("channel"),
        }, videos)

    # --------------------------------------------------------------- vídeo

    def info(self, video_id, fresh=False, options=None):
        """Ficha completa de yt-dlp, con las direcciones de descarga. Se reutiliza media hora."""
        key = video_id
        with self._lock:
            saved = self._infos.get(key)
            if saved and not fresh and time.monotonic() - saved["born"] < INFO_TTL:
                self._infos.move_to_end(key)
                ready = saved
            else:
                ready = self._infos[key] = {"born": time.monotonic(), "lock": threading.Lock(), "data": None}
            while len(self._infos) > 40:
                self._infos.popitem(last=False)
        with ready["lock"]:
            if ready["data"] is None:
                try:
                    data = self._extract(f"https://www.youtube.com/watch?v={video_id}", options)
                    if not data:
                        raise YouTubeError("Este vídeo no está disponible.")
                    ready["data"] = data
                except Exception as error:
                    with self._lock:
                        if self._infos.get(key) is ready:
                            del self._infos[key]
                    if isinstance(error, YouTubeError):
                        raise
                    raise YouTubeError(friendly_error(error)) from error
            return ready["data"]

    def details(self, video_id):
        from .youtube_media import available_qualities

        info = self.info(video_id)
        seconds = int(info.get("duration") or 0)
        live = info.get("live_status") in {"is_live", "is_upcoming", "post_live"}
        subscribers = info.get("channel_follower_count")
        return {
            "id": video_id,
            "title": info.get("title") or "Vídeo de YouTube",
            "uploader": info.get("channel") or info.get("uploader") or "",
            "channel_url": info.get("channel_url") or info.get("uploader_url") or "",
            "subscribers": short_number(subscribers) or NO_SUBSCRIBERS,
            "views": long_number(info.get("view_count")),
            "date": str(info.get("upload_date") or ""),
            "seconds": seconds,
            "duration": clock(seconds),
            "live": live,
            "url": f"https://www.youtube.com/watch?v={video_id}",
            "thumbnail": f"https://i.ytimg.com/vi/{video_id}/maxresdefault.jpg",
            "qualities": [] if live else available_qualities(info),
            "audio_bytes": seconds * 40_000,
            "storyboard": _storyboard(info),
            "chapters": [
                {"title": str(chapter.get("title") or ""), "start": float(chapter.get("start_time") or 0)}
                for chapter in (info.get("chapters") or [])[:200]
            ],
        }


def _storyboard(info):
    """Tira de fotogramas más nítida del vídeo, con la forma de cada hoja."""
    boards = [
        item for item in info.get("formats") or []
        if item.get("ext") == "mhtml" and item.get("fragments") and item.get("fps")
    ]
    if not boards:
        return None
    board = max(boards, key=lambda item: item.get("width") or 0)
    sheets = [str(fragment.get("url") or "") for fragment in board["fragments"]]
    if not all(url.startswith("https://i.ytimg.com/") for url in sheets):
        return None
    return {
        "width": board.get("width"), "height": board.get("height"),
        "columns": board.get("columns"), "rows": board.get("rows"),
        "fps": board["fps"], "sheets": sheets[:400],
    }
