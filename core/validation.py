"""Input validation helpers shared by Aurion's bridge and downloader."""

import ipaddress
import re
from urllib.parse import urlsplit

_EXTENSION_ORIGIN_RE = re.compile(r"^chrome-extension://[a-p]{32}$", re.IGNORECASE)
_TASK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
_INVALID_FILENAME_CHARS_RE = re.compile(r'[\x00-\x1f<>:"/\\|?*]')


def is_trusted_extension_origin(origin: str) -> bool:
    """Accept requests only from a Chromium extension origin."""
    return isinstance(origin, str) and bool(_EXTENSION_ORIGIN_RE.fullmatch(origin))


_MEDIA_ORIGIN_HOSTS = {
    "animeflv.net",
    "jkanime.net",
    "tioanime.com",
    "monoschinos2.com",
    "streamtape.com",
    "tapecontent.net",
    "mixdrop.co",
    "mixdrop.to",
    "mixdrop.ag",
    "mp4upload.com",
    "voe.sx",
    "uqload.com",
    "yourupload.com",
    "streamwish.com",
    "filelions.to",
    "vidhide.com",
    "sprintcdn.com",
    "doodstream.com",
    "d000d.com",
}


def is_allowed_local_api_origin(origin: str) -> bool:
    """Allow the extension and the media portals/hosts that its content script monitors."""
    if is_trusted_extension_origin(origin):
        return True
    if not isinstance(origin, str) or len(origin) > 512:
        return False
    try:
        parsed = urlsplit(origin)
        if parsed.scheme.lower() not in {"http", "https"}:
            return False
        if not parsed.hostname or parsed.username is not None or parsed.password is not None:
            return False
        if parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
            return False
        host = parsed.hostname.lower().rstrip(".")
        port = parsed.port
        if port is not None and port != (443 if parsed.scheme.lower() == "https" else 80):
            return False
        return any(host == domain or host.endswith("." + domain) for domain in _MEDIA_ORIGIN_HOSTS)
    except ValueError:
        return False


DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def browser_user_agent(value) -> str:
    """El navegador que ha mandado el enlace, o uno habitual si no se sabe.

    Algunos servidores, como MixDrop, solo entregan el vídeo al navegador que pidió el enlace.
    """
    if isinstance(value, str) and re.fullmatch(r"Mozilla/[\x20-\x7e]{1,300}", value):
        return value
    return DEFAULT_USER_AGENT


DEFAULT_LANGUAGE = "es-ES,es;q=0.9,en;q=0.8"


def browser_language(value) -> str:
    """Los idiomas tal como los declara ese navegador, o los habituales si no se saben.

    LuluStream ata el enlace a este valor exacto, y Brave lo cambia un poco en cada web.
    """
    if isinstance(value, str) and re.fullmatch(r"[A-Za-z*][A-Za-z0-9*,;=.\- ]{0,120}", value):
        return value
    return DEFAULT_LANGUAGE


def is_http_url(value: str, max_length: int = 8192) -> bool:
    """Return True only for bounded absolute HTTP(S) URLs without credentials."""
    if not isinstance(value, str):
        return False
    value = value.strip()
    if not value or len(value) > max_length or any(ord(ch) < 32 for ch in value):
        return False
    try:
        parsed = urlsplit(value)
        hostname = (parsed.hostname or "").lower().rstrip(".")
        if not hostname or hostname in {"localhost", "localhost.localdomain"} or hostname.endswith((".localhost", ".local")):
            return False
        try:
            literal_ip = ipaddress.ip_address(hostname)
            if not literal_ip.is_global:
                return False
        except ValueError:
            pass
        return (
            parsed.scheme.lower() in {"http", "https"}
            and parsed.username is None
            and parsed.password is None
            and (parsed.port is None or 1 <= parsed.port <= 65535)
        )
    except ValueError:
        return False


def is_trusted_youtube_url(value: str) -> bool:
    """Accept public HTTPS YouTube video/channel/playlist URLs only."""
    if not is_http_url(value, max_length=2048):
        return False
    try:
        parsed = urlsplit(value.strip())
        hostname = (parsed.hostname or "").lower().rstrip(".")
        allowed_hosts = {
            "youtube.com",
            "www.youtube.com",
            "m.youtube.com",
            "music.youtube.com",
            "youtu.be",
            "www.youtube-nocookie.com",
            "youtube-nocookie.com",
        }
        return (
            parsed.scheme.lower() == "https"
            and parsed.username is None
            and parsed.password is None
            and hostname in allowed_hosts
            and (parsed.port is None or parsed.port == 443)
        )
    except ValueError:
        return False


def is_trusted_update_url(value: str) -> bool:
    """Accept only downloadable ZIP assets attached to official Aurion releases."""
    if not isinstance(value, str) or len(value) > 4096:
        return False
    try:
        parsed = urlsplit(value.strip())
        if (
            parsed.scheme.lower() != "https"
            or parsed.username is not None
            or parsed.password is not None
            or (parsed.port is not None and parsed.port != 443)
        ):
            return False
        if parsed.hostname == "github.com":
            return parsed.path.startswith("/Manolilloo/Aurion/releases/download/")
        # Los ZIP de código fuente no contienen Aurion.exe y no son instalables.
        return False
    except ValueError:
        return False


def is_trusted_update_redirect_url(value: str) -> bool:
    """Validate final HTTPS hosts used by GitHub release-asset redirects."""
    if not isinstance(value, str) or len(value) > 4096:
        return False
    try:
        parsed = urlsplit(value.strip())
        return (
            parsed.scheme.lower() == "https"
            and parsed.username is None
            and parsed.password is None
            and (parsed.port is None or parsed.port == 443)
            and (parsed.hostname or "").lower() in {
                "github.com",
                "api.github.com",
                "release-assets.githubusercontent.com",
                "objects.githubusercontent.com",
            }
        )
    except ValueError:
        return False


def is_safe_task_id(value: str) -> bool:
    """Task IDs are used in temp paths and DOM/JavaScript identifiers."""
    return isinstance(value, str) and bool(_TASK_ID_RE.fullmatch(value))


def sanitize_path_component(value: str, default: str = "video", max_length: int = 80) -> str:
    """Build a safe single path component, including Windows reserved names."""
    if not isinstance(value, str):
        value = str(value or "")
    cleaned = _INVALID_FILENAME_CHARS_RE.sub("_", value).strip().rstrip(". ")
    cleaned = cleaned[:max_length].rstrip(". ")
    if not cleaned or cleaned in {".", ".."}:
        cleaned = default

    stem = cleaned.split(".", 1)[0].upper()
    reserved = {"CON", "PRN", "AUX", "NUL"} | {
        f"{prefix}{number}" for prefix in ("COM", "LPT") for number in range(1, 10)
    }
    if stem in reserved:
        cleaned = f"_{cleaned}"
    return cleaned or default
