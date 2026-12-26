import os
import sys
import re
import json
import math
import shutil
import socket
import threading
import time
import gc
import stat
import atexit
import ssl
import base64
import codecs
import struct
import subprocess
import tempfile
import urllib.request
from urllib.parse import urlparse
from concurrent.futures import ThreadPoolExecutor, wait
import yt_dlp
from .validation import (
    DEFAULT_LANGUAGE,
    DEFAULT_USER_AGENT,
    browser_language,
    browser_user_agent,
    is_http_url,
    is_safe_task_id,
    sanitize_path_component,
)
from .secure_storage import read_protected_file
from .paths import get_app_data_dir
from .download_profiles import (
    build_download_profile,
    effective_parallel_downloads,
    fragment_fallback_levels,
    is_retryable_segment_error,
)
from .diagnostics import record_download_event
from .stream_links import (
    BUSY,
    INCOMPLETE,
    MISSING,
    NO_SPACE,
    NOT_A_VIDEO,
    OFFLINE,
    QUOTA,
    DownloadFailure,
    failure_reason,
    find_mp4_index,
    is_decoy_video_url,
    is_mixdrop_page,
    is_jkanime_player,
    is_okru_player,
    is_player_page,
    origin_of,
    player_pages,
    read_okru_video,
    video_id_in,
)
from .mirrors import DIFFERENT, SLOW, TRY_NEXT, Trial, best_first, height_of, plan_sources, player_name
from .pace import MAX_REST, PATIENCE, REST, Pace, host_of
from .aria2_downloader import Aria2DownloadCancelled, download_with_aria2
from .range_downloader import RangeDownloadCancelled, RangeDownloadError, download_in_ranges
from .transfer_budget import SharedFragmentLimiter, install_yt_dlp_fragment_limiter
from .youtube_catalog import YouTubeCatalog, YouTubeError, friendly_error, video_id_from
from .youtube_media import Clip, YouTubeCancelled, YouTubeDownload, YouTubeMediaError


def get_binary_path(binary_name):
    """Devuelve la ruta absoluta al ejecutable en bin/ tanto en desarrollo como congelado con PyInstaller."""
    candidates = []
    if getattr(sys, 'frozen', False):
        exe_dir = os.path.dirname(sys.executable)
        meipass = getattr(sys, '_MEIPASS', exe_dir)
        candidates.extend([
            os.path.join(meipass, 'bin', f"{binary_name}.exe"),
            os.path.join(exe_dir, '_internal', 'bin', f"{binary_name}.exe"),
            os.path.join(exe_dir, 'bin', f"{binary_name}.exe"),
        ])
    else:
        base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        candidates.append(os.path.join(base_dir, 'bin', f"{binary_name}.exe"))

    for c in candidates:
        if os.path.isfile(c):
            return c

    system_path = shutil.which(binary_name)
    return system_path if system_path else None


def parse_speed_limit_bytes(speed_str):
    """Convierte cadenas como '5M', '10M', '25M' a bytes/s enteros para yt-dlp."""
    if not speed_str or str(speed_str).strip() in ["0", "", "none", "None"]:
        return None
    s = str(speed_str).strip().upper()
    m = re.match(r'^(\d+(?:\.\d+)?)\s*([KMG])?B?$', s)
    if not m:
        return None
    val = float(m.group(1))
    unit = m.group(2) or 'M'
    multipliers = {'K': 1024, 'M': 1024 * 1024, 'G': 1024 * 1024 * 1024}
    return int(val * multipliers.get(unit, 1024 * 1024))


def parse_time_to_seconds(t_str):
    """Convierte SS, MM:SS o HH:MM:SS (con fracciones opcionales) a segundos."""
    if t_str is None:
        return None

    value = str(t_str).strip()
    if not value:
        return None

    if re.fullmatch(r"\d+(?:\.\d+)?", value):
        return float(value)

    parts = value.split(":")
    if len(parts) == 2:
        minutes_text, seconds_text = parts
        if not minutes_text.isdigit() or not re.fullmatch(r"\d{1,2}(?:\.\d+)?", seconds_text):
            return None
        minutes = int(minutes_text)
        seconds = float(seconds_text)
        if seconds >= 60:
            return None
        return minutes * 60 + seconds

    if len(parts) == 3:
        hours_text, minutes_text, seconds_text = parts
        if (
            not hours_text.isdigit()
            or not minutes_text.isdigit()
            or not re.fullmatch(r"\d{1,2}(?:\.\d+)?", seconds_text)
        ):
            return None
        hours = int(hours_text)
        minutes = int(minutes_text)
        seconds = float(seconds_text)
        if minutes >= 60 or seconds >= 60:
            return None
        return hours * 3600 + minutes * 60 + seconds

    return None


def _reject_decoy(info, *, incomplete=False):
    if is_decoy_video_url(info.get("url")):
        return "El reproductor ha devuelto un vídeo de prueba en lugar del episodio."
    return None


def decode_voe_source(html):
    """Lee el stream real de una página de VOE, o '' si la página no lo lleva."""
    for packed in re.findall(
        r'<script[^>]*type=["\']application/json["\'][^>]*>(.*?)</script>', html, re.DOTALL
    ):
        try:
            text = json.loads(packed)
            if not isinstance(text, list) or not text or not isinstance(text[0], str):
                continue
            text = codecs.decode(text[0], "rot13")
            for filler in ("@$", "^^", "~@", "%?", "*~", "!!", "#&"):
                text = text.replace(filler, "")
            text = base64.b64decode(text + "=" * (-len(text) % 4)).decode("latin-1")
            text = "".join(chr(ord(char) - 3) for char in text)[::-1]
            data = json.loads(base64.b64decode(text + "=" * (-len(text) % 4)))
            source = data.get("source") if isinstance(data, dict) else None
            if is_http_url(source) and not is_decoy_video_url(source):
                return source
        except (ValueError, TypeError):
            continue
    return ""


MIN_VIDEO_BYTES = 1024 * 1024


def retry_pause(n):
    """Segundos antes del siguiente intento: 0,2, 0,4, 0,8... hasta 5."""
    return min(0.2 * 2 ** n, 5)


def is_finished_file(name):
    return not name.startswith(".") and not name.endswith((".part", ".ytdl", ".aria2")) and ".part-Frag" not in name


PROGRESS_SECONDS = 0.25     # cada cuánto se cuenta a la ventana cómo va un episodio
LAST_CHANCE_REST = 20       # segundos antes de volver a probar el último reproductor, cuando han fallado todos
SHARED_FRAGMENTS = 96       # trozos a la vez entre todas las descargas


class SkippedFragments:
    """Cuenta los trozos que yt-dlp se salta: unos segundos se perdonan, medio episodio no."""
    LIMIT = 3

    def __init__(self):
        self.count = 0

    def debug(self, message):
        if "skipping fragment" in str(message).lower():
            self.count += 1
            if self.count > self.LIMIT:
                raise DownloadFailure(INCOMPLETE, "Faltan demasiados trozos del vídeo.")

    def warning(self, message):
        self.debug(message)

    error = info = warning


