"""Descarga de vídeos de YouTube: pistas que existen, recorte exacto y progreso en bytes reales."""
from collections import namedtuple
from concurrent.futures import ThreadPoolExecutor
import os
import re
import shutil
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

from .range_downloader import RangeDownloadCancelled, RangeDownloadError, download_in_ranges

CLASSES = (144, 240, 360, 480, 720, 1080, 1440, 2160, 4320)
CHUNK_BYTES = 8 * 1024 * 1024        # YouTube frena las peticiones de más de 10 MB
INDEX_BYTES = 256 * 1024
MAX_INDEX_BYTES = 4 * 1024 * 1024
MP3_BYTES_PER_SECOND = 40_000        # 320 kbps
# Recodificar para que el corte sea exacto cuesta tiempo: por encima de esto se copia tal cual
MAX_REENCODE_PIXELS = 1920 * 1080 * 60 * 90

Clip = namedtuple("Clip", "start end")
Result = namedtuple("Result", "path label")


class YouTubeCancelled(Exception):
    """El usuario ha cancelado la descarga."""


class YouTubeMediaError(Exception):
    """No se ha podido preparar el archivo; el mensaje se puede enseñar."""


# -------------------------------------------------------------------- pistas

def quality_class(item):
    """Calidad como la nombra YouTube: un vertical de 1080x1920 es 1080, no 1920."""
    match = re.search(r"(\d{3,4})p", str(item.get("format_note") or ""))
    if match and int(match.group(1)) in CLASSES:
        return int(match.group(1))
    width, height = item.get("width") or 0, item.get("height") or 0
    if not height:
        return 0
    longest, shortest = max(width, height), min(width or height, height)
    reference = max(shortest, longest * 9 / 16)
    return min(CLASSES, key=lambda value: abs(value - reference))


def _is_direct(item):
    return (
        str(item.get("url") or "").startswith("https://")
        and item.get("protocol") == "https"
        and not item.get("has_drm")
        # «AI-upscaled»: un 720 estirado por YouTube que se anuncia como 1080
        and "upscaled" not in str(item.get("format_note") or "").lower()
        and not re.search(r"-(?:sr|drc)$", str(item.get("format_id") or ""))
    )


def _size(item):
    return int(item.get("filesize") or item.get("filesize_approx") or 0)


def _codec_rank(item, quality):
    codec = str(item.get("vcodec") or "")
    if codec.startswith("avc"):
        return 0                      # se abre en cualquier reproductor y editor
    return 1 if codec.startswith("av01") else 2


def video_tracks(info):
    """{calidad: [pistas, la mejor primero]}"""
    tracks = {}
    for item in info.get("formats") or []:
        if _is_direct(item) and item.get("vcodec") not in (None, "none") and item.get("acodec") in (None, "none"):
            quality = quality_class(item)
            if quality:
                tracks.setdefault(quality, []).append(item)
    for quality, items in tracks.items():
        items.sort(key=lambda item: (
            str(item.get("dynamic_range") or "SDR") != "SDR",
            -min(60, round(item.get("fps") or 0)),
            _codec_rank(item, quality),
            -(item.get("tbr") or 0),
        ))
    return tracks


def audio_tracks(info, for_mp3=False):
    items = [
        item for item in info.get("formats") or []
        if _is_direct(item) and item.get("vcodec") in (None, "none") and item.get("acodec") not in (None, "none")
    ]

    def order(item):
        aac = str(item.get("acodec") or "").startswith("mp4a")
        return (
            -(item.get("language_preference") or -1),
            0 if for_mp3 else not aac,        # Opus dentro de un MP4 se queda mudo en muchos programas
            -(item.get("abr") or item.get("tbr") or 0),
            not aac,
        )

    return sorted(items, key=order)


