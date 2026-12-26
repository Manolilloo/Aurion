"""De qué página sale cada enlace de vídeo y por qué puede fallar una descarga."""
import html
import json
import re
from urllib.parse import parse_qs, urlparse

from .validation import is_http_url

MISSING, OFFLINE, INCOMPLETE, NOT_A_VIDEO, NO_SPACE, QUOTA, BUSY, UNKNOWN = (
    "missing", "offline", "incomplete", "not_a_video", "no_space", "quota", "busy", "unknown"
)

MAX_INDEX_BYTES = 16 * 1024 * 1024

_CLUES = (
    (NO_SPACE, r"no space left|errno 28|not enough space|espacio en (?:el )?disco"),
    (MISSING, r"\b(?:401|403|404|410)\b"),
    (OFFLINE, r"getaddrinfo|timed? ?out|connection|remote end closed|incomplete ?read|unreachable|\b(?:429|50[0-4])\b"),
    (NOT_A_VIDEO, r"unsupported url|no video formats|invalid data found|vídeo de prueba"),
)


class DownloadFailure(Exception):
    """Lo descargado no sirve. `reason` dice por qué."""

    def __init__(self, reason, message=""):
        super().__init__(message or reason)
        self.reason = reason


def failure_reason(error):
    if isinstance(error, DownloadFailure):
        return error.reason
    text = str(error or "").lower()
    return next((reason for reason, clue in _CLUES if re.search(clue, text)), UNKNOWN)


def origin_of(url):
    """`https://web.com` de una dirección, o '' si no la tiene."""
    parsed = urlparse(url or "")
    return f"{parsed.scheme}://{parsed.netloc}" if parsed.scheme in {"http", "https"} and parsed.netloc else ""


def is_mixdrop_page(url):
    """MixDrop cambia de dominio a menudo: mixdrop.ag, mxdrop.st, m1xdrop.net..."""
    return bool(re.search(r"(?:^|\.)m[i1]?xdro?p\w*\.", urlparse(url or "").hostname or ""))


def find_mp4_index(head, total):
    """
    Dónde está el índice de un MP4 del que solo se tiene el principio: (posición, bytes, fin de la cabecera),
    o None si no es un MP4 o no se ve. El índice (moov) dice la calidad y la duración sin bajar el vídeo.
    """
    position = 0
    while position + 16 <= len(head):
        size, kind, header = int.from_bytes(head[position:position + 4], "big"), head[position + 4:position + 8], 8
        if size == 1:
            size, header = int.from_bytes(head[position + 8:position + 16], "big"), 16
        if (not position and kind != b"ftyp") or not kind.isalnum() or size < header:
            return None
        if kind == b"moov":
            return (position, size, position) if size <= MAX_INDEX_BYTES else None
        following = position + size
        if kind == b"mdat":
            # Detrás del vídeo solo puede ir el índice
            left = total - following
            return (following, left, position) if 8 < left <= MAX_INDEX_BYTES else None
        position = following
    return None


def is_jkanime_player(url):
    """El reproductor propio de JKAnime. Su página da un enlace nuevo cada vez que se abre."""
    return bool(re.match(r"https://jkanime\.net/jkplayer/umv?\?e=[^&]{10,}", url or "", re.IGNORECASE))


def is_okru_player(url):
    return bool(re.match(r"https?://(?:www\.|m\.)?ok\.ru/video(?:embed)?/\d{6,}", url or "", re.IGNORECASE))


def read_okru_video(page):
    """La lista de calidades que OK.ru lleva escrita en su reproductor, o '' si el vídeo ya no está."""
    options = re.search(r'data-options="([^"]*flashvars[^"]*)"', page or "")
    try:
        metadata = json.loads(html.unescape(options[1]))["flashvars"]["metadata"]
        # Unas veces va como texto dentro del texto y otras tal cual
        video = json.loads(metadata) if isinstance(metadata, str) else metadata
        return next((link for link in (video.get("hlsManifestUrl"), video.get("ondemandHls")) if is_http_url(link)), "")
    except (TypeError, KeyError, ValueError, AttributeError):
        return ""


def is_player_page(url):
    """Página de un reproductor (/e/abc, /embed-abc.html), no el vídeo ni la web de anime."""
    if is_jkanime_player(url) or is_okru_player(url):
        return True
    path = urlparse(url or "").path.lower()
    return bool(re.search(r"/(?:e|v|d|embed)/[^/]+|/embed[-_]\w+", path)) and not path.endswith((".mp4", ".m3u8", ".mkv"))


def video_id_in(url):
    """Nombre que el reproductor da al vídeo: es el mismo en su página y en el enlace. None si no se ve."""
    parsed = urlparse(url or "")
    host = parsed.hostname or ""
    if host.endswith("mxcontent.net"):
        found = re.fullmatch(r"/v\d*/(\w+)\.mp4", parsed.path)
    elif "streamtape" in host:
        return (parse_qs(parsed.query).get("id") or [None])[0]
    else:
        # LuluStream, VOE, StreamWish...: /hls2/03/02862/e2pctaoc42sp_h/index-v1-a1.m3u8
        found = re.search(r"/([a-z0-9]{12})_[a-z,][^/]*/[^/]+$", parsed.path)
    return found.group(1) if found else None


def player_pages(url, page_ref="", player_ref=""):
    """Páginas donde pedir otra vez este mismo vídeo, de la más segura a la menos."""
    pages = [player_ref, page_ref] if is_player_page(player_ref) else [page_ref]
    video = video_id_in(url)
    if video:
        host = urlparse(url).hostname or ""
        site = origin_of(player_ref) or origin_of(page_ref)
        if host.endswith("mxcontent.net") and not is_mixdrop_page(site):
            site = "https://mixdrop.ag"
        elif "streamtape" in host:
            site = origin_of(url)
        if site:
            pages.append(f"{site}/e/{video}")
    return [page for page in dict.fromkeys(pages) if page != url and is_player_page(page)]


# Vídeos de prueba que algunos reproductores dejan a la vista para engañar a los descargadores.
_DECOY_HOSTS = ("test-videos.co.uk", "sample-videos.com")
_NOT_VIDEO = re.compile(r"\.(?:ts|m4s|aac|mp3|vtt|srt|key|css|js|json|png|jpe?g|gif|svg|webp|woff2?)$", re.IGNORECASE)


def is_decoy_video_url(url):
    """Indica si la dirección es un vídeo señuelo y no el episodio."""
    try:
        host = (urlparse(str(url)).hostname or "").lower()
    except ValueError:
        return False
    return any(host == decoy or host.endswith("." + decoy) for decoy in _DECOY_HOSTS)


def may_be_video(url):
    """Descarta trozos sueltos, subtítulos, imágenes y señuelos antes de que lleguen a la cola."""
    return not is_decoy_video_url(url) and not _NOT_VIDEO.search(urlparse(url).path)
