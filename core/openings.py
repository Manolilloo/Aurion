"""Openings y endings de una serie según AnimeThemes: nombre, autor, episodios y audio.

El audio se entrega por trozos porque su servidor no permite leerlo desde la interfaz, que
lo necesita para sonar y para mover el vinilo al ritmo.
"""
import base64
import json
import re
import urllib.request
from urllib.parse import urlsplit

API_URL = "https://graphql.animethemes.moe/"
AUDIO_HOST = "a.animethemes.moe"
HEADERS = {"User-Agent": "Aurion"}
CHUNK_BYTES = 1024 * 1024
MAX_AUDIO_BYTES = 16 * 1024 * 1024
MAX_REPLY_BYTES = 2 * 1024 * 1024

QUERY = """
query ($id: [Int!]) {
  filterAnimeByExternalSite(site: ANILIST, id: $id) {
    themes {
      type
      sequence
      song { title { romaji native } staff { role alias artist { name { main } } } }
      entries { episodes nsfw videos { nodes { audio { link } } } }
    }
  }
}
"""


def is_opening_audio(url):
    try:
        parts = urlsplit(url)
        return parts.scheme == "https" and parts.hostname == AUDIO_HOST and parts.port in (None, 443)
    except (AttributeError, TypeError, ValueError):
        return False


def _audio_of(theme):
    for entry in theme.get("entries") or []:
        if entry.get("nsfw"):
            continue
        for video in (entry.get("videos") or {}).get("nodes") or []:
            link = (video.get("audio") or {}).get("link")
            if is_opening_audio(link):
                return link
    return None


def _episodes_of(theme):
    """[[1, 47], [1000, 1000]] de "1-47" y "1000". Un final null es que aún suena."""
    spans = []
    for entry in theme.get("entries") or []:
        for start, dash, end in re.findall(r"(\d+)(-?)(\d*)", str(entry.get("episodes") or "")):
            spans.append([int(start), int(end) if end else None if dash else int(start)])
    return spans


def parse_openings(reply):
    """Openings y después endings: {kind, number, title, artist, audio, episodes}. El autor queda vacío si no consta.

    Una respuesta sin lista es un fallo del servicio, no una serie sin música: se avisa para poder reintentarlo.
    """
    found = (reply.get("data") or {}).get("filterAnimeByExternalSite")
    if not isinstance(found, list):
        raise ValueError(f"AnimeThemes no contesta lo esperado: {str(reply.get('errors'))[:200]}")
    openings = {}
    for anime in found:
        for theme in anime.get("themes") or []:
            song = theme.get("song") or {}
            names = song.get("title") or {}
            title = names.get("romaji") or names.get("native")
            audio = _audio_of(theme)
            number = theme.get("sequence") or 1
            key = (("OP", "ED").index(theme["type"]) if theme.get("type") in ("OP", "ED") else None, number)
            if key[0] is None or not title or not audio or key in openings:
                continue
            artists = []
            for performance in song.get("staff") or []:
                if performance.get("role") != "Performance":
                    continue
                name = performance.get("alias") or ((performance.get("artist") or {}).get("name") or {}).get("main")
                if name and name not in artists:
                    artists.append(name)
            openings[key] = {
                "kind": theme["type"], "number": number, "title": title, "artist": ", ".join(artists), "audio": audio,
                "episodes": _episodes_of(theme),
            }
    return [openings[key] for key in sorted(openings)]


def fetch_openings(anilist_id):
    body = json.dumps({"query": QUERY, "variables": {"id": [anilist_id]}}).encode("utf-8")
    request = urllib.request.Request(API_URL, data=body, headers={**HEADERS, "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=8) as response:
        return parse_openings(json.loads(response.read(MAX_REPLY_BYTES).decode("utf-8")))


def fetch_audio_chunk(url, start):
    """Un trozo del audio en base64 y el tamaño total; None si no es un audio admitido."""
    if not is_opening_audio(url) or isinstance(start, bool) or not isinstance(start, int) or not 0 <= start < MAX_AUDIO_BYTES:
        return None
    headers = {**HEADERS, "Range": f"bytes={start}-{start + CHUNK_BYTES - 1}"}
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=12) as response:
        total = re.fullmatch(r"bytes \d+-\d+/(\d+)", response.headers.get("Content-Range") or "")
        kind = response.headers.get("Content-Type") or ""
        if response.status != 206 or not total or int(total[1]) > MAX_AUDIO_BYTES or not kind.startswith("audio/"):
            return None
        data = response.read(CHUNK_BYTES)
    return {"data": base64.b64encode(data).decode("ascii"), "total": int(total[1]), "type": kind}