def pick_quality(available, wanted):
    """La pedida o, si el vídeo no llega, la mejor que tenga por debajo."""
    choices = sorted(available)
    if not choices:
        return None
    text = str(wanted or "").lower().strip()
    if text in {"max", "máx"}:
        return choices[-1]
    if text == "min":
        return choices[0]
    text = {"4k": "2160", "2k": "1440", "8k": "4320"}.get(text, text.rstrip("p"))
    target = int(text) if text.isdigit() else 1080
    return max((value for value in choices if value <= target), default=choices[0])


def available_qualities(info):
    """Calidades que tiene el vídeo, con lo que ocupará el archivo de cada una."""
    audio = audio_tracks(info)
    audio_bytes = _size(audio[0]) if audio else 0
    found = []
    for quality, items in sorted(video_tracks(info).items()):
        best = items[0]
        found.append({
            "value": quality,
            "width": best.get("width"), "height": best.get("height"),
            "fps": round(best.get("fps") or 0),
            "bytes": _size(best) + audio_bytes if _size(best) else 0,
        })
    return found


# ------------------------------------------------------------------ progreso

class Progress:
    """Suma lo que llevan todas las pistas y avisa unas pocas veces por segundo."""

    INTERVAL = 0.2

    def __init__(self, notify, total=0):
        self._notify = notify
        self._lock = threading.Lock()
        self._parts = {}
        self._totals = {}
        self._speeds = {}
        self._last = 0.0
        self.expected = total

    def update(self, name, done, total, speed):
        with self._lock:
            self._parts[name], self._totals[name], self._speeds[name] = done, total, speed
            now = time.monotonic()
            finished = done >= total
            if now - self._last < self.INTERVAL and not finished:
                return
            self._last = now
            if finished:
                self._speeds[name] = 0
            done_all = sum(self._parts.values())
            total_all = max(self.expected, sum(self._totals.values()))
            speed_all = sum(self._speeds.values())
        self._notify("download", done_all, total_all, speed_all)

    def reset(self, name):
        with self._lock:
            for table in (self._parts, self._totals, self._speeds):
                table.pop(name, None)

    def stage(self, name, ratio=0.0):
        self._notify(name, ratio, 1, 0)


# ------------------------------------------------------------ trozo del MP4

def _boxes(data):
    position = 0
    while position + 8 <= len(data):
        size, kind = struct.unpack_from(">I4s", data, position)
        header = 8
        if size == 1 and position + 16 <= len(data):
            size, header = struct.unpack_from(">Q", data, position + 8)[0], 16
        if size < header:
            return
        yield kind.decode("latin-1"), position, size, header
        position += size


def parse_index(data):
    """Segmentos de un MP4 fragmentado: (bytes de cabecera, [(byte, tamaño, inicio, duración)]).

    Devuelve None si el archivo no lleva índice y el número de bytes que faltan si está cortado.
    """
    head = 0
    for kind, position, size, header in _boxes(data):
        if kind == "moov":
            head = position + size
        if kind != "sidx":
            continue
        end = position + size
        if end > len(data):
            return end
        cursor = position + header
        version = data[cursor]
        _, timescale = struct.unpack_from(">II", data, cursor + 4)
        cursor += 12
        layout = ">QQ" if version else ">II"
        first_time, first_offset = struct.unpack_from(layout, data, cursor)
        cursor += struct.calcsize(layout) + 2
        count, = struct.unpack_from(">H", data, cursor)
        cursor += 2
        offset, moment, segments = end + first_offset, first_time, []
        for _ in range(count):
            reference, duration = struct.unpack_from(">II", data, cursor)
            cursor += 12
            length = reference & 0x7FFFFFFF
            if reference >> 31 or not timescale:
                return None
            segments.append((offset, length, moment / timescale, duration / timescale))
            offset += length
            moment += duration
        return (head or position, segments) if segments else None
    return None