class AurionDownloader:
    _final_name_lock = threading.Lock()

    COMPARE_SECONDS = 25                        # lo que se espera a que contesten los reproductores
    OWN_LINK_SECONDS = 3600     # los enlaces de JKAnime valen tres horas
    PACED_TRIES = 4         # veces que se espera a un servidor que pide calma antes de darlo por perdido
    _pace = Pace()          # los turnos valen para todas las descargas
    _comparing = threading.BoundedSemaphore(12)  # cuántos se miran a la vez entre todos los episodios
    _mega_rest_until = 0    # hasta cuándo Mega no deja bajar más gratis
    _slow_line_until = 0    # hasta cuándo la conexión va lenta y no compensa cambiar de reproductor

    def __init__(self, bridge):
        self.bridge = bridge
        self.queue = []
        self.is_downloading = False
        self.cancelled_tasks = set()
        self.active_task_ids = set()
        self.active_temp_dirs = set()
        self.lock = threading.Lock()
        self.youtube = YouTubeCatalog()
        self._ensure_fragment_limiter()

        atexit.register(self._cleanup_on_exit)

        self.aria2_path = get_binary_path("aria2c")
        self.ffmpeg_path = get_binary_path("ffmpeg")

        self.has_aria2 = self.aria2_path is not None
        self.has_ffmpeg = self.ffmpeg_path is not None

        status_aria = f"DISPONIBLE ({self.aria2_path})" if self.has_aria2 else "NO DETECTADO"
        status_ffmpeg = f"DISPONIBLE ({self.ffmpeg_path})" if self.has_ffmpeg else "NO DETECTADO"
        print(f"[Core] Estado del sistema -> aria2c: {status_aria} | FFmpeg: {status_ffmpeg}")
        self._cleanup_orphaned_temp_dirs()

    def _ensure_fragment_limiter(self):
        """Create the shared coordinator lazily for normal and test-created instances."""
        limiter = getattr(self, "fragment_limiter", None)
        if limiter is None:
            limiter = SharedFragmentLimiter(total_slots=SHARED_FRAGMENTS)
            self.fragment_limiter = limiter
            install_yt_dlp_fragment_limiter()
        return limiter

    def _get_fallback_default_dir(self):
        return os.path.join(os.path.expanduser("~"), "Videos", "Aurion")

    def _cleanup_on_exit(self):
        self.cleanup_all_temp()

    def cleanup_all_temp(self):
        """Cancela el lote activo y evita borrar temporales que aún estén en uso."""
        with self.lock:
            if self.is_downloading:
                self.cancelled_tasks.update(getattr(self, "active_task_ids", set()))
                return False
            dirs = list(self.active_temp_dirs)
            self.active_temp_dirs.clear()

        for directory in dirs:
            self._force_remove_temp_dir(directory)
        return True

    def _force_remove_temp_dir(self, target_path):
        if not target_path or not os.path.exists(target_path):
            return

        with self.lock:
            self.active_temp_dirs.discard(os.path.abspath(target_path))

        gc.collect()

        def _on_rm_error(func, path, exc_info):
            try:
                os.chmod(path, stat.S_IWRITE)
                func(path)
            except Exception:
                pass

        for _ in range(3):
            try:
                shutil.rmtree(target_path, onerror=_on_rm_error)
                if not os.path.exists(target_path):
                    return
            except Exception:
                time.sleep(0.12)

        # No recurrir a shell=True: el borrado recursivo con un comando construido
        # a partir de una ruta no aporta nada que shutil.rmtree no cubra.
        print(f"[Core] No se pudo eliminar la carpeta temporal tras varios intentos: {target_path}")

    def _cleanup_orphaned_temp_dirs(self):
        """Elimina temporales huérfanos de más de 24 h, nunca temporales activos."""
        def run_cleanup():
            check_dirs = set()
            try:
                cfg = getattr(self.bridge, "config", {}) or {}
                for mode in ("anime", "youtube"):
                    mode_cfg = cfg.get(mode, {})
                    directory = mode_cfg.get("dir") if isinstance(mode_cfg, dict) else None
                    if directory and os.path.isdir(directory):
                        check_dirs.add(os.path.abspath(directory))
            except Exception as exc:
                print(f"[Core] No se pudieron leer rutas para limpiar temporales: {exc}")

            fallback_dir = self._get_fallback_default_dir()
            if os.path.isdir(fallback_dir):
                check_dirs.add(os.path.abspath(fallback_dir))

            older_than = time.time() - (24 * 60 * 60)
            with self.lock:
                active_dirs = set(self.active_temp_dirs)

            for base in check_dirs:
                if not os.path.isdir(base):
                    continue
                try:
                    for root, dirs, _ in os.walk(base, topdown=False):
                        for directory in dirs:
                            if not directory.startswith(".tmp_"):
                                continue
                            target_path = os.path.abspath(os.path.join(root, directory))
                            if target_path in active_dirs:
                                continue
                            try:
                                if os.path.getmtime(target_path) < older_than:
                                    self._force_remove_temp_dir(target_path)
                            except OSError:
                                continue
                except OSError as exc:
                    print(f"[Core] Error recorriendo temporales en {base}: {exc}")

        threading.Thread(target=run_cleanup, name="Aurion-Temp-Cleanup", daemon=True).start()

    def cancel_task(self, task_id):
        with self.lock:
            self.cancelled_tasks.add(task_id)
        if hasattr(self, "fragment_limiter"):
            self.fragment_limiter.cancel_task(task_id)
        print(f"[Core] Cancelando tarea: {task_id}")

    def _youtube_cookie_file(self, task_temp_dir):
        """Copia temporal de la sesión guardada de YouTube, o None si no hay."""
        saved = os.path.join(get_app_data_dir(), '.yt_session.dpapi')
        # El archivo de sesión se mantiene cifrado en AppData. Solo se descifra
        # a una copia temporal de esta tarea para que yt-dlp pueda leerlo.
        if os.path.isfile(saved) and os.path.getsize(saved) > 100:
            try:
                cookie_bytes = read_protected_file(saved)
                if (
                    len(cookie_bytes) <= 512 * 1024
                    and cookie_bytes.startswith(b"# Netscape HTTP Cookie File")
                ):
                    path = os.path.join(task_temp_dir, 'yt_cookies.txt')
                    with open(path, 'wb') as cookie_output:
                        cookie_output.write(cookie_bytes)
                    return path
            except Exception as cookie_error:
                print(f"[Core] No se pudo descifrar la sesión local de YouTube: {cookie_error}")
            return None
        local = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'cookies.txt')
        return local if os.path.isfile(local) and os.path.getsize(local) > 100 else None

    def _is_cancelled(self, task_id, is_youtube=False):
        with self.lock:
            return task_id in self.cancelled_tasks or (is_youtube and "youtube_active" in self.cancelled_tasks)

    def _youtube_event(self, name, data):
        """Avisa a la sección de YouTube; `data` viaja siempre como JSON."""
        window = getattr(self.bridge, "_window", None)
        if window:
            try:
                window.evaluate_js(f"window.{name} && window.{name}({json.dumps(data, ensure_ascii=True)});")
            except Exception:
                pass

    def _youtube_progress(self, task_id, has_clip, is_audio):
        """Traduce las fases del motor a un porcentaje que solo sube."""
        # Donde montar el archivo cuesta más que bajarlo, la descarga ocupa menos barra
        share = 45 if has_clip or is_audio else 96
        state = {"percent": 0.0, "time": 0.0, "stage": ""}

        def notify(stage, done, total, speed):
            ratio = min(1.0, done / total) if total else 0.0
            percent = ratio * share if stage == "download" else share + ratio * (99 - share)
            now = time.monotonic()
            if stage == state["stage"] and stage != "download" and now - state["time"] < 0.2:
                return
            state.update(percent=max(state["percent"], round(percent, 1)), time=now, stage=stage)
            event = {"id": task_id, "state": stage, "percent": state["percent"]}
            if stage == "download":
                event.update(done=int(done), total=int(total), speed=int(speed))
            self._youtube_event("onYouTubeProgress", event)

        return notify

    def _download_youtube(self, url, config, task_id, folder, name, rate_limit):
        """Baja un vídeo con el motor propio. Devuelve su calidad, o None si hay que usar yt-dlp."""
        video_id = video_id_from(url)
        if not video_id or not self.has_ffmpeg:
            return None

        def cancelled():
            return self._is_cancelled(task_id, True)

        options = {}
        try:
            info = self.youtube.info(video_id)
        except YouTubeError:
            cookie_file = self._youtube_cookie_file(folder)
            if not cookie_file or cancelled():
                raise
            options = {"cookiefile": cookie_file}
            info = self.youtube.info(video_id, options=options)
        if info.get("live_status") in {"is_live", "is_upcoming"}:
            raise YouTubeMediaError("Es un directo: se podrá descargar cuando termine.")

        start = parse_time_to_seconds(config.get("clip_start"))
        end = parse_time_to_seconds(config.get("clip_end"))
        clip = Clip(start or 0, end) if start or end else None
        is_audio = bool(config.get("is_audio_only"))
        others = self.fragment_limiter.snapshot()["active_tasks"]
        job = YouTubeDownload(
            info, folder, name, self.ffmpeg_path,
            quality=config.get("quality", "1080"), audio_only=is_audio, clip=clip,
            connections=4 if others <= 1 else 3, rate_limit=rate_limit,
            notify=self._youtube_progress(task_id, clip is not None, is_audio), is_cancelled=cancelled,
            renew_info=lambda: self.youtube.info(video_id, fresh=True, options=options or None),
        )
        try:
            return job.run().label
        except YouTubeCancelled:
            raise Exception("TASK_CANCELLED_BY_USER") from None
        except (RangeDownloadError, OSError) as error:
            if cancelled():
                raise Exception("TASK_CANCELLED_BY_USER") from None
            print(f"[Core] El motor de YouTube no ha podido ({error}); sigo con yt-dlp.")
            for leftover in os.listdir(folder):
                if leftover != "yt_cookies.txt":
                    try:
                        os.remove(os.path.join(folder, leftover))
                    except OSError:
                        pass
            return None

    def _extract_with_yt_dlp(self, options, url, task_id, use_fragment_limiter=False):
        """Ejecuta yt-dlp y conecta el coordinador a sus descargas fragmentadas."""
        def run():
            with yt_dlp.YoutubeDL(options) as downloader:
                if use_fragment_limiter:
                    downloader._aurion_fragment_limiter = self.fragment_limiter
                    downloader._aurion_task_id = str(task_id)
                return downloader.extract_info(url, download=True)

        # La lista se pide al abrirla y otra vez al bajarla
        return self._with_calm(url, run, 2, lambda _left: self._stop_if_cancelled(task_id)) if host_of(url) else run()

    def _with_calm(self, url, ask, requests=1, stop=None, patience=PATIENCE):
        """Espera turno y pregunta. Si el servidor dice que son demasiadas peticiones, descansa y repite."""
        for left in reversed(range(self.PACED_TRIES)):
            self._pace.wait(url, requests, stop, patience)
            try:
                return ask()
            except Exception as error:
                if not left or not host_of(url) or not re.search(r"\b429\b", str(error)):
                    raise
                asked = str(getattr(error, "headers", None) and error.headers.get("Retry-After") or "")
                seconds = int(asked) if asked.isdigit() else REST
                print(f"[Core] {host_of(url)} pide calma: {seconds} segundos.")
                self._pace.rest(url, seconds)

    def _show_rest(self, task_id):
        """Para esperar a una web que ha pedido descanso: lo cuenta en la cola y atiende a la cancelación."""
        said = []

        def stop(left):
            self._stop_if_cancelled(task_id)
            minutes = math.ceil(left / 60)
            if left > 5 and said != [minutes]:
                said[:] = [minutes]
                self._show_task_state(task_id, 0, "", f"JKAnime descansa: {minutes} min")
        return stop

    @staticmethod
    def _show_real_file_info(window, task_id, size_bytes, resolution):
        """Sustituye en la cola lo anunciado por lo que tiene de verdad el archivo."""
        window.evaluate_js(
            "window.updateTaskMetadata && window.updateTaskMetadata("
            f"{json.dumps(task_id)}, {int(size_bytes)}, {json.dumps(resolution or 'N/D')}, true);"
        )

    def _skip_existing_output(self, task_id, file_path, conflict_policy, is_youtube=False):
        """Preserva cualquier archivo existente cuando la política es omitir."""
        if conflict_policy != "skip" or not os.path.isfile(file_path):
            return False

        try:
            existing_size = os.path.getsize(file_path)
        except OSError:
            return False

        if is_youtube:
            self._youtube_event("onYouTubeProgress", {
                "id": task_id, "state": "done", "percent": 100, "bytes": existing_size,
                "label": "", "path": os.path.abspath(file_path), "skipped": True,
            })
            return True

        bridge = getattr(self, "bridge", None)
        window = getattr(bridge, "_window", None)
        if window:
            task_literal = json.dumps(task_id)
            try:
                self._show_real_file_info(
                    window, task_id, existing_size, self._read_file_resolution(file_path)
                )
                window.evaluate_js(
                    "window.updateDownloadProgress && window.updateDownloadProgress("
                    f"{task_literal}, 100, 'Omitido', 'Completado');"
                )
            except Exception as exc:
                print(f"[Core] No se pudo actualizar la interfaz para la tarea omitida: {exc}")

        return True

    # =========================================================================
    # MOTOR NATIVO DE DESENCRIPTACIÓN Y DESCARGA PARA MEGA.NZ (AES-128-CTR)
    # =========================================================================
    def _mega_without_quota(self, seconds_left=None):
        """Mega ha agotado lo gratis: los siguientes episodios empiezan por otro reproductor."""
        try:
            wait = min(max(int(seconds_left), 600), 6 * 3600)
        except (TypeError, ValueError):
            wait = 3600
        self._mega_rest_until = time.monotonic() + wait
        return DownloadFailure(QUOTA, "Mega no deja bajar más gratis por ahora.")

    def _open_mega(self, mega_url):
        """(dirección temporal, bytes, clave AES, principio del contador) de un enlace de Mega, o None si no vale."""
        m = re.search(r'mega\.nz/(?:embed/|file/)?#?!?([a-zA-Z0-9_-]+)[#!]([a-zA-Z0-9_-]+)', mega_url)
        if not m:
            return None

        file_id, file_key_b64 = m.group(1), m.group(2)
        padding = '=' * ((4 - len(file_key_b64) % 4) % 4)
        raw_key = base64.urlsafe_b64decode(file_key_b64 + padding)
        if len(raw_key) < 32:
            return None

        k = struct.unpack('>8I', raw_key[:32])
        aes_key = struct.pack('>4I', k[0] ^ k[4], k[1] ^ k[5], k[2] ^ k[6], k[3] ^ k[7])
        iv_prefix = struct.pack('>2I', k[4], k[5])

        ctx = ssl.create_default_context()

        api_url = f"https://g.api.mega.co.nz/cs?id={int(time.time() * 1000)}"
        payload = json.dumps([{"a": "g", "g": 1, "p": file_id}]).encode('utf-8')
        req = urllib.request.Request(api_url, data=payload, headers={'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0'})

        with urllib.request.urlopen(req, context=ctx, timeout=10) as resp:
            api_response_url = urlparse(resp.geturl())
            if (
                api_response_url.scheme.lower() != "https"
                or api_response_url.hostname != "g.api.mega.co.nz"
                or api_response_url.port not in (None, 443)
            ):
                raise ValueError("La API de MEGA redirigió a un host inesperado.")
            api_response = self._read_limited_response(resp, max_bytes=4 * 1024 * 1024)
            res_data = json.loads(api_response.decode("utf-8"))

        if not isinstance(res_data, list) or not res_data or isinstance(res_data[0], int):
            if isinstance(res_data, list) and res_data and res_data[0] == -17 or res_data == -17:
                raise self._mega_without_quota()
            raise DownloadFailure(MISSING, "Mega ya no tiene este vídeo.")
        if res_data[0].get('e') == -17:
            raise self._mega_without_quota()

        dl_url = res_data[0].get('g')
        total_bytes = int(res_data[0].get('s', 0))
        if not is_http_url(dl_url) or total_bytes <= 0:
            return None
        return dl_url, total_bytes, aes_key, iv_prefix

    def _read_mega(self, mega_url):
        """Altura y segundos de un vídeo de Mega bajando solo su índice, o None si no se puede."""
        from Cryptodome.Cipher import AES
        from Cryptodome.Util import Counter
        opened = self._open_mega(mega_url)
        if not opened:
            return None
        dl_url, total_bytes, aes_key, iv_prefix = opened

        def read(start, size):
            start -= start % 16     # el cifrado va en bloques de 16
            end = min(start + size, total_bytes) - 1
            request = urllib.request.Request(f"{dl_url}/{start}-{end}", headers={"User-Agent": "Mozilla/5.0"})
            try:
                with urllib.request.urlopen(request, context=ssl.create_default_context(), timeout=12) as answer:
                    data = answer.read(size + 16)
            except urllib.error.HTTPError as error:
                if error.code == 509:
                    raise self._mega_without_quota(error.headers.get("X-MEGA-Time-Left")) from None
                raise
            counter = Counter.new(128, initial_value=int.from_bytes(iv_prefix + bytes(8), "big") + start // 16)
            return start, AES.new(aes_key, AES.MODE_CTR, counter=counter).decrypt(data)

        _start, head = read(0, 1024 * 1024)
        index = find_mp4_index(head, total_bytes)
        if index and index[0] + index[1] > len(head):
            # El índice va al final: se junta con la cabecera, que es lo que ffmpeg necesita
            start, tail = read(index[0], index[1] + 16)
            head = head[:index[2]] + tail[index[0] - start:][:index[1]]
        folder = tempfile.mkdtemp(prefix="aurion-mega-")
        try:
            sample = os.path.join(folder, "muestra")
            with open(sample, "wb") as file:
                file.write(head)
            return self._read_media(sample)
        finally:
            shutil.rmtree(folder, ignore_errors=True)

    def _download_mega_native(self, mega_url, output_file, task_id, trial=None):
        """Descarga y desencripta al vuelo enlaces de mega.nz/embed o mega.nz/file a máxima velocidad."""
        opened = self._open_mega(mega_url)
        if not opened:
            return False
        dl_url, total_bytes, aes_key, iv_prefix = opened
        ctx = ssl.create_default_context()
        if total_bytes > 100 * 1024 * 1024 * 1024:
            raise ValueError("El archivo de MEGA supera el límite de 100 GB.")

        if self.bridge and self.bridge._window:
            self.bridge._window.evaluate_js(f"window.updateRealSizeOnly && window.updateRealSizeOnly('{task_id}', {total_bytes});")

        # Inicializar motor AES-CTR (compatible con PyCryptodome incluido con yt-dlp o cryptography)
        decrypt_fn = None
        try:
            from Cryptodome.Cipher import AES
            from Cryptodome.Util import Counter
            ctr = Counter.new(128, initial_value=int.from_bytes(iv_prefix + b'\x00' * 8, 'big'))
            cipher = AES.new(aes_key, AES.MODE_CTR, counter=ctr)
            decrypt_fn = cipher.decrypt
        except Exception:
            try:
                from Crypto.Cipher import AES
                from Crypto.Util import Counter
                ctr = Counter.new(128, initial_value=int.from_bytes(iv_prefix + b'\x00' * 8, 'big'))
                cipher = AES.new(aes_key, AES.MODE_CTR, counter=ctr)
                decrypt_fn = cipher.decrypt
            except Exception:
                from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
                cipher = Cipher(algorithms.AES(aes_key), modes.CTR(iv_prefix + b'\x00' * 8))
                decryptor = cipher.decryptor()
                decrypt_fn = decryptor.update

        dl_req = urllib.request.Request(dl_url, headers={'User-Agent': 'Mozilla/5.0'})
        downloaded = 0
        start_t = time.time()
        chunk_size = 1024 * 1024 * 2  # Bloques de 2 MB para máxima velocidad

        try:
            response = urllib.request.urlopen(dl_req, context=ctx, timeout=20)
        except urllib.error.HTTPError as error:
            if error.code == 509:
                raise self._mega_without_quota(error.headers.get("X-MEGA-Time-Left")) from None
            raise
        with response as stream, open(output_file, 'wb') as out_f:
            while True:
                with self.lock:
                    if task_id in self.cancelled_tasks:
                        raise Exception("TASK_CANCELLED_BY_USER")
                chunk = stream.read(chunk_size)
                if not chunk:
                    break
                out_f.write(decrypt_fn(chunk))
                downloaded += len(chunk)
                if trial:
                    trial.watch(downloaded, total_bytes)
                elapsed = max(0.05, time.time() - start_t)
                speed_mb = round((downloaded / (1024 * 1024)) / elapsed, 2)
                pct = round(min(98.0, (downloaded / total_bytes) * 98), 1)
                if self.bridge and self.bridge._window:
                    self.bridge._window.evaluate_js(
                        f"window.updateDownloadProgress && window.updateDownloadProgress('{task_id}', {pct}, '{speed_mb} MB/s', 'Descargando MEGA ({pct}%)');"
                    )

        if downloaded != total_bytes:
            raise DownloadFailure(INCOMPLETE, f"MEGA ha cortado en {downloaded} de {total_bytes} bytes.")
        return os.path.getsize(output_file) > 1024 * 1024

    def _download_short_ranges(
        self, url, headers, output_file, task_id, connections, progress_hook, rate_limit=None,
        piece_seconds=None, renew=None,
    ):
        """Baja un archivo directo por trozos cortos. Devuelve False si conviene usar aria2."""
        partial_file = output_file + ".part"

        def is_cancelled():
            with self.lock:
                return task_id in self.cancelled_tasks

        def on_progress(done, total, speed):
            progress_hook({
                "status": "downloading", "downloaded_bytes": done, "total_bytes": total, "speed": speed,
            })

        try:
            download_in_ranges(
                url, headers, partial_file, connections=connections,
                chunk_size=4 * 1024 * 1024, on_progress=on_progress, is_cancelled=is_cancelled,
                rate_limit=rate_limit, piece_seconds=piece_seconds, renew=renew,
            )
            os.replace(partial_file, output_file)
        except RangeDownloadCancelled:
            raise Exception("TASK_CANCELLED_BY_USER")
        except Exception as error:
            if "TASK_CANCELLED_BY_USER" in str(error) or isinstance(error, DownloadFailure):
                raise
            print(f"[Core] Descarga por trozos no disponible ({error}); se usa el método habitual.")
            try:
                os.remove(partial_file)
            except OSError:
                pass
            return False
        progress_hook({"status": "finished"})
        return True

    def _download_ranges_or_refresh(self, url, page_ref, player_ref, headers, *args, piece_seconds=None):
        """Por trozos cortos; si el servidor rechaza el enlace, una vez más con uno nuevo."""
        if piece_seconds:
            # El enlace se renueva sobre la marcha: si caduca a mitad, se conserva lo bajado
            return self._download_short_ranges(
                url, headers, *args, piece_seconds=piece_seconds,
                renew=lambda denied: self._refresh_direct_link(
                    denied, page_ref, headers["User-Agent"], player_ref, headers.get("Accept-Language", DEFAULT_LANGUAGE)
                ),
            )
        if self._download_short_ranges(url, headers, *args):
            return True
        fresh = self._refresh_direct_link(
            url, page_ref, headers["User-Agent"], player_ref, headers.get("Accept-Language", DEFAULT_LANGUAGE)
        )
        return bool(fresh) and self._download_short_ranges(fresh, headers, *args)

    def _download_live_aria2(self, url, headers, output_file, task_id, aria_args, progress_hook):
        """Baja un archivo directo con aria2 mostrando el avance y atendiendo a la cancelación."""
        partial_file = output_file + ".part"

        def is_cancelled():
            with self.lock:
                return task_id in self.cancelled_tasks

        def on_progress(done, total, speed):
            progress_hook({
                "status": "downloading", "downloaded_bytes": done, "total_bytes": total, "speed": speed,
            })

        try:
            download_with_aria2(
                self.aria2_path, url, headers, partial_file, aria_args, on_progress, is_cancelled
            )
            os.replace(partial_file, output_file)
        except BaseException as error:
            # yt-dlp daría por bueno un archivo a medias: el rescate debe empezar de cero.
            for leftover in (partial_file, partial_file + ".aria2"):
                try:
                    os.remove(leftover)
                except OSError:
                    pass
            if isinstance(error, Aria2DownloadCancelled):
                raise Exception("TASK_CANCELLED_BY_USER") from None
            raise
        progress_hook({"status": "finished"})

    def _read_limited_response(self, response, max_bytes=5 * 1024 * 1024):
        """Read a bounded HTTP response and reject redirects to non-public URL schemes/hosts."""
        final_url = response.geturl() if hasattr(response, "geturl") else ""
        if final_url and not is_http_url(final_url):
            raise ValueError("El servidor redirigió a una URL no permitida.")
        data = response.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise ValueError("La respuesta del servidor supera el tamaño máximo permitido.")
        return data

    # =========================================================================
    # DESEMPAQUETADOR RÁPIDO PARA EMBEDS DE STREAMTAPE, MIXDROP, VOE Y WISH
    # =========================================================================
    def _stop_if_cancelled(self, task_id):
        with self.lock:
            if task_id in self.cancelled_tasks:
                raise Exception("TASK_CANCELLED_BY_USER")

    def _show_task_state(self, task_id, percent, speed, status, reason=""):
        window = getattr(self.bridge, "_window", None)
        if window:
            values = ", ".join(json.dumps(value) for value in (task_id, percent, speed, status, reason))
            window.evaluate_js(f"window.updateDownloadProgress && window.updateDownloadProgress({values});")

    def _wait_for_server(self, url, task_id, limit=90):
        """Si se ha ido la conexión, espera a que vuelva en lugar de gastar los intentos."""
        parsed = urlparse(url)
        deadline = time.monotonic() + limit
        while True:
            self._stop_if_cancelled(task_id)
            try:
                socket.create_connection((parsed.hostname, parsed.port or (80 if parsed.scheme == "http" else 443)), 5).close()
                return
            except OSError:
                if time.monotonic() >= deadline:
                    return
            self._show_task_state(task_id, 0, "", "Esperando la conexión")
            time.sleep(2)

    def _check_video(self, folder, info=None, trial=None):
        """Comprueba que lo descargado es un vídeo entero y el que se pidió. Si no, DownloadFailure con el motivo."""
        files = [entry for entry in os.scandir(folder) if entry.is_file() and is_finished_file(entry.name)]
        if not files:
            raise DownloadFailure(NOT_A_VIDEO, "El servidor no ha entregado ningún vídeo.")
        largest = max(files, key=lambda entry: entry.stat().st_size)
        if largest.stat().st_size < MIN_VIDEO_BYTES:
            raise DownloadFailure(NOT_A_VIDEO, f"Solo han llegado {largest.stat().st_size} bytes.")
        media = self._read_media(largest.path)
        if media is None:
            return
        if not media["height"]:
            raise DownloadFailure(NOT_A_VIDEO, "Lo que ha llegado no es un vídeo.")
        expected = (info or {}).get("duration") or 0
        if media["seconds"] and media["seconds"] < expected * 0.97 - 2:
            raise DownloadFailure(
                INCOMPLETE, f"Han llegado {media['seconds']:.0f} de {expected:.0f} segundos."
            )
        if trial:
            trial.check(media)

    def _rescue_transfer(self, error, options, links, task_id, folder, is_segmented, renew):
        """
        Segunda oportunidad de una descarga: con más calma, con un enlace nuevo, con el original
        y, si solo faltan unos trozos que el servidor ya no tiene, sin ellos.
        """
        url, original = links
        text = str(error)
        if any(mark in text for mark in ("Conversion failed", "Postprocessing", "FFmpegPostProcessorError")):
            if any(
                is_finished_file(entry.name) and entry.stat().st_size > 2 * 1024 * 1024
                for entry in os.scandir(folder)
            ):
                return None

        options = dict(options)
        options.pop("external_downloader", None)
        options.pop("external_downloader_args", None)
        workers = options.get("concurrent_fragment_downloads") or 8
        calm = fragment_fallback_levels(workers) if is_segmented else ()
        last = {"error": error, "path": urlparse(url).path, "waits": 0}

        def attempt(link, **changes):
            self._stop_if_cancelled(task_id)
            reason = failure_reason(last["error"])
            if reason == NO_SPACE:
                raise last["error"]
            if reason == OFFLINE:
                self._wait_for_server(link, task_id)
                # Responde pero está saturado: cada vez se le deja respirar un poco más
                last["waits"] += 1
                for _ in range(min(3 * last["waits"], 10)):
                    self._stop_if_cancelled(task_id)
                    time.sleep(1)
            path = urlparse(link).path
            # Solo se aprovecha lo ya bajado si es la misma lista: mezclar dos calidades estropea el vídeo
            if path != last["path"] or isinstance(last["error"], DownloadFailure):
                self._empty_folder(folder)
                last["path"] = path
            setattr(self, f"_p_{task_id}", 0)
            self._show_task_state(task_id, 0, "", "Reintentando")
            print(f"[Core Rescate] {reason}: nuevo intento {changes or ''}")
            try:
                info = self._extract_with_yt_dlp(
                    {**options, **changes}, link, task_id, use_fragment_limiter=is_segmented
                )
                self._check_video(folder, info)
                return True, info
            except Exception as failed:
                if "TASK_CANCELLED_BY_USER" in str(failed):
                    raise
                last["error"] = failed
                return False, None

        if is_segmented:
            again = [{"concurrent_fragment_downloads": level} for level in calm] if is_retryable_segment_error(text) else []
        else:
            again = [{}]
        for changes in again:
            done, info = attempt(url, **changes)
            if done:
                return info

        slower = {"concurrent_fragment_downloads": calm[-1]} if calm else {}
        fresh = renew()
        for link in dict.fromkeys(filter(None, (fresh, original if original != url else None))):
            done, info = attempt(link, **slower)
            if done:
                return info

        if is_segmented and re.search(r"giving up after|fragment", str(last["error"]).lower()):
            skipped = SkippedFragments()
            done, info = attempt(fresh or url, **slower, skip_unavailable_fragments=True, logger=skipped)
            if done:
                return info
        raise last["error"]

    def _empty_folder(self, folder):
        for entry in os.scandir(folder):
            try:
                if entry.is_file():
                    os.remove(entry.path)
            except OSError:
                pass

    def _refresh_direct_link(self, url, page_ref, user_agent, player_ref="", language=DEFAULT_LANGUAGE):
        """Pide un enlace nuevo cuando el servidor rechaza el que trajo el navegador. None si no se puede."""
        video = video_id_in(url)
        for page in player_pages(url, page_ref, player_ref):
            self.__dict__.setdefault("_own_links", {}).pop(page, None)
            fresh = self._resolve_embed_to_direct_stream(page, page, user_agent, language)
            if fresh in {page, url} or not is_http_url(fresh) or is_decoy_video_url(fresh):
                continue
            # Nunca otro vídeo en lugar del que se pidió
            if video and video_id_in(fresh) not in {video, None}:
                continue
            return fresh
        return None

    def _resolve_embed_to_direct_stream(self, url, referer="", user_agent=DEFAULT_USER_AGENT, language=DEFAULT_LANGUAGE, stop=None, patience=PATIENCE):
        """Si la URL es un embed (/e/ o /v/) o un token caducado de Streamtape/MixDrop, extrae el enlace fresco."""
        # Al comparar calidades ya se pidió: a JKAnime no se le pregunta dos veces lo mismo
        own_links = self.__dict__.setdefault("_own_links", {})
        known, until = own_links.get(url, ("", 0))
        if time.monotonic() < until:
            return known
        u_low = url.lower()
        ctx = ssl.create_default_context()
        headers = {
            'User-Agent': user_agent,
            # El enlace que reparte la página puede valer solo para quien declare estos mismos idiomas
            'Accept-Language': language,
            'Referer': referer or url
        }

        try:
            # 1. Resolver Streamtape (streamtape.com/e/... o /v/...)
            if "streamtape" in u_low and ("/e/" in u_low or "/v/" in u_low):
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, context=ctx, timeout=6) as resp:
                    html = self._read_limited_response(resp).decode("utf-8", errors="ignore")
                # Buscar construcción de robotlink en JS de Streamtape
                m_bot = re.search(r"document\.getElementById\(['\"]robotlink['\"]\)\.innerHTML\s*=\s*['\"]([^'\"]+)['\"]\s*\+\s*\(['\"]([^'\"]+)['\"]\)((?:\.substring\(\d+\))+)", html)
                if m_bot:
                    p1, p2 = m_bot.group(1), m_bot.group(2)
                    # La página puede encadenar varios recortes: hay que aplicarlos todos.
                    sub_idx = sum(int(cut) for cut in re.findall(r"\d+", m_bot.group(3)))
                    direct_st = "https:" + p1 + p2[sub_idx:]
                    if "stream=" not in direct_st:
                        direct_st += "&stream=1"
                    return direct_st

            # 2. Resolver MixDrop / Voe / Filelions / Streamwish / Uqload desde HTML o JS empaquetado
            if is_jkanime_player(url) or is_okru_player(url) or any(x in u_low for x in ["/e/", "/embed", "mixdrop", "mixdrp", "voe.sx", "uqload", "yourupload"]):
                if not any(u_low.split('?')[0].endswith(ext) for ext in ['.mp4', '.m3u8', '.mkv']):
                    def read_player():
                        req = urllib.request.Request(url, headers=headers)
                        with urllib.request.urlopen(req, context=ctx, timeout=6) as resp:
                            return self._read_limited_response(resp).decode("utf-8", errors="ignore")
                    html = self._with_calm(url, read_player, stop=stop, patience=patience)

                    if is_okru_player(url):
                        return read_okru_video(html) or url

                    # Seguir redirección JS típica de VOE (window.location.href = 'https://...')
                    js_redir = re.search(r"window\.location\.href\s*=\s*['\"](https?://[^'\"]+)['\"]", html)
                    if js_redir and is_http_url(js_redir.group(1)):
                        redir_req = urllib.request.Request(js_redir.group(1), headers=headers)
                        with urllib.request.urlopen(redir_req, context=ctx, timeout=6) as resp2:
                            html = self._read_limited_response(resp2).decode("utf-8", errors="ignore")

                    # Desempaquetar eval(function(p,a,c,k,e,d)) típico de MixDrop y Streamwish
                    packed = re.search(r"eval\(function\(p,a,c,k,e,[dr]\)\{.*?\}\('(.*?)',(\d+),(\d+),'(.*?)'\.split\('\|'\)", html, re.DOTALL)
                    if packed:
                        payload, radix, count, symtab = packed.groups()
                        radix = int(radix)
                        symbols = symtab.split('|')

                        def _b_enc(num, b):
                            chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
                            return chars[num] if num < b else _b_enc(num // b, b) + chars[num % b]

                        for i in range(int(count) - 1, -1, -1):
                            if i < len(symbols) and symbols[i]:
                                payload = re.sub(r'\b' + re.escape(_b_enc(i, radix)) + r'\b', symbols[i], payload)
                        html += "\n" + payload

                    # MixDrop MDCore.wurl
                    md_match = re.search(r'wurl\s*=\s*["\']((?:https?:)?//[^"\']+\.mp4[^"\']*)["\']', html)
                    if md_match:
                        wurl = md_match.group(1)
                        return ("https:" + wurl) if wurl.startswith("//") else wurl

                    voe_source = decode_voe_source(html)
                    if voe_source:
                        return voe_source

                    # Voe HLS base64 o directo
                    voe_b64 = re.search(r"['\"]hls['\"]\s*:\s*['\"]([a-zA-Z0-9+/=]+)['\"]", html)
                    if voe_b64:
                        try:
                            dec = base64.b64decode(voe_b64.group(1)).decode('utf-8')
                            if dec.startswith('http'):
                                return dec
                        except Exception:
                            pass

                    m3u8_list = re.findall(r'["\'](https?://[^"\']+\.m3u8(?:\?[^"\']*)?)["\']', html)
                    if m3u8_list:
                        if is_jkanime_player(url):
                            own_links[url] = (m3u8_list[0], time.monotonic() + self.OWN_LINK_SECONDS)
                        return m3u8_list[0]

                    mp4_list = re.findall(r'["\']((?:https?:)?//[^"\']+\.mp4(?:\?[^"\']*)?)["\']', html)
                    mp4_list = [
                        found for found in mp4_list
                        if not is_decoy_video_url(("https:" + found) if found.startswith("//") else found)
                    ]
                    if mp4_list:
                        found = mp4_list[0]
                        return ("https:" + found) if found.startswith("//") else found
        except Exception as e:
            print(f"[Core Resolver] Info: {e}")

        return url

    # =========================================================================
    # RECORTE ULTRA-RÁPIDO LOCAL CON FFMPEG (0.2s SIN QUEDARSE COLGADO)
    # =========================================================================
    def _trim_media_file_local(self, file_path, clip_start_str, clip_end_str, task_id):
        """Recorta el vídeo o audio descargado localmente usando stream copy (-c copy) en una fracción de segundo."""
        if not self.has_ffmpeg or not os.path.exists(file_path):
            return file_path

        s_sec = parse_time_to_seconds(clip_start_str)
        e_sec = parse_time_to_seconds(clip_end_str)

        if s_sec is None and e_sec is None:
            return file_path
        s_sec = s_sec or 0
        if e_sec is not None and e_sec <= s_sec:
            return file_path

        try:
            self._youtube_event("onYouTubeProgress", {"id": task_id, "state": "cut", "percent": 98})

            base_p, ext_p = os.path.splitext(file_path)
            trimmed_path = f"{base_p}_clip{ext_p}"

            cmd = [self.ffmpeg_path, '-y', '-loglevel', 'error']
            if s_sec > 0:
                cmd.extend(['-ss', str(s_sec)])
            if e_sec is not None:
                cmd.extend(['-to', str(e_sec)])
            cmd.extend([
                '-i', file_path,
                '-c', 'copy',
                '-avoid_negative_ts', 'make_zero',
                trimmed_path
            ])

            flags = 0x08000000 if sys.platform == 'win32' else 0
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, creationflags=flags)

            if proc.returncode == 0 and os.path.exists(trimmed_path) and os.path.getsize(trimmed_path) > 10 * 1024:
                os.remove(file_path)
                os.rename(trimmed_path, file_path)
                print(f"[Core Clip Trimmer] Recorte completado con éxito ({s_sec}s -> {e_sec}s)")
        except Exception as e:
            print(f"[Core Clip Trimmer] Aviso recorte: {e}")

        return file_path

    def resolve_destination_folder(self, config):
        """Resuelve carpetas de salida sin permitir que títulos salgan de la ruta elegida."""
        config = config if isinstance(config, dict) else {}
        base_dir = (config.get("dir") or "").strip() or self._get_fallback_default_dir()
        base_dir = os.path.abspath(os.path.expanduser(base_dir))
        mode = config.get("active_mode", "anime")
        if mode not in {"anime", "youtube"}:
            mode = "anime"

        raw_title = config.get("title") or ""
        clean_title = sanitize_path_component(str(raw_title), default="", max_length=80)
        if clean_title == "Esperando consulta...":
            clean_title = ""

        if config.get("is_youtube") or mode == "youtube":
            if config.get("is_playlist") and config.get("create_playlist_subfolder", True):
                raw_folder = config.get("playlist_title") or clean_title or "Playlist_YouTube"
            else:
                raw_folder = clean_title or "Video_YouTube"
            folder = sanitize_path_component(str(raw_folder), "Video_YouTube", 60)
            final_dir = os.path.join(base_dir, folder)

        else:
            try:
                requested_season = int(config.get("season_num", 1))
            except (TypeError, ValueError):
                requested_season = 1
            requested_season = max(1, min(requested_season, 999))

            detected_season = None
            if clean_title:
                match = re.search(
                    r'(?:(\d+)(?:st|nd|rd|th|da|ra)?\s*(?:season|temporada))|'
                    r'(?:(?:season|temporada)\s*(\d+))|(?:\bS(\d+)\b)',
                    clean_title,
                    re.IGNORECASE
                )
                if match:
                    season_text = match.group(1) or match.group(2) or match.group(3)
                    if season_text and season_text.isdigit():
                        detected_season = max(1, min(int(season_text), 999))

            season = detected_season if detected_season is not None else requested_season
            root_title = clean_title
            if detected_season is not None:
                root_title = re.sub(
                    r'[\s\-_]*(?:(?:\d+(?:st|nd|rd|th|da|ra)?\s*(?:season|temporada))|'
                    r'(?:(?:season|temporada)\s*\d+)|(?:\bS\d+\b)).*$',
                    '',
                    clean_title,
                    flags=re.IGNORECASE
                ).strip() or clean_title

            if root_title:
                root_folder = sanitize_path_component(root_title, "Anime", 80)
                root_dir = os.path.join(base_dir, root_folder)
            else:
                root_dir = base_dir

            if config.get("is_single_season", False):
                final_dir = root_dir
            else:
                final_dir = os.path.join(root_dir, f"Temporada {season}")

        base_abs = os.path.abspath(base_dir)
        final_abs = os.path.abspath(final_dir)
        try:
            if os.path.commonpath([base_abs, final_abs]).lower() != base_abs.lower():
                print("[Core] Ruta de salida fuera del directorio elegido; se usará el directorio base.")
                final_abs = base_abs
        except ValueError:
            final_abs = base_abs

        try:
            os.makedirs(final_abs, exist_ok=True)
        except OSError as exc:
            print(f"[Core] Error al crear ruta de salida: {exc}")
            return base_abs

        return final_abs

    def _read_file_resolution(self, file_path):
        """Calidad real de un vídeo ya descargado, o None si no se puede leer."""
        media = self._read_media(file_path)
        return f"{media['height']}p" if media and media["height"] else None

    def _read_media(self, file_path, headers=None):
        """
        Altura y segundos de un archivo (0 si no los tiene), o None si no se ha podido mirar.
        Con `headers` es una dirección de internet.
        """
        if not self.ffmpeg_path or not (is_http_url(file_path) if headers else os.path.isfile(file_path)):
            return None
        if headers:
            try:
                self._pace.wait(file_path)
            except DownloadFailure:
                return None
        web = ['-headers', ''.join(f'{name}: {value}\r\n' for name, value in headers.items())] if headers else []
        try:
            proc = subprocess.run(
                [self.ffmpeg_path, '-hide_banner', *web, '-i', file_path],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=15,
                creationflags=0x08000000 if sys.platform == 'win32' else 0
            )
        except (OSError, subprocess.SubprocessError):
            return None
        text = proc.stderr.decode('utf-8', errors='replace')
        if headers and host_of(file_path) and "429" in text:
            self._pace.rest(file_path)
            return None
        height = 0
        for line in text.splitlines():
            if 'Video:' not in line or 'attached pic' in line:
                continue
            match = re.search(r'\b\d{2,5}x(\d{2,5})\b', line.split('Video:', 1)[1])
            if match:
                height = max(height, int(match.group(1)))   # una lista con varias calidades las enseña todas
        length = re.search(r'Duration: (\d+):(\d+):([\d.]+)', text)
        seconds = int(length[1]) * 3600 + int(length[2]) * 60 + float(length[3]) if length else 0
        return {"height": height, "seconds": seconds}

    def _read_manifest_resolution(self, url, headers):
        """Mejor calidad que anuncia una lista HLS, o None si no la dice."""
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=3.5) as resp:
                content = resp.read(2 * 1024 * 1024).decode('utf-8', errors='ignore')
        except Exception:
            return None
        heights = [int(height) for height in re.findall(r'RESOLUTION=\d+x(\d+)', content)]
        return f"{max(heights)}p" if heights else None

    def probe_media_info(self, url, page_url=""):
        """Tamaño y calidad que se pueden comprobar; 0 y "N/D" si no se saben."""
        if not url:
            return 0, "N/D"

        if "mega.nz" in url.lower():
            m = re.search(r'mega\.nz/(?:embed/|file/)?#?!?([a-zA-Z0-9_-]+)', url)
            if m:
                try:
                    api_url = f"https://g.api.mega.co.nz/cs?id={int(time.time() * 1000)}"
                    payload = json.dumps([{"a": "g", "g": 1, "p": m.group(1)}]).encode('utf-8')
                    req = urllib.request.Request(api_url, data=payload, headers={'Content-Type': 'application/json'})
                    with urllib.request.urlopen(req, timeout=4) as resp:
                        res_data = json.loads(resp.read().decode('utf-8'))
                        if isinstance(res_data, list) and res_data and isinstance(res_data[0], dict):
                            return int(res_data[0].get('s', 0)), "N/D"
                except Exception:
                    pass
            return 0, "N/D"

        #IMPORTANTE: No hacer peticiones HEAD previas a Streamtape o MixDrop porque invalidan el token de descarga única
        if any(s in url.lower() for s in ["streamtape", "tapecontent", "mixdrop", "mixdrp", "mxcontent"]):
            return 0, "N/D"

        probe_url = url
        if "index-f" in probe_url.lower():
            probe_url = re.sub(r'index-f\d+-[^\.]+\.m3u8', 'master.m3u8', probe_url)

        parsed_url = urlparse(probe_url)
        origin_domain = f"{parsed_url.scheme}://{parsed_url.netloc}"
        referer = origin_domain + "/"

        netloc = parsed_url.netloc.lower()
        if "mp4upload" in netloc:
            referer = "https://www.mp4upload.com/"
        elif any(s in netloc for s in ["sprintcdn", "streamwish", "filelions", "vidhide", "hglamioz", "wish", "vixeo", "lion", "peytone", "ryderjet"]):
            referer = origin_domain + "/"
        elif page_url:
            referer = page_url

        headers = {
            'User-Agent': DEFAULT_USER_AGENT,
            'Referer': referer,
            'Origin': origin_domain,
            'Accept': '*/*'
        }

        if "mp4upload" in netloc:
            mp4_headers = {
                'User-Agent': headers['User-Agent'],
                'Referer': 'https://www.mp4upload.com/',
                'Origin': 'https://www.mp4upload.com',
                'Range': 'bytes=0-1'
            }
            try:
                req = urllib.request.Request(probe_url, headers=mp4_headers)
                with urllib.request.urlopen(req, timeout=2.0) as resp:
                    cr = resp.headers.get('Content-Range')
                    if cr and '/' in cr:
                        total_bytes = cr.split('/')[-1]
                        if total_bytes.isdigit():
                            return int(total_bytes), "N/D"
            except Exception:
                pass
            return 0, "N/D"

        if '.m3u8' in probe_url.lower():
            return 0, self._read_manifest_resolution(probe_url, headers) or "N/D"

        return 0, "N/D"

    def start_engine(self, config, tasks=None):
        """Inicia un lote validado; el estado se protege frente a dobles clics."""
        if not isinstance(config, dict):
            return False
        target_tasks = list(tasks) if tasks is not None else list(self.queue)
        if not target_tasks or len(target_tasks) > 500:
            return False

        seen_ids = set()
        for task in target_tasks:
            if not isinstance(task, dict):
                return False
            task_id = task.get("id")
            task_url = task.get("url")
            if not is_safe_task_id(task_id) or not is_http_url(task_url):
                return False
            if task_id in seen_ids:
                return False
            seen_ids.add(task_id)

        with self.lock:
            if self.is_downloading:
                return False
            self.is_downloading = True
            self.cancelled_tasks.clear()
            self.active_task_ids = set(seen_ids)

        worker = threading.Thread(
            target=self._orchestrate_downloads,
            args=(dict(config), target_tasks),
            name="Aurion-Download-Batch",
            daemon=True
        )
        try:
            worker.start()
            return True
        except RuntimeError as exc:
            with self.lock:
                self.is_downloading = False
                self.active_task_ids.clear()
                self.cancelled_tasks.clear()
            print(f"[Core] No se pudo iniciar el motor de descargas: {exc}")
            return False

    def _orchestrate_downloads(self, config, tasks):
        """Coordina el lote y garantiza que el motor siempre vuelve a estado libre."""
        try:
            try:
                configured_workers = int(config.get("simul", 5))
            except (TypeError, ValueError):
                configured_workers = 5
            is_youtube = bool(config.get("is_youtube"))
            configured_workers = max(1, min(configured_workers, 3 if is_youtube else 8))
            simul_workers = max(1, effective_parallel_downloads(configured_workers, len(tasks)))
            config["simul"] = simul_workers
            self._ensure_fragment_limiter().begin_batch(simul_workers)

            # Un lote puede llevar episodios de varias series, cada una con su carpeta
            jobs, folders, covers = [], {}, {}
            for task in tasks:
                task_config = self._config_for_task(config, task)
                key = (task_config.get("title"), task_config.get("season_num"), bool(task_config.get("is_single_season")))
                if key not in folders:
                    folders[key] = self.resolve_destination_folder(task_config)
                    covers.setdefault(key[0], task_config)
                jobs.append((task, folders[key], task_config))
            dest_folder = jobs[0][1] if jobs else ""
            cover_saver = threading.Thread(
                target=lambda: [self._save_cover_image(each) for each in covers.values()], name="Aurion-Covers", daemon=True
            )
            cover_saver.start()
            print(f"\n[Core] Iniciando pool de descargas: {simul_workers} simultáneas en {sorted(set(folders.values()))}")

            succeeded = 0
            saved_in = []
            with ThreadPoolExecutor(max_workers=simul_workers, thread_name_prefix="Aurion-Download") as executor:
                futures = [
                    executor.submit(self._download_single_task, task, folder, task_config)
                    for task, folder, task_config in jobs
                ]
                for future, (_task, folder, _config) in zip(futures, jobs):
                    try:
                        if future.result() is True:
                            succeeded += 1
                            saved_in.append(folder)
                    except Exception as exc:
                        print(f"[Core] Error no capturado en worker: {exc}")

            cover_saver.join(timeout=12)
            print("\n[Core] Todas las tareas del lote han concluido.")

            if is_youtube:
                if not succeeded:
                    try:
                        os.rmdir(dest_folder)  # la carpeta creada para nada; solo se borra si está vacía
                    except OSError:
                        pass
                self._youtube_event("onYouTubeBatch", {
                    "total": len(tasks), "done": succeeded,
                    "folder": os.path.abspath(dest_folder) if succeeded else "",
                })
            elif succeeded and self.bridge and self.bridge._window:
                try:
                    self.bridge._window.evaluate_js("window.onBatchFinished && window.onBatchFinished();")
                except Exception:
                    pass

            # Si no se ha guardado nada no hay carpeta que enseñar
            should_open = succeeded and bool(config.get("open_folder", True))
            if should_open:
                def _delayed_open(target_dest):
                    try:
                        time.sleep(0.8)
                        abs_dest = os.path.abspath(target_dest)
                        if os.path.exists(abs_dest):
                            print(f"[Core] Abriendo carpeta en explorador: {abs_dest}")
                            os.startfile(abs_dest)
                    except Exception as exc:
                        print(f"[Core] Error abriendo carpeta: {exc}")

                threading.Thread(target=_delayed_open, args=(self._folder_to_show(saved_in),), daemon=True).start()

        except Exception as exc:
            print(f"[Core] Error coordinando el lote de descargas: {exc}")
            if config.get("is_youtube"):
                self._youtube_event("onYouTubeBatch", {
                    "total": len(tasks), "done": 0, "folder": "",
                    "error": "No se ha podido usar la carpeta de destino.",
                })
        finally:
            with self.lock:
                self.is_downloading = False
                self.active_task_ids.clear()
                self.cancelled_tasks.clear()


    @staticmethod
    def _config_for_task(config, task):
        """La configuración del lote con la serie, la temporada y la portada de este episodio."""
        series = task.get("series") if isinstance(task, dict) else None
        if config.get("is_youtube") or not isinstance(series, dict):
            return config
        title = series.get("title")
        if not isinstance(title, str) or not title.strip():
            return config
        season = series.get("season")
        return {
            **config,
            "title": title,
            "season_num": season if type(season) is int and season > 0 else 1,
            "is_single_season": series.get("single") is True,
            "cover_url": series.get("cover") or "",
        }

    @staticmethod
    def _folder_to_show(folders):
        """La carpeta de la serie, o la que contiene a todas si se han guardado varias."""
        roots = [
            os.path.dirname(folder) if os.path.basename(folder).lower().startswith("temporada") else folder
            for folder in folders
        ]
        return os.path.commonpath(roots)

    def _save_cover_image(self, config):
        """Guarda una portada remota con ruta contenida y tamaño de respuesta limitado."""
        if not isinstance(config, dict) or not config.get("save_cover", True):
            return

        cover_url = config.get("cover_url", "")
        if not is_http_url(cover_url):
            return

        base_dir = (config.get("dir") or "").strip() or self._get_fallback_default_dir()
        base_dir = os.path.abspath(os.path.expanduser(base_dir))
        raw_title = config.get("title") or ""
        clean_title = sanitize_path_component(str(raw_title), "Anime", 80)

        root_title = re.sub(
            r'[\s\-_]*(?:(?:\d+(?:st|nd|rd|th|da|ra)?\s*(?:season|temporada))|'
            r'(?:(?:season|temporada)\s*\d+)|(?:\bS\d+\b)).*$',
            '',
            clean_title,
            flags=re.IGNORECASE
        ).strip() or clean_title
        root_title = sanitize_path_component(root_title, "Anime", 80)
        root_anime_dir = os.path.join(base_dir, root_title)

        try:
            base_abs = os.path.abspath(base_dir)
            root_abs = os.path.abspath(root_anime_dir)
            if os.path.commonpath([base_abs, root_abs]).lower() != base_abs.lower():
                return
            os.makedirs(root_abs, exist_ok=True)
            cover_path = os.path.join(root_abs, "cover.jpg")
            if os.path.exists(cover_path):
                return

            request = urllib.request.Request(
                cover_url,
                headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
            )
            with urllib.request.urlopen(request, timeout=10) as response:
                data = response.read(8 * 1024 * 1024 + 1)
            if not data or len(data) > 8 * 1024 * 1024:
                return

            temp_cover = cover_path + ".tmp"
            with open(temp_cover, "wb") as cover_file:
                cover_file.write(data)
            os.replace(temp_cover, cover_path)
            print(f"[Core] Portada guardada en raíz: {cover_path}")
        except (OSError, ValueError, urllib.error.URLError) as exc:
            print(f"[Core] Error descargando portada: {exc}")

    def _download_single_task(self, task, dest_folder, config):
        raw_task_id = task.get("id") if isinstance(task, dict) else None
        task_id = (
            str(raw_task_id)
            if is_safe_task_id(raw_task_id)
            else f"invalid-{threading.get_ident()}"
        )
        limiter = self._ensure_fragment_limiter()
        with limiter.register_task(task_id):
            try:
                if isinstance(task, dict) and isinstance(config, dict) and not config.get("is_youtube"):
                    sources = plan_sources(task)
                    if len(sources) > 1 and task.get("best") is True:
                        sources, seconds = self._best_quality_first(task_id, sources)
                        return self._download_from_sources(task_id, sources, dest_folder, config, lambda: {"height": 0, "seconds": seconds})
                    if len(sources) > 1:
                        return self._download_from_sources(task_id, sources, dest_folder, config)
                return self._download_single_task_impl(task, dest_folder, config)
            finally:
                limiter.clear_cancelled(task_id)

    def _best_quality_first(self, task_id, sources):
        """Mira la calidad de todos a la vez y los ordena: primero la mejor y, a igualdad, el más rápido."""
        self._show_task_state(task_id, 0, "", "Comparando calidades")
        pool = ThreadPoolExecutor(max_workers=len(sources))
        try:
            asked = {source["name"]: pool.submit(self._measure_player, task_id, source["task"]) for source in sources}
            deadline = time.monotonic() + self.COMPARE_SECONDS
            while wait(asked.values(), timeout=0.5).not_done and time.monotonic() < deadline:
                with self.lock:
                    if task_id in self.cancelled_tasks:
                        break
            found = {name: asking.result() if asking.done() else None for name, asking in asked.items()}
        finally:
            pool.shutdown(wait=False, cancel_futures=True)
        ordered, seconds = best_first(sources, found)
        print("[Core] Calidades: " + ", ".join(f"{one['name']} {(found[one['name']] or {}).get('height') or '?'}p" for one in ordered))
        window = getattr(self.bridge, "_window", None)
        if window:
            names = json.dumps([one["name"] for one in ordered])
            window.evaluate_js(f"window.updateTaskSources && window.updateTaskSources({json.dumps(task_id)}, {names});")
        return ordered, seconds

    def _measure_player(self, task_id, task):
        """Altura y segundos del vídeo de un reproductor, o None si no contesta o no se sabe."""
        url = task["url"]
        with self._comparing:
            with self.lock:
                if task_id in self.cancelled_tasks:
                    return None
            try:
                if player_name(url) == "Mega":
                    return self._read_mega(url) if time.monotonic() >= self._mega_rest_until else None
                headers = self._headers_for({**task, "playerUrl": url})
                direct = self._resolve_embed_to_direct_stream(url, url, headers["User-Agent"], headers["Accept-Language"])
                if direct == url and is_player_page(url) or not is_http_url(direct):
                    return None
                media = self._read_media(direct, headers=headers)
                if media and ".m3u8" in direct and not host_of(direct):
                    # Si la lista anuncia más de lo que ffmpeg ha podido abrir, manda la lista
                    media["height"] = max(media["height"], height_of(self._read_manifest_resolution(direct, headers)))
                return media
            except Exception as error:
                print(f"[Core] Sin calidad de {player_name(url)}: {type(error).__name__}")
                return None

    def _download_from_sources(self, task_id, sources, dest_folder, config, reference=None):
        """
        Un episodio que la web ofrece en varios reproductores. Primero una pasada rápida, del mejor
        al peor; si ninguno puede, otra con todos los reintentos. `reference`: cómo tiene que ser el vídeo.
        """
        if time.monotonic() < self._mega_rest_until:
            sources = sorted(sources, key=lambda source: source["name"].startswith("Mega"))
        is_best = reference is not None
        reference = reference or self._measure_in_background(next(source["task"] for source in sources if source["is_opened"]))
        *first, last = sources
        turns = [(source, False) for source in first] + [(last, True)] + [(source, True) for source in first]
        if first:
            turns.append((last, True))      # Mp4upload a veces rechaza un rato y luego vuelve
        useless = set()     # otro vídeo, peor calidad o sin cupo: no se vuelve a intentar
        tried = []          # los que han fallado, para tacharlos en la cola
        slow_before = False
        for index, (source, is_patient) in enumerate(turns):
            if source["name"] in useless:
                continue
            following = next((name for name in (turn[0]["name"] for turn in turns[index + 1:]) if name not in useless), None)
            # Por ir más rápido no se baja de calidad
            is_equal = any(one["name"] == following and one.get("tier") == source.get("tier") for one in sources)
            if first and index == len(turns) - 1:
                self._rest_before_last_chance(task_id)
            trial = Trial(
                is_patient=is_patient, is_last=following is None,
                reference=reference if is_best or not source["is_opened"] else None,
                can_be_slow=not is_patient and is_equal and time.monotonic() > self._slow_line_until
                and not parse_speed_limit_bytes(str(config.get("speed_limit", "0")).strip()),
            )
            self._show_source(task_id, source["name"], [name for name in tried if name != source["name"]])
            result = self._download_single_task_impl(source["task"], dest_folder, config, trial)
            if result is not TRY_NEXT:
                return result
            print(f"[Core] {source['name']} no ha podido ({trial.reason}); sigue por {following}.")
            if source["name"] not in tried:
                tried.append(source["name"])
            if trial.reason in (DIFFERENT, QUOTA):
                useless.add(source["name"])
            if trial.reason == SLOW:
                if slow_before:
                    # Dos seguidos igual de lentos: es la conexión, y cambiar solo pierde lo bajado
                    self._slow_line_until = time.monotonic() + 600
                slow_before = True
        return False

    def _rest_before_last_chance(self, task_id):
        """Deja respirar al servidor, salvo que se cancele."""
        until = time.monotonic() + LAST_CHANCE_REST
        while time.monotonic() < until and not self._is_cancelled(task_id):
            time.sleep(0.25)

    def _show_source(self, task_id, name, tried):
        window = getattr(self.bridge, "_window", None)
        if window:
            window.evaluate_js(
                f"window.updateTaskSource && window.updateTaskSource({json.dumps(task_id)}, {json.dumps(name)}, {json.dumps(tried)});"
            )

    def _measure_in_background(self, task):
        """Calidad y duración de lo que se abrió, sin hacer esperar a la descarga. Devuelve cómo leerlas."""
        found = {"height": height_of(task.get("resolution")), "seconds": 0}
        url = task.get("url") or ""
        done = threading.Event()

        def measure():
            try:
                media = self._read_media(url, headers=self._headers_for(task))
                if media and media["height"]:
                    found.update(media)
            finally:
                done.set()

        # Los enlaces de estos son de un solo uso: mirarlos los gasta
        if is_player_page(url) or re.search(r"mega\.nz|streamtape|tapecontent|mixdrop|mxcontent", url.lower()):
            done.set()
        else:
            threading.Thread(target=measure, daemon=True).start()

        def read():
            done.wait(20)
            return found if found["height"] or found["seconds"] else None
        return read

    @staticmethod
    def _headers_for(task):
        site = origin_of(task.get("playerUrl")) or origin_of(task.get("pageUrl")) or origin_of(task.get("url"))
        return {
            "User-Agent": browser_user_agent(task.get("userAgent")), "Referer": site + "/", "Origin": site,
            "Accept-Language": browser_language(task.get("language")),
        }

    def _download_single_task_impl(self, task, dest_folder, config, trial=None):
        if not isinstance(task, dict) or not isinstance(config, dict):
            return False
        task_id = task.get("id")
        if not is_safe_task_id(task_id):
            print("[Core] Tarea rechazada: ID inválido.")
            return False

        # Al acortar un nombre largo se conserva el número: sin él, dos episodios serían el mismo archivo
        name, episode_tag = re.fullmatch(r"(.*?)( - Ep \d+)?", str(task.get("title") or "Episodio").strip(), re.DOTALL).groups()
        episode_tag = episode_tag or ""
        title = sanitize_path_component(name, "video", 70 - len(episode_tag)) + episode_tag
        raw_url = task.get("url")
        page_ref = task.get("pageUrl") or ""
        if not is_http_url(raw_url):
            print(f"[Core] Tarea {task_id} rechazada: URL inválida.")
            return False
        if not is_http_url(page_ref):
            page_ref = ""
        player_ref = task.get("playerUrl") or (raw_url if is_player_page(raw_url) else "")
        if not is_http_url(player_ref):
            player_ref = ""

        with self.lock:
            stopped = task_id in self.cancelled_tasks or (
                config.get("is_youtube") and "youtube_active" in self.cancelled_tasks
            )
            self.cancelled_tasks.discard(task_id)
        if stopped:
            if config.get("is_youtube"):
                self._youtube_event("onYouTubeProgress", {"id": task_id, "state": "cancelled"})
            return False


        is_yt = config.get("is_youtube", False)
        is_audio = config.get("is_audio_only", False)
        quality = str(config.get("quality", "1080"))

        # Si es un enlace de embed (Streamtape, MixDrop, Voe, etc.), extraer su stream directo antes de empezar
        user_agent = browser_user_agent(task.get("userAgent"))
        language = browser_language(task.get("language"))
        # Mientras queden otros reproductores no se espera; al final, lo que la web pida
        is_waiting = host_of(raw_url) and (trial is None or trial.is_patient)
        url = raw_url if is_yt else self._resolve_embed_to_direct_stream(
            raw_url, page_ref, user_agent, language, **({"stop": self._show_rest(task_id), "patience": MAX_REST + PATIENCE} if is_waiting else {})
        )
        if not is_http_url(url):
            url = raw_url
        if not is_yt and "index-f" in url.lower():
            url = re.sub(r'index-f\d+-[^\.]+\.m3u8', 'master.m3u8', url)

        try:
            raw_threads = int(config.get("threads", 32))
        except (TypeError, ValueError):
            raw_threads = 32

        active_downloads = self.fragment_limiter.snapshot()["active_tasks"]
        profile = build_download_profile(
            url,
            configured_threads=raw_threads,
            configured_aria_connections=config.get("aria_connections", 16),
            has_aria2=self.has_aria2,
            is_youtube=is_yt,
            simultaneous_downloads=active_downloads,
            protocol_hint=task.get("protocol"),
        )
        is_segmented_stream = profile.protocol in {"hls", "dash"}
        threads_count = profile.fragment_workers

        speed_limit_str = str(config.get("speed_limit", "0")).strip()
        rate_limit_bytes = parse_speed_limit_bytes(speed_limit_str)
        file_conflict_policy = str(config.get("file_conflict", "rename")).strip().lower()
        if file_conflict_policy not in {"rename", "skip", "overwrite"}:
            file_conflict_policy = "rename"
        configured_aria_conns = profile.aria_connections

        yt_target_height = None
        if is_yt and is_audio:
            fmt_choice = "mp3"
            format_selector = "bestaudio/best"
        elif is_yt:
            fmt_choice = "mp4"
            q_str = str(quality).lower().strip()
            if q_str in ["max", "máx"]:
                yt_target_height = 4320
                format_selector = "bestvideo[protocol=https]+bestaudio[protocol=https]/bestvideo+bestaudio/best"
            elif q_str in ["min", "144", "144p"]:
                yt_target_height = 144
                format_selector = "worstvideo[protocol=https]+bestaudio[protocol=https]/worstvideo+bestaudio/worst"
            else:
                if q_str == "4k":
                    yt_target_height = 2160
                elif q_str == "2k":
                    yt_target_height = 1440
                elif q_str.endswith("p") and q_str[:-1].isdigit():
                    yt_target_height = int(q_str[:-1])
                elif q_str.isdigit():
                    yt_target_height = int(q_str)
                else:
                    yt_target_height = 1080
                format_selector = (
                    f"bestvideo[protocol=https][height<={yt_target_height}]+bestaudio[protocol=https]/"
                    f"bestvideo[height<={yt_target_height}]+bestaudio/"
                    f"best[height<={yt_target_height}]/"
                    f"bestvideo+bestaudio/"
                    f"best"
                )
        else:
            fmt_choice = str(config.get("fmt", "mp4")).replace(".", "").lower().strip()
            if fmt_choice not in ["mp4", "mkv"]:
                fmt_choice = "mp4"
            format_selector = "bestvideo[height<=1080]+bestaudio/best[height<=1080]/bestvideo+bestaudio/best"

        # Limpiar caracteres prohibidos y limitar a 70 caracteres para evitar el tope MAX_PATH de 260 caracteres en Windows
        clean_file_title = sanitize_path_component(str(title), "video", 70)

        mode = config.get("active_mode", "anime")
        if mode == "anime" and not is_yt:
            ep_match = re.search(r'(?:[\s\-_]+(?:Episodio|Capitulo|Episode|Cap|Ep|E)[\s\-_]*|#\s*)(\d+)', clean_file_title, re.IGNORECASE)
            sea_match = re.search(
                r'(?:(\d+)(?:st|nd|rd|th|da|ra)?\s*(?:season|temporada))|(?:(?:season|temporada)\s*(\d+))|(?:\bS(\d+)\b)',
                clean_file_title,
                re.IGNORECASE
            )

            if ep_match:
                ep_num = int(ep_match.group(1))
                detected_season = None
                if sea_match:
                    s_str = sea_match.group(1) or sea_match.group(2) or sea_match.group(3)
                    if s_str and s_str.isdigit():
                        detected_season = int(s_str)

                final_s = detected_season if detected_season is not None else int(config.get("season_num", 1))

                raw_base_name = clean_file_title[:ep_match.start()].strip()
                clean_anime_base = re.sub(
                    r'[\s\-_]*(?:(?:\d+(?:st|nd|rd|th|da|ra)?\s*(?:season|temporada))|(?:(?:season|temporada)\s*\d+)|(?:\bS\d+\b)).*$',
                    '',
                    raw_base_name,
                    flags=re.IGNORECASE
                ).strip()
                if not clean_anime_base:
                    clean_anime_base = raw_base_name or "Episodio"

                clean_file_title = f"{clean_anime_base} - S{final_s:02d}E{ep_num:02d}"

        expected_final_path = os.path.join(dest_folder, f"{clean_file_title}.{fmt_choice}")
        if self._skip_existing_output(task_id, expected_final_path, file_conflict_policy, is_yt):
            return True

        task_temp_dir = os.path.join(dest_folder, f".tmp_{task_id}")
        os.makedirs(task_temp_dir, exist_ok=True)

        if sys.platform == "win32":
            try:
                import ctypes
                ctypes.windll.kernel32.SetFileAttributesW(str(task_temp_dir), 2)
            except Exception:
                pass

        with self.lock:
            self.active_temp_dirs.add(os.path.abspath(task_temp_dir))
        out_template = os.path.join(task_temp_dir, f"{clean_file_title}.%(ext)s")

        parsed_url = urlparse(url)
        netloc = parsed_url.netloc.lower()
        diagnostic_host = (parsed_url.hostname or "").lower()
        origin_domain = f"{parsed_url.scheme}://{parsed_url.netloc}"

        if "mp4upload" in netloc:
            referer = "https://www.mp4upload.com/"
        elif "streamtape" in netloc or "tapecontent" in netloc:
            referer = "https://streamtape.com/"
            origin_domain = "https://streamtape.com"
        elif "mixdrop" in netloc or "mixdrp" in netloc or "mxcontent" in netloc:
            referer = page_ref if is_mixdrop_page(page_ref) else "https://mixdrop.ag/"
            origin_domain = "{0.scheme}://{0.netloc}".format(urlparse(referer))
        elif "yourupload" in netloc or "vidcache" in netloc:
            referer = "https://www.yourupload.com/"
            origin_domain = "https://www.yourupload.com"
        elif any(s in netloc for s in ["sprintcdn", "streamwish", "filelions", "vidhide", "hglamioz", "wish", "playmate", "earnvids", "vixeo", "lion", "peytone", "ryderjet", "voe"]):
            referer = origin_domain + "/"
        elif page_ref:
            # Como lo haría el navegador: solo la web del reproductor, en las dos cabeceras
            origin_domain = origin_of(page_ref)
            referer = origin_domain + "/"
        else:
            referer = origin_domain + "/"

        print(f"\n[Core -> Tarea Iniciada] {title}")
        worker_label = str(threads_count) if profile.protocol in {"hls", "dash", "youtube"} else "no aplica"
        print(
            f"      Perfil: {profile.protocol.upper()} | Host: {profile.host_class} | "
            f"Fragmentos simultáneos: {worker_label} | aria2: "
            f"{'sí (' + str(configured_aria_conns) + ' conexiones)' if profile.use_aria2 else 'no'}"
        )
        print(f"      Motivo: {profile.reason} | Formato: .{fmt_choice} | Servidor: {netloc}")
        if profile.protocol in {"hls", "dash", "youtube"}:
            budget_snapshot = self.fragment_limiter.snapshot()
            print(
                f"      Coordinador global: {budget_snapshot['active_tasks']} descargas, "
                f"{budget_snapshot['active_fragments']}/{budget_snapshot['total_slots']} "
                "peticiones de fragmento activas."
            )

        setattr(self, f"_p_{task_id}", 0)
        current_stream_type = {"val": "video" if not is_audio else "audio"}
        last_shown = {"at": 0.0}

        def progress_hook(d):
            with self.lock:
                if task_id in self.cancelled_tasks or (is_yt and "youtube_active" in self.cancelled_tasks):
                    raise Exception("TASK_CANCELLED_BY_USER")

            if d.get("status") == "downloading":
                if not is_yt:
                    # Llegan cientos de avisos por segundo y cada uno espera a la ventana: frenaban la descarga
                    now = time.monotonic()
                    if now - last_shown["at"] < PROGRESS_SECONDS:
                        return
                    last_shown["at"] = now
                downloaded = d.get("downloaded_bytes", 0)
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                if trial:
                    trial.watch(downloaded, total)

                raw_percent = (downloaded / total * 100) if total > 0 else 0

                if is_yt and not is_audio:
                    # Progreso lineal continuo: 0% a 85% vídeo, 85% a 97% audio
                    if current_stream_type["val"] == "video":
                        percent = round(min(85.0, raw_percent * 0.85), 1)
                    else:
                        percent = round(min(97.0, 85.0 + (raw_percent * 0.12)), 1)
                elif is_yt and is_audio:
                    percent = round(min(96.0, raw_percent * 0.96), 1)
                else:
                    frag_index = d.get("fragment_index")
                    frag_count = d.get("fragment_count")
                    if frag_index and frag_count and frag_count > 0:
                        percent = round(min(98.0, (frag_index / frag_count) * 98.0), 1)
                    else:
                        percent = round(min(98.0, raw_percent * 0.98), 1)

                if is_yt:
                    now = time.monotonic()
                    if now - getattr(self, f"_p_{task_id}", 0) >= 0.2:
                        setattr(self, f"_p_{task_id}", now)
                        self._youtube_event("onYouTubeProgress", {
                            "id": task_id, "state": "download", "percent": percent,
                            "done": int(downloaded), "total": int(total), "speed": int(d.get("speed") or 0),
                        })
                    return

                last_p = getattr(self, f"_p_{task_id}", 0)
                if percent >= last_p:
                    setattr(self, f"_p_{task_id}", percent)
                else:
                    percent = last_p

                speed_bytes = d.get("speed", 0) or 0
                speed_str = f"{round(speed_bytes / 1024 / 1024, 2)} MB/s" if speed_bytes > 0 else "Descargando..."

                if total > 0 and self.bridge and self.bridge._window:
                    self.bridge._window.evaluate_js(
                        f"window.updateRealSizeOnly && window.updateRealSizeOnly('{task_id}', {total});"
                    )

                if self.bridge and self.bridge._window:
                    self.bridge._window.evaluate_js(
                        f"window.updateDownloadProgress && window.updateDownloadProgress('{task_id}', {percent}, '{speed_str}', 'Descargando ({percent}%)');"
                    )

            elif d.get("status") == "finished":
                if is_yt and not is_audio and current_stream_type["val"] == "video":
                    current_stream_type["val"] = "audio"
                elif is_yt:
                    self._youtube_event("onYouTubeProgress", {
                        "id": task_id, "state": "convert" if is_audio else "merge", "percent": 97,
                    })
                else:
                    if self.bridge and self.bridge._window:
                        self.bridge._window.evaluate_js(
                            f"window.updateDownloadProgress && window.updateDownloadProgress('{task_id}', 98, 'Ensamblando', 'Procesando archivo final...');"
                        )

        postprocessors_list = []
        if is_yt and is_audio:
            postprocessors_list.append({
                'key': 'FFmpegExtractAudio',
                'preferredcodec': 'mp3',
                'preferredquality': '320',
            })
        elif not is_yt and is_segmented_stream:
            postprocessors_list.append({
                'key': 'FFmpegVideoRemuxer',
                'preferedformat': fmt_choice
            })

        ffmpeg_tolerant_args = [
            '-c', 'copy',
            '-ignore_unknown',
            '-fflags', '+genpts+discardcorrupt',
            '-err_detect', 'ignore_err',
            '-movflags', '+faststart'
        ]

        ydl_opts = {
            'outtmpl': out_template,
            'format': format_selector,
            'merge_output_format': 'mp4' if (is_yt and not is_audio) else (fmt_choice if (not is_yt and is_segmented_stream) else None),
            'progress_hooks': [progress_hook],
            'quiet': True,
            'noprogress': True,
            'no_warnings': True,
            'retries': 30,
            'fragment_retries': 35,
            'skip_unavailable_fragments': True,
            'socket_timeout': 15,
            'retry_sleep_functions': {'http': lambda n: 0.1, 'fragment': lambda n: 0.1},
            'hls_use_mpegts': True,
            'fixup': 'warn',
            'match_filter': _reject_decoy,
            'postprocessors': postprocessors_list,
            'postprocessor_args': {'ffmpeg': ffmpeg_tolerant_args} if (postprocessors_list and not is_audio and not is_yt) else {},
            'ffmpeg_location': os.path.dirname(self.ffmpeg_path) if self.ffmpeg_path else None
        }

        if rate_limit_bytes:
            ydl_opts['ratelimit'] = rate_limit_bytes

        if is_yt:
            # En YouTube descargamos a máxima velocidad sin download_ranges remotos (el corte se hace en 0.2s en local con FFmpeg al terminar)
            ydl_opts.pop('hls_use_mpegts', None)
            ydl_opts.pop('http_chunk_size', None)
            ydl_opts.update({
                'concurrent_fragment_downloads': threads_count,
                'merge_output_format': 'mp4' if not is_audio else None,
            })
        else:
            custom_http_headers = {
                'User-Agent': user_agent,
                'Referer': referer if referer and referer != "://" else 'https://animeflv.net/',
                'Origin': origin_domain if origin_domain and origin_domain != "://" else 'https://animeflv.net',
                'Accept': '*/*',
                'Accept-Language': language,
                'Sec-Fetch-Mode': 'cors',
                'Sec-Fetch-Site': 'cross-site'
            }
            ydl_opts['http_headers'] = custom_http_headers
            # Se conserva el buffer adaptativo de yt-dlp para evitar reservar 64 MiB por tarea.
            ydl_opts['concurrent_fragment_downloads'] = threads_count
            # Esperas crecientes: aguantan medio minuto de corte. Y ningún trozo se salta en silencio.
            ydl_opts['retries'] = 3 if is_segmented_stream else 10
            ydl_opts['fragment_retries'] = 10
            ydl_opts['retry_sleep_functions'] = {'http': retry_pause, 'fragment': retry_pause}
            ydl_opts['skip_unavailable_fragments'] = False
            if not is_segmented_stream:
                ydl_opts['http_chunk_size'] = 10485760

            max_aria_conns = configured_aria_conns

            if profile.use_aria2 and profile.host_class == "mp4upload":
                mp4upload_connections = max(1, min(8, max_aria_conns))
                aria_args = [
                    '--console-log-level=warn',
                    '--summary-interval=1',
                    f'-s{mp4upload_connections}',
                    f'-x{mp4upload_connections}',
                    f'-j{mp4upload_connections}',
                    '-k1M',
                    '--min-split-size=1M',
                    f'--max-connection-per-server={mp4upload_connections}',
                    '--file-allocation=none',
                    '--optimize-concurrent-downloads=true',
                    '--conditional-get=true',
                    '--enable-mmap=true',
                    '--header=Referer: https://www.mp4upload.com/',
                    '--header=Origin: https://www.mp4upload.com',
                    f'--header=User-Agent: {custom_http_headers["User-Agent"]}'
                ]
                if speed_limit_str not in ["0", ""]:
                    aria_args.append(f'--max-overall-download-limit={speed_limit_str}')
                ydl_opts['external_downloader'] = self.aria2_path
                ydl_opts['external_downloader_args'] = {'aria2c': aria_args}

            elif profile.use_aria2 and profile.host_class == "token-sensitive":
                token_connections = max(1, min(4, max_aria_conns))
                aria_args = [
                    '--console-log-level=error',
                    '--summary-interval=0',
                    f'-s{token_connections}',
                    f'-x{token_connections}',
                    f'-j{token_connections}',
                    '-k2M',
                    '--min-split-size=2M',
                    f'--max-connection-per-server={token_connections}',
                    '--file-allocation=none',
                    '--retry-wait=1',
                    '--max-tries=10',
                    f'--header=Referer: {referer}',
                    f'--header=Origin: {origin_domain}',
                    f'--header=User-Agent: {custom_http_headers["User-Agent"]}'
                ]
                if speed_limit_str not in ["0", ""]:
                    aria_args.append(f'--max-overall-download-limit={speed_limit_str}')
                ydl_opts['external_downloader'] = self.aria2_path
                ydl_opts['external_downloader_args'] = {'aria2c': aria_args}

            elif profile.use_aria2:
                aria_args = [
                    '--console-log-level=error',
                    '--summary-interval=0',
                    f'-s{max_aria_conns}',
                    f'-x{max_aria_conns}',
                    f'-j{max_aria_conns}', '-k1M',
                    '--file-allocation=none',
                    '--optimize-concurrent-downloads=true',
                    f'--max-connection-per-server={max_aria_conns}',
                    '--min-split-size=1M',
                    '--stream-piece-selector=geom',
                    f'--header=Referer: {referer}',
                    f'--header=Origin: {origin_domain}',
                    f'--header=User-Agent: {custom_http_headers["User-Agent"]}'
                ]
                if speed_limit_str not in ["0", ""]:
                    aria_args.append(f'--max-overall-download-limit={speed_limit_str}')
                ydl_opts['external_downloader'] = self.aria2_path
                ydl_opts['external_downloader_args'] = {'aria2c': aria_args}

        transfer_started_at = time.monotonic()
        recovered_transfer = False
        record_download_event("started", {
            "protocol": profile.protocol,
            "host": diagnostic_host,
            "host_class": profile.host_class,
            "fragment_workers": threads_count if profile.protocol in {"hls", "dash", "youtube"} else None,
            "aria2_connections": configured_aria_conns,
            "simultaneous_downloads": active_downloads,
            "peak_active_fragments": self.fragment_limiter.snapshot()["peak_active_fragments"],
        })
        try:
            if is_yt:
                self._youtube_event("onYouTubeProgress", {"id": task_id, "state": "start", "percent": 0})
            elif self.bridge and self.bridge._window:
                self.bridge._window.evaluate_js(
                    f"window.updateDownloadProgress && window.updateDownloadProgress('{task_id}', 1, 'Iniciando', 'Descargando...');"
                )

            info = None
            yt_label = None
            if "mega.nz" in url.lower():
                mega_out = os.path.join(task_temp_dir, f"{clean_file_title}.{fmt_choice}")
                ok_mega = self._download_mega_native(url, mega_out, task_id, trial)
                if not ok_mega:
                    raise Exception("No se pudo desencriptar o descargar el stream de MEGA")
                self._check_video(task_temp_dir, None, trial)
            elif is_yt:
                yt_label = self._download_youtube(
                    url, config, task_id, task_temp_dir, clean_file_title, rate_limit_bytes
                )
                active_cookie_file = None if yt_label else self._youtube_cookie_file(task_temp_dir)

                yt_attempts = [] if yt_label else [
                    # 1. Motor Directo Nativo
                    {'name': 'Motor Nativo Directo', 'use_cookies': False, 'clients': None},
                    # 2. Rescate con copia segura de sesión
                    {'name': 'Rescate con Sesión Segura', 'use_cookies': True, 'clients': None},
                ]

                last_err = None
                for idx, strat in enumerate(yt_attempts):
                    with self.lock:
                        if task_id in self.cancelled_tasks or "youtube_active" in self.cancelled_tasks:
                            raise Exception("TASK_CANCELLED_BY_USER")
                    try:
                        try_opts = dict(ydl_opts)
                        if strat.get('clients'):
                            try_opts['extractor_args'] = {'youtube': {'player_client': strat['clients']}}
                        else:
                            try_opts.pop('extractor_args', None)

                        if strat.get('use_cookies') and active_cookie_file:
                            try_opts['cookiefile'] = active_cookie_file

                        info = self._extract_with_yt_dlp(
                            try_opts, url, task_id, use_fragment_limiter=True
                        )
                        last_err = None
                        break
                    except Exception as err_yt:
                        if "TASK_CANCELLED_BY_USER" in str(err_yt):
                            raise err_yt
                        last_err = err_yt
                        print(f"[Core YouTube Retry {idx + 1}/{len(yt_attempts)} - {strat['name']}] Probando siguiente...")
                        time.sleep(0.2)

                if last_err is not None:
                    raise last_err
            else:
                try:
                    self._stop_if_cancelled(task_id)
                    if host_of(url) and self._pace.left(url) > PATIENCE:
                        raise DownloadFailure(BUSY, "JKAnime ha pedido un descanso.")
                    if trial and url == raw_url and is_player_page(url):
                        raise DownloadFailure(NOT_A_VIDEO, "El reproductor no ha dado su vídeo.")
                    if profile.short_ranges and self._download_ranges_or_refresh(
                        url,
                        page_ref,
                        player_ref,
                        custom_http_headers,
                        os.path.join(task_temp_dir, f"{clean_file_title}.mp4"),
                        task_id,
                        profile.range_connections,
                        progress_hook,
                        rate_limit_bytes,
                        piece_seconds=profile.piece_seconds,
                    ):
                        pass
                    elif profile.live_aria2:
                        self._download_live_aria2(
                            url,
                            custom_http_headers,
                            os.path.join(task_temp_dir, f"{clean_file_title}.mp4"),
                            task_id,
                            aria_args,
                            progress_hook,
                        )
                    else:
                        info = self._extract_with_yt_dlp(
                            ydl_opts, url, task_id, use_fragment_limiter=is_segmented_stream
                        )
                    self._check_video(task_temp_dir, info, trial)
                except Exception as error:
                    if "TASK_CANCELLED_BY_USER" in str(error):
                        raise
                    # Con otro reproductor a mano no se insiste. Y si es otro vídeo, insistir no lo cambia
                    if trial and (not trial.is_patient or failure_reason(error) == DIFFERENT):
                        raise
                    info = self._rescue_transfer(
                        error, ydl_opts, [url, raw_url], task_id, task_temp_dir, is_segmented_stream,
                        lambda: self._refresh_direct_link(url, page_ref, user_agent, player_ref, language),
                    )
                    recovered_transfer = True
                    if trial:
                        self._check_video(task_temp_dir, info, trial)

            height = 'N/A'
            if info:
                height = info.get('height') or 'N/A'
                if height == 'N/A' and info.get('requested_downloads'):
                    height = info['requested_downloads'][0].get('height') or 'N/A'
            final_res_label = yt_label or (f"{height}p" if height != 'N/A' else None)
            clean_name_check = "".join(c for c in title if c not in r'\/:*?"<>|').strip() or "video"

            generated_files = [f for f in os.listdir(task_temp_dir) if not f.endswith('.part') and not f.startswith('.')]
            final_file_path = os.path.join(dest_folder, f"{clean_name_check}.{fmt_choice}")

            if generated_files:
                generated_files.sort(key=lambda x: os.path.getsize(os.path.join(task_temp_dir, x)), reverse=True)
                source_temp = os.path.join(task_temp_dir, generated_files[0])

                # Si el usuario activó el Recorte de Clips en YouTube, recortar localmente en 0.2s con FFmpeg (-c copy)
                if is_yt and not yt_label:
                    clip_start = str(config.get("clip_start") or "").strip()
                    clip_end = str(config.get("clip_end") or "").strip()
                    if clip_start or clip_end:
                        source_temp = self._trim_media_file_local(source_temp, clip_start, clip_end, task_id)

                _, source_ext = os.path.splitext(source_temp)
                if not is_segmented_stream and not is_yt and source_ext:
                    final_file_path = os.path.join(dest_folder, f"{clean_name_check}{source_ext}")

                with self._final_name_lock:
                    if os.path.exists(final_file_path):
                        if file_conflict_policy == "skip":
                            if self._skip_existing_output(task_id, final_file_path, file_conflict_policy, is_yt):
                                try:
                                    os.remove(source_temp)
                                except OSError:
                                    pass
                                return True
                            raise FileExistsError(
                                f"Ya existe una ruta de destino que no es un archivo: {final_file_path}"
                            )
                        elif file_conflict_policy == "rename":
                            base_root, ext_part = os.path.splitext(final_file_path)
                            counter = 1
                            while os.path.exists(f"{base_root} ({counter}){ext_part}"):
                                counter += 1
                            final_file_path = f"{base_root} ({counter}){ext_part}"
                        else:
                            for _ in range(5):
                                try:
                                    os.chmod(final_file_path, stat.S_IWRITE)
                                    os.remove(final_file_path)
                                    break
                                except Exception:
                                    time.sleep(0.2)
                            if os.path.exists(final_file_path):
                                base_root, ext_part = os.path.splitext(final_file_path)
                                final_file_path = f"{base_root}_{int(time.time())}{ext_part}"

                    if os.path.exists(source_temp):
                        try:
                            shutil.move(source_temp, final_file_path)
                        except Exception:
                            try:
                                shutil.copy2(source_temp, final_file_path)
                                os.remove(source_temp)
                            except Exception as move_err:
                                print(f"[Core] Error final moviendo archivo: {move_err}")

            elif not is_yt:
                raise DownloadFailure(NOT_A_VIDEO, "El servidor no ha entregado ningún vídeo.")

            real_file_bytes = 0
            if os.path.exists(final_file_path):
                real_file_bytes = os.path.getsize(final_file_path)
                if not yt_label and not (is_yt and is_audio):
                    # Manda lo que mide el archivo, no lo que anunciaba la web
                    final_res_label = self._read_file_resolution(final_file_path) or final_res_label

            print("\n=======================================================")
            print(f"[Core Telemetría] {title}")
            print(f"   -> Archivo generado: {os.path.basename(final_file_path)}")
            print(f"   -> Resolución Real: {final_res_label or 'desconocida'}")
            elapsed_seconds = max(time.monotonic() - transfer_started_at, 0.001)
            average_speed_mb = (real_file_bytes / (1024 * 1024)) / elapsed_seconds
            elapsed_label = f"{int(elapsed_seconds // 60):02d}:{elapsed_seconds % 60:05.2f}"
            print(f"   -> Tamaño final: {round(real_file_bytes / 1024 / 1024, 2)} MB")
            print(f"   -> Tiempo total: {elapsed_label} | Media efectiva: {average_speed_mb:.2f} MB/s")
            print("=======================================================\n")

            if self.bridge and self.bridge._window:
                self._show_real_file_info(self.bridge._window, task_id, real_file_bytes, final_res_label)

            min_size_threshold = 20 * 1024 if is_yt else 1 * 1024 * 1024
            if real_file_bytes < min_size_threshold:
                record_download_event("failed", {
                    "protocol": profile.protocol,
                    "host": diagnostic_host,
                    "host_class": profile.host_class,
                    "error_type": "InvalidStreamSize",
                    "size_bytes": real_file_bytes,
                    "peak_active_fragments": self.fragment_limiter.snapshot()["peak_active_fragments"],
                })
                print(f"[Core] ADVERTENCIA: Archivo demasiado pequeño ({real_file_bytes} bytes).")
                try:
                    if os.path.exists(final_file_path):
                        os.remove(final_file_path)
                except Exception:
                    pass
                if is_yt:
                    self._youtube_event("onYouTubeProgress", {
                        "id": task_id, "state": "error", "message": "YouTube ha entregado un archivo vacío.",
                    })
                elif self.bridge and self.bridge._window:
                    self.bridge._window.evaluate_js(
                        f"window.updateDownloadProgress && window.updateDownloadProgress('{task_id}', 0, 'Fallo', 'Stream inválido');"
                    )
                return False

            record_download_event("completed", {
                "protocol": profile.protocol,
                "host": diagnostic_host,
                "host_class": profile.host_class,
                "fragment_workers": threads_count if profile.protocol in {"hls", "dash", "youtube"} else None,
                "aria2_connections": configured_aria_conns,
                "simultaneous_downloads": active_downloads,
                "peak_active_fragments": self.fragment_limiter.snapshot()["peak_active_fragments"],
                "size_bytes": real_file_bytes,
                "duration_seconds": round(elapsed_seconds, 2),
                "average_speed_mib_s": round(average_speed_mb, 2),
                "resolution": final_res_label,
                "recovered": recovered_transfer,
            })

            if self.bridge and hasattr(self.bridge, 'db') and self.bridge.db:
                rec_mode = "youtube" if is_yt else config.get("active_mode", "anime")
                rec_res = "MP3" if (is_yt and is_audio) else (final_res_label or "")
                self.bridge.db.log_download(
                    title=os.path.splitext(os.path.basename(final_file_path))[0],
                    mode=rec_mode,
                    resolution=rec_res,
                    size_bytes=real_file_bytes,
                    file_path=os.path.abspath(final_file_path),
                    source_url=url
                )

            if is_yt:
                self._youtube_event("onYouTubeProgress", {
                    "id": task_id, "state": "done", "percent": 100, "bytes": real_file_bytes,
                    "label": "MP3" if is_audio else (final_res_label or ""),
                    "path": os.path.abspath(final_file_path),
                })
            elif self.bridge and self.bridge._window:
                self.bridge._window.evaluate_js(
                    f"window.updateRealSizeOnly && window.updateRealSizeOnly('{task_id}', {real_file_bytes});"
                )
                self.bridge._window.evaluate_js(
                    f"window.updateDownloadProgress && window.updateDownloadProgress('{task_id}', 100, '0 KB/s', 'Completado');"
                )
            return True

        except Exception as e:
            if "TASK_CANCELLED_BY_USER" in str(e):
                record_download_event("cancelled", {
                    "protocol": profile.protocol,
                    "host": diagnostic_host,
                    "host_class": profile.host_class,
                    "duration_seconds": round(max(time.monotonic() - transfer_started_at, 0), 2),
                    "peak_active_fragments": self.fragment_limiter.snapshot()["peak_active_fragments"],
                })
                print(f"[Core] Descarga cancelada: {title}")
                if is_yt:
                    self._youtube_event("onYouTubeProgress", {"id": task_id, "state": "cancelled"})
                elif self.bridge and self.bridge._window:
                    self.bridge._window.evaluate_js(
                        f"window.updateDownloadProgress && window.updateDownloadProgress('{task_id}', 0, 'Cancelado', 'Cancelado');"
                    )
                self._force_remove_temp_dir(task_temp_dir)
            elif trial and not trial.is_last and failure_reason(e) != NO_SPACE:
                trial.reason = failure_reason(e)
                record_download_event("changed", {
                    "protocol": profile.protocol, "host": diagnostic_host, "host_class": profile.host_class,
                    "duration_seconds": round(max(time.monotonic() - transfer_started_at, 0), 2), "reason": trial.reason,
                })
                return TRY_NEXT
            else:
                record_download_event("failed", {
                    "protocol": profile.protocol,
                    "host": diagnostic_host,
                    "host_class": profile.host_class,
                    "duration_seconds": round(max(time.monotonic() - transfer_started_at, 0), 2),
                    "error_type": type(e).__name__,
                    "reason": failure_reason(e),
                    "peak_active_fragments": self.fragment_limiter.snapshot()["peak_active_fragments"],
                })
                import traceback
                print(f"[Core] Error descargando {title}:")
                traceback.print_exc()
                with self.lock:
                    self.cancelled_tasks.discard(task_id)
                if is_yt:
                    readable = isinstance(e, (YouTubeError, YouTubeMediaError))
                    self._youtube_event("onYouTubeProgress", {
                        "id": task_id, "state": "error",
                        "message": str(e) if readable else friendly_error(e),
                    })
                else:
                    self._show_task_state(task_id, 0, 'Error', 'Error', failure_reason(e))
            return False
        finally:
            self._force_remove_temp_dir(task_temp_dir)
            # Si toca otro reproductor la tarea sigue viva: una cancelación que llegue ahora cuenta
            if not (trial and trial.reason):
                with self.lock:
                    self.cancelled_tasks.discard(task_id)
                    getattr(self, "active_task_ids", set()).discard(task_id)
                self.fragment_limiter.clear_cancelled(task_id)
            progress_attr = f"_p_{task_id}"
            if hasattr(self, progress_attr):
                try:
                    delattr(self, progress_attr)
                except AttributeError:
                    pass