def _read_range(item, start, end, context):
    request = urllib.request.Request(item["url"], headers={
        **(item.get("http_headers") or {}), "Range": f"bytes={start}-{end}", "Accept-Encoding": "identity",
    })
    with urllib.request.urlopen(request, timeout=15, context=context) as response:
        if response.status != 206:
            raise RangeDownloadError("El servidor no admite descargas por trozos.")
        return response.read(end - start + 1)


def _clip_plan(item, clip, renew):
    """(cabecera, (primer byte, último byte), segundo en el que empieza lo bajado) o None."""
    if item.get("ext") not in {"mp4", "m4a"}:
        return None
    context = ssl.create_default_context()

    def read(end):
        for _ in range(4):
            try:
                return _read_range(item, 0, end, context)
            except urllib.error.HTTPError as error:
                error.close()
                fresh = renew(item["url"]) if error.code == 403 else None
                if not fresh:
                    raise
                item["url"] = fresh
        raise RangeDownloadError("YouTube deniega el acceso.")

    data = read(INDEX_BYTES - 1)
    index = parse_index(data)
    if isinstance(index, int):
        if index > MAX_INDEX_BYTES:
            return None
        data = read(index - 1)
        index = parse_index(data)
    if not isinstance(index, tuple):
        return None
    head, segments = index
    needed = [part for part in segments if part[2] + part[3] > clip.start and part[2] < clip.end]
    if not needed:
        return None
    return data[:head], (needed[0][0], needed[-1][0] + needed[-1][1] - 1), needed[0][2]


# ------------------------------------------------------------------- ffmpeg

def _run_ffmpeg(ffmpeg, arguments, seconds, on_ratio, is_cancelled):
    command = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-nostdin",
               "-progress", "pipe:1", "-stats_period", "0.25", *arguments]
    process = subprocess.Popen(
        command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace",
        creationflags=0x08000000 if sys.platform == "win32" else 0,
    )
    problems = []
    try:
        for line in process.stdout:
            if is_cancelled():
                raise YouTubeCancelled()
            name, _, value = line.strip().partition("=")
            if name == "out_time_us" and value.lstrip("-").isdigit():
                if seconds:
                    on_ratio(max(0.0, min(1.0, int(value) / 1_000_000 / seconds)))
            elif not re.fullmatch(r"[a-z_0-9]+", name):
                problems.append(line.strip())
        process.wait(timeout=60)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        process.stdout.close()
    if is_cancelled():
        raise YouTubeCancelled()
    if process.returncode != 0:
        raise YouTubeMediaError("No se ha podido montar el archivo: " + " ".join(problems[-3:])[:300])


def _tags(info):
    title = str(info.get("title") or "")[:300]
    artist = str(info.get("channel") or info.get("uploader") or "")[:200]
    return ["-metadata", f"title={title}", "-metadata", f"artist={artist}"]


# ----------------------------------------------------------------- descarga

class YouTubeDownload:
    """Una descarga. `notify(fase, hecho, total, velocidad)` recibe el progreso."""

    def __init__(self, info, folder, name, ffmpeg, *, quality="1080", audio_only=False, clip=None,
                 connections=4, rate_limit=None, notify=None, is_cancelled=None, renew_info=None):
        self.info = info
        self.folder = folder
        self.name = name
        self.ffmpeg = ffmpeg
        self.quality = quality
        self.audio_only = audio_only
        self.duration = float(info.get("duration") or 0)
        self.clip = self._valid_clip(clip)
        self.connections = connections
        self.rate_limit = rate_limit
        self.progress = Progress(notify or (lambda *_: None))
        self.is_cancelled = is_cancelled or (lambda: False)
        self._renew_info = renew_info
        self._renew_lock = threading.Lock()

    def _address(self, item):
        """Dirección que toca usar ahora para esa pista, o None si ya no aparece."""
        for other in self.info.get("formats") or []:
            if other.get("format_id") == item.get("format_id") and _size(other) == _size(item):
                return other.get("url")
        return None

    def _renew(self, item, denied):
        """YouTube da por muertas algunas sesiones a los pocos segundos: se pide otra y se sigue."""
        with self._renew_lock:
            current = self._address(item)
            if current != denied or self._renew_info is None:
                return current if current != denied else None
            for _ in range(3):
                if self.is_cancelled():
                    raise YouTubeCancelled()
                try:
                    self.info = self._renew_info()
                    return self._address(item)
                except YouTubeCancelled:
                    raise
                except Exception as error:
                    print(f"[YouTube] No he podido renovar la sesión: {error}")
                    time.sleep(0.5)
        return None

    def _valid_clip(self, clip):
        if not clip:
            return None
        start = max(0.0, float(clip.start or 0))
        end = float(clip.end) if clip.end else self.duration
        if self.duration:
            end = min(end, self.duration)
        if end - start < 0.1 or (start <= 0.05 and self.duration and end >= self.duration - 0.05):
            return None
        return Clip(start, end)

    @property
    def seconds(self):
        return self.clip.end - self.clip.start if self.clip else self.duration

    def _check_space(self, expected):
        # Las pistas sueltas y el archivo montado conviven un momento
        free = shutil.disk_usage(self.folder).free
        if expected and free < expected * 2 + 50 * 1024 * 1024:
            raise YouTubeMediaError("No queda espacio suficiente en el disco.")

    def _fetch(self, role, candidates):
        """Baja la primera pista que YouTube entregue. Devuelve (pista, archivo, segundo inicial)."""
        problem = None
        for candidate in candidates:
            item = {**candidate, "url": self._address(candidate) or candidate["url"]}
            path = os.path.join(self.folder, f"{role}.{item.get('ext') or 'bin'}")
            options = {
                "connections": self.connections if role == "video" else min(2, self.connections),
                "chunk_size": CHUNK_BYTES,
                "on_progress": lambda done, total, speed: self.progress.update(role, done, total, speed),
                "is_cancelled": self.is_cancelled,
                "rate_limit": self.rate_limit,
                "renew": lambda denied, item=item: self._renew(item, denied),
            }
            headers = dict(item.get("http_headers") or {})
            try:
                plan = _clip_plan(item, self.clip, options["renew"]) if self.clip else None
                if plan is None:
                    download_in_ranges(item["url"], headers, path, **options)
                    return item, path, 0.0
                head, span, begins = plan
                part = path + ".trozo"
                download_in_ranges(item["url"], headers, part, span=span, **options)
                with open(path, "wb") as output, open(part, "rb") as source:
                    output.write(head)
                    shutil.copyfileobj(source, output, 1024 * 1024)
                os.remove(part)
                return item, path, begins
            except RangeDownloadCancelled as error:
                raise YouTubeCancelled() from error
            except (RangeDownloadError, OSError) as error:
                if self.is_cancelled():
                    raise YouTubeCancelled() from error
                problem = error
                self.progress.reset(role)
                print(f"[YouTube] La pista {item.get('format_id')} falla ({error}); pruebo la siguiente.")
        raise RangeDownloadError(f"YouTube no entrega ninguna pista de {role}: {problem}")

    def run(self):
        return self._run_audio() if self.audio_only else self._run_video()

    def _run_audio(self):
        candidates = audio_tracks(self.info, for_mp3=True)
        if not candidates:
            raise YouTubeMediaError("Este vídeo no tiene audio suelto.")
        self._check_space(int(self.seconds * MP3_BYTES_PER_SECOND))
        _, source, begins = self._fetch("audio", candidates)
        output = os.path.join(self.folder, f"{self.name}.mp3")
        seek = self._seek(begins)
        cover = self._cover()
        arguments = [*seek, "-i", source]
        if cover:
            arguments += ["-i", cover, "-map", "0:a:0", "-map", "1:v:0", "-c:v", "mjpeg",
                          "-vf", "crop='min(iw,ih)':'min(iw,ih)',scale=720:720",
                          "-disposition:v", "attached_pic"]
        else:
            arguments += ["-map", "0:a:0"]
        arguments += ["-c:a", "libmp3lame", "-b:a", "320k", "-id3v2_version", "3", *_tags(self.info),
                      *self._length(), output]
        self._assemble(arguments, "convert")
        for path in filter(None, (source, cover)):
            os.remove(path)
        return Result(output, "MP3")

    def _run_video(self):
        tracks = video_tracks(self.info)
        chosen = pick_quality(tracks, self.quality)
        audios = audio_tracks(self.info)
        if chosen is None:
            raise RangeDownloadError("YouTube no ofrece pistas directas de este vídeo.")
        # Si ninguna pista de esa calidad baja, se sigue con la inmediatamente inferior
        candidates = [item for quality in sorted(tracks, reverse=True) if quality <= chosen for item in tracks[quality]]
        if not self.clip:
            self.progress.expected = _size(candidates[0]) + (_size(audios[0]) if audios else 0)
            self._check_space(self.progress.expected)

        roles = [("video", candidates)] + ([("audio", audios)] if audios else [])
        # Con límite de velocidad van una detrás de otra para no pasarse
        with ThreadPoolExecutor(1 if self.rate_limit else 2, thread_name_prefix="Aurion-YouTube") as pool:
            jobs = [pool.submit(self._fetch, *role) for role in roles]
            fetched = [job.result() for job in jobs]

        item, video, video_start = fetched[0]
        arguments = [*self._seek(video_start), "-i", video]
        if audios:
            sound, audio, audio_start = fetched[1]
            arguments += [*self._seek(audio_start), "-i", audio, "-map", "0:v:0", "-map", "1:a:0"]
            opus = not str(sound.get("acodec") or "").startswith("mp4a")
        else:
            arguments += ["-map", "0:v:0"]
        reencode = self.clip and self._reencode_cost(item) <= MAX_REENCODE_PIXELS
        if reencode:
            arguments += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p"]
        else:
            arguments += ["-c:v", "copy"]
        if audios:
            arguments += ["-c:a", "aac", "-b:a", "192k"] if reencode or opus else ["-c:a", "copy"]
        output = os.path.join(self.folder, f"{self.name}.mp4")
        self._assemble(
            [*arguments, *self._length(), *_tags(self.info), "-movflags", "+faststart", output],
            "cut" if self.clip else "merge",
        )
        for _, path, _ in fetched:
            os.remove(path)
        return Result(output, f"{quality_class(item)}p")

    def _reencode_cost(self, item):
        return (item.get("width") or 0) * (item.get("height") or 0) * (item.get("fps") or 30) * self.seconds

    def _seek(self, begins):
        return ["-ss", f"{max(0.0, self.clip.start - begins):.3f}"] if self.clip else []

    def _length(self):
        return ["-t", f"{self.seconds:.3f}"] if self.clip else []

    def _assemble(self, arguments, stage):
        if not self.ffmpeg:
            raise YouTubeMediaError("Falta FFmpeg para montar el archivo.")
        self.progress.stage(stage)
        _run_ffmpeg(
            self.ffmpeg, arguments, self.seconds,
            lambda ratio: self.progress.stage(stage, ratio), self.is_cancelled,
        )

    def _cover(self):
        """Miniatura para la carátula del MP3; si no llega, se guarda sin ella."""
        path = os.path.join(self.folder, "portada.jpg")
        video_id = str(self.info.get("id") or "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
            return None
        for name in ("maxresdefault", "hqdefault"):
            try:
                url = f"https://i.ytimg.com/vi/{video_id}/{name}.jpg"
                with urllib.request.urlopen(url, timeout=6, context=ssl.create_default_context()) as response:
                    data = response.read(8 * 1024 * 1024)
                if data[:2] == b"\xff\xd8":
                    with open(path, "wb") as output:
                        output.write(data)
                    return path
            except OSError:
                continue
        return None
