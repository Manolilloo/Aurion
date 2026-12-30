import os
import sys
import json
from datetime import date
import re
import time
import threading
import ssl
import shutil
import socket
import urllib.error
import urllib.request
import urllib.parse
import tempfile
import subprocess
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from PIL import Image
import io
import webview
from .downloader import AurionDownloader
from .database import AurionDatabase
from .library import VIDEO_EXTENSIONS, scan_library
from .openings import fetch_audio_chunk, fetch_openings
from .palette import cover_palette
from .paths import get_app_data_dir, get_app_data_file
from .validation import (
    browser_language,
    browser_user_agent,
    is_allowed_local_api_origin,
    is_http_url,
    is_safe_task_id,
    is_trusted_extension_origin,
    sanitize_path_component,
    is_trusted_youtube_url,
)
from .mirrors import known_players, names_of
from .stream_links import may_be_video
from .updater import Updater, parse_version
from .secure_storage import write_protected_file
from .anime_catalog import AnimeCatalog
from .episode_places import LIKELY, MAX_EPISODES, chosen_entries, entry_of_page, likeness, names_of as entry_names, place, place_from, place_in_show, read_layout, show_of_page
from .outside import launch, open_path, show_in_folder
from .presence import Presence
from .season_guide import MIN_EPISODES
from .anime_discover import AnimeDiscover
from .tray import Tray
from .youtube_catalog import YouTubeError, list_id_from, video_id_from
from .window_frame import Companion, WindowMover, apply_zoom, bring_to_front, drag_path_out, flash_taskbar, follow_mouse_resize, save_memory

APP_VERSION = "2.13.12"
SECTIONS = ("anime", "youtube")
_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_LEGACY_CONFIG_FILE = os.path.join(_PROJECT_ROOT, "config.json")
CONFIG_FILE = get_app_data_file("config.json", legacy_path=_LEGACY_CONFIG_FILE)


class AurionHTTPHandler(BaseHTTPRequestHandler):
    """API local para la extensión Chromium, limitada a peticiones de la extensión."""

    MAX_BODY_BYTES = 512 * 1024
    ALLOWED_HOSTS = {"127.0.0.1:6800", "localhost:6800"}
    EXTENSION_ONLY = {"/api/hello", "/api/open_youtube", "/api/seasons", "/api/sync_cookies", "/api/clear_cookies"}
    FOR_THE_WINDOW = {"/api/enqueue", "/api/open_youtube"}
    MAX_DISCARD_BYTES = 8 * 1024 * 1024
    MAX_DISCARD_SECONDS = 2

    def setup(self):
        super().setup()
        self.connection.settimeout(5)
        self._body_consumed = False

    def finish(self):
        super().finish()
        self._discard_unread_body()

    def _discard_unread_body(self):
        """Vacía el cuerpo de una petición rechazada, ya respondida.

        Si se cierra un socket con datos sin leer, Windows corta la conexión en seco y
        el cliente puede perder la respuesta. Tamaño y tiempo van acotados.
        """
        headers = getattr(self, "headers", None)
        if self._body_consumed or headers is None:
            return
        if headers.get("Content-Length", "0").strip() == "0" and "Transfer-Encoding" not in headers:
            return
        deadline = time.monotonic() + self.MAX_DISCARD_SECONDS
        remaining = self.MAX_DISCARD_BYTES
        try:
            self.connection.shutdown(socket.SHUT_WR)
            while remaining > 0:
                time_left = deadline - time.monotonic()
                if time_left <= 0:
                    break
                self.connection.settimeout(time_left)
                chunk = self.connection.recv(65536)
                if not chunk:
                    break
                remaining -= len(chunk)
        except OSError:
            pass

    def log_message(self, format, *args):
        pass

    def _send_json(self, status, payload, allow_origin=None):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if allow_origin:
            self.send_header("Access-Control-Allow-Origin", allow_origin)
            self.send_header("Vary", "Origin")
        try:
            self.end_headers()
            self.wfile.write(body)
        except ConnectionError:
            pass

    def _trusted_request_origin(self):
        origin = self.headers.get("Origin", "")
        host = self.headers.get("Host", "").lower()
        if not is_allowed_local_api_origin(origin):
            self._send_json(403, {"status": "error", "message": "Origen no autorizado"})
            return None
        if host not in self.ALLOWED_HOSTS:
            self._send_json(403, {"status": "error", "message": "Host no autorizado"}, origin)
            return None
        return origin

    def do_OPTIONS(self):
        origin = self._trusted_request_origin()
        if not origin:
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Vary", "Origin")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _read_json_body(self, origin):
        if self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower() != "application/json":
            self._send_json(415, {"status": "error", "message": "Se requiere application/json"}, origin)
            return None
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except (TypeError, ValueError):
            self._send_json(400, {"status": "error", "message": "Content-Length inválido"}, origin)
            return None
        if content_length <= 0:
            self._send_json(400, {"status": "error", "message": "Cuerpo vacío"}, origin)
            return None
        if content_length > self.MAX_BODY_BYTES:
            self._send_json(413, {"status": "error", "message": "Solicitud demasiado grande"}, origin)
            return None
        body = self.rfile.read(content_length)
        if len(body) != content_length:
            self._send_json(400, {"status": "error", "message": "Cuerpo incompleto"}, origin)
            return None
        self._body_consumed = True
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"status": "error", "message": "JSON inválido"}, origin)
            return None
        return payload

    def do_POST(self):
        origin = self._trusted_request_origin()
        if not origin:
            return
        if self.path not in {"/api/enqueue", *self.EXTENSION_ONLY}:
            self._send_json(404, {"status": "error"}, origin)
            return

        # Las páginas de los portales multimedia únicamente necesitan /api/enqueue.
        if self.path in self.EXTENSION_ONLY and not is_trusted_extension_origin(origin):
            self._send_json(403, {"status": "error", "message": "Operación reservada a la extensión"}, origin)
            return

        data = self._read_json_body(origin)
        if data is None:
            return
        if not isinstance(data, dict):
            self._send_json(400, {"status": "error", "message": "Se esperaba un objeto JSON"}, origin)
            return

        # Recién abierto, la ventana aún no sabe recibir enlaces: la extensión insiste hasta que sí.
        if self.path in self.FOR_THE_WINDOW:
            bridge = getattr(self.server, "bridge_instance", None)
            if bridge and not bridge.can_receive_links():
                self._send_json(503, {"status": "starting"}, origin)
                return

        if self.path == "/api/enqueue":
            bridge = getattr(self.server, "bridge_instance", None)
            if not data.get("accept_language") and self.headers.get("Accept-Language"):
                data["accept_language"] = self.headers["Accept-Language"]
            if not bridge or not bridge.on_extension_link(data, self.headers.get("User-Agent")):
                self._send_json(400, {"status": "error", "message": "Transmisión inválida o aplicación no preparada"}, origin)
                return
            self._send_json(200, {"status": "ok"}, origin)
            return

        if self.path == "/api/hello":
            bridge = getattr(self.server, "bridge_instance", None)
            if not bridge or not bridge.on_extension_hello(data):
                self._send_json(400, {"status": "error", "message": "Saludo inválido"}, origin)
                return
            self._send_json(200, {"status": "ok", "extension_version": bridge.bundled_extension_version()}, origin)
            return

        if self.path == "/api/seasons":
            bridge = getattr(self.server, "bridge_instance", None)
            guide = bridge.guide_page(data) if bridge else None
            self._send_json(200, {"status": "ok" if guide else "unknown", **(guide or {})}, origin)
            return

        if self.path == "/api/open_youtube":
            bridge = getattr(self.server, "bridge_instance", None)
            if not bridge or not bridge.on_open_youtube(data):
                self._send_json(400, {"status": "error", "message": "Enlace de YouTube inválido"}, origin)
                return
            self._send_json(200, {"status": "ok"}, origin)
            return

        if self.path == "/api/clear_cookies":
            try:
                appdata_dir = get_app_data_dir()
                for filename in (".yt_session.dpapi", ".yt_session.dpapi.tmp", ".yt_session.dat", ".yt_session.dat.tmp"):
                    try:
                        os.remove(os.path.join(appdata_dir, filename))
                    except FileNotFoundError:
                        pass
                self._send_json(200, {"status": "cleared"}, origin)
            except OSError:
                self._send_json(500, {"status": "error", "message": "No se pudo borrar la sesión local"}, origin)
            return

        raw_cookies = data.get("cookies_netscape", "")
        if (
            not isinstance(raw_cookies, str)
            or len(raw_cookies.encode("utf-8")) > self.MAX_BODY_BYTES - 1024
            or not raw_cookies.startswith("# Netscape HTTP Cookie File")
        ):
            self._send_json(400, {"status": "error", "message": "Archivo de cookies inválido"}, origin)
            return

        try:
            appdata_dir = get_app_data_dir()
            os.makedirs(appdata_dir, exist_ok=True)
            cookie_file = os.path.join(appdata_dir, ".yt_session.dpapi")
            write_protected_file(cookie_file, raw_cookies.encode("utf-8"))
            if sys.platform == "win32":
                try:
                    import ctypes
                    ctypes.windll.kernel32.SetFileAttributesW(str(cookie_file), 2)
                except OSError:
                    pass
            self._send_json(200, {"status": "synced"}, origin)
        except OSError:
            self._send_json(500, {"status": "error", "message": "No se pudieron guardar las cookies"}, origin)


class AurionBridge:
    def __init__(self):
        self._config_lock = threading.RLock()
        self.config = self.load_config()
        if not os.path.exists(CONFIG_FILE):
            self.save_config({})  # deja apuntada la versión con la que se empezó
        self._window = None
        self._httpd = None
        self._httpd_thread = None
        self._is_maximized = False
        self._is_minimized = False
        self._catalog = AnimeCatalog()
        self._discover = AnimeDiscover(get_app_data_file("anime_discover.json"))
        self._mover = WindowMover()
        self._companion = Companion()
        self._opened_at = time.monotonic()
        self._is_interface_ready = False
        self._came_from_browser = False
        self._extension_links = {}  # navegadores cuya extensión ha saludado en esta sesión
        self.db = AurionDatabase()
        self.downloader = AurionDownloader(self)
        self._starts_maximized = False
        self.tray = Tray(
            os.path.join(_PROJECT_ROOT, "assets", "icon.ico"),
            on_exit=lambda: threading.Thread(target=self.close_app, daemon=True).start(),
            on_show=lambda: self._on_minimized(False),
        )
        self._asked_about = set()   # avisos de Discord ya dados en esta sesión
        self.presence = Presence(
            self.db, self._catalog, folder=self._anime_folder, answer=self._discord_answer, notify=self._on_presence,
            picture=self._discord_picture,
        )
        self.updater = Updater(
            APP_VERSION,
            os.path.join(get_app_data_dir(), "update_state.json"),
            notify=self._notify_update,
            is_busy=self.get_engine_running_state,
            is_enabled=lambda: self.config.get("settings", {}).get("check_updates", True) is not False,
        )
        self.start_internal_server()

    def set_window(self, window):
        self._window = window
        # Windows también maximiza y restaura por su cuenta (Win+flechas, barra de tareas)
        window.events.maximized += lambda: self._on_window_state(True)
        window.events.restored += lambda: self._on_window_state(False)
        window.events.minimized += lambda: self._on_minimized(True)
        window.events.restored += lambda: self._on_minimized(False)
        window.events.maximized += lambda: self._on_minimized(False)

    def _on_minimized(self, is_minimized):
        if self._is_minimized != is_minimized:
            self._is_minimized = is_minimized
            save_memory(self._window, is_minimized)

    def trim_memory(self):
        """Limpieza breve mientras nadie usa la ventana; la llama la interfaz."""
        if not self._window or self._is_minimized:
            return False
        done = save_memory(self._window, True)
        time.sleep(1.2)
        if not self._is_minimized:
            save_memory(self._window, False)
        return done

    def _on_window_state(self, is_maximized):
        if self._is_maximized == is_maximized:
            return
        self._is_maximized = is_maximized
        if sys.platform == 'win32':
            self._set_window_movable(not is_maximized)
        apply_zoom(self._window, is_maximized)
        self._window.evaluate_js(
            f"window.onWindowStateChanged && window.onWindowStateChanged({json.dumps(is_maximized)});"
        )

    def start_internal_server(self):
        """Inicia la API local, enlazada exclusivamente a loopback."""
        def run_server():
            httpd = None
            try:
                httpd = ThreadingHTTPServer(("127.0.0.1", 6800), AurionHTTPHandler)
                httpd.daemon_threads = True
                httpd.bridge_instance = self
                self._httpd = httpd
                print("[Core] Servidor receptor Aurion escuchando en http://127.0.0.1:6800")
                httpd.serve_forever(poll_interval=0.5)
            except OSError as exc:
                print(f"[Core] No se pudo iniciar el servidor local en 6800: {exc}")
            finally:
                if httpd:
                    httpd.server_close()
                self._httpd = None

        self._httpd_thread = threading.Thread(
            target=run_server,
            name="Aurion-HTTP",
            daemon=True
        )
        self._httpd_thread.start()

    def stop_internal_server(self):
        """Detiene el servidor local y espera a que libere el puerto."""
        httpd = self._httpd
        if not httpd:
            return False
        try:
            httpd.shutdown()
            thread = self._httpd_thread
            if thread and thread is not threading.current_thread():
                thread.join(timeout=3)
            return True
        except Exception as exc:
            print(f"[Core] Error cerrando el servidor local: {exc}")
            return False

    def on_extension_link(self, data, user_agent=None):
        """Valida y envía una transmisión de la extensión al frontend."""
        if not isinstance(data, dict):
            return False

        # Sin dirección de vídeo no hay nada que bajar: la de la página no la sustituye
        stream_url = data.get("stream_url")
        page_url = data.get("page_url") or stream_url
        if not is_http_url(stream_url) or not is_http_url(page_url) or not may_be_video(stream_url):
            return False
        player_url = data.get("player_url")

        page_title = data.get("page_title")
        if not isinstance(page_title, str):
            page_title = ""
        page_title = page_title.strip()[:500]

        try:
            active_anime = self.config.get("anime", {}).get("active_title", "")
        except (AttributeError, TypeError):
            active_anime = ""
        if not isinstance(active_anime, str):
            active_anime = ""
        is_suspicious_hash = bool(re.fullmatch(r"[a-zA-Z0-9_-]{6,25}", page_title))
        if (not page_title or is_suspicious_hash) and active_anime:
            page_title = active_anime[:500]

        resolution = data.get("resolution", "Auto")
        if not isinstance(resolution, str):
            resolution = "Auto"
        resolution = resolution[:30]

        stream_protocol = str(data.get("protocol") or "http").lower()
        if stream_protocol not in {"http", "hls", "dash"}:
            stream_protocol = "http"

        try:
            size_bytes = max(0, min(int(data.get("bytes") or 0), 2**63 - 1))
        except (TypeError, ValueError, OverflowError):
            size_bytes = 0

        web_url = str(data.get("web_url") or "")[:8192]
        safe_data = {
            "page_title": page_title,
            "page_url": page_url,
            "stream_url": stream_url,
            "protocol": stream_protocol,
            "resolution": resolution,
            "bytes": size_bytes,
            "user_agent": browser_user_agent(user_agent),
            "accept_language": browser_language(data.get("accept_language")),
            "player_url": player_url if is_http_url(player_url) else "",
            "best_quality": data.get("best_quality") is True,
            "audio": re.sub(r"[^\w ()-]", "", str(data.get("audio") or ""))[:30],
            "mirrors": known_players(data.get("players"), 2 if data.get("best_quality") is True else 1),
            "series": self._web_series(data.get("series")),
            "web_url": web_url if is_http_url(web_url) else "",
            "by_hand": data.get("by_hand") is True,     # también está en Filemoon, que pide un clic del usuario
        }
        safe_data["sources"] = names_of({
            "url": stream_url, "pageUrl": page_url, "playerUrl": safe_data["player_url"], "mirrors": safe_data["mirrors"],
            "best": safe_data["best_quality"],
        })
        if not self._window:
            return False
        try:
            self._window.evaluate_js(
                f"window.onLinkReceived && window.onLinkReceived({json.dumps(safe_data)});"
            )
            return True
        except Exception as exc:
            print(f"[Core] No se pudo entregar el enlace al frontend: {exc}")
            return False


    @staticmethod
    def _web_series(value):
        """La serie de la que sale un episodio, según la web: {title, season, episode, layout}, o None."""
        if not isinstance(value, dict) or not isinstance(value.get("title"), str):
            return None
        title = " ".join(value["title"].split())[:200]
        layout = read_layout(value.get("layout"))
        season, episode = value.get("season"), value.get("episode")
        if len(title) < 2 or type(season) is not int or type(episode) is not int:
            return None
        if not any(known == season and first <= episode <= last for known, first, last in layout):
            return None
        return {
            "title": title, "season": season, "episode": episode,
            "layout": [{"season": known, "first": first, "last": last} for known, first, last in layout],
        }

    def _get_default_config(self):
        return {
            "app_version": APP_VERSION,
            "active_mode": "anime",
            "anime": {
                "dir": "",
                "season": 1,
                "start_ep": 1,
                "save_cover": True,
                "open_folder": True,
                "res": "max",
                "fmt": "mkv",
                "threads": "16",
                "simul": "8",
                "active_title": "",
                "active_tags": "",
                "active_bg": "",
                "accent1": "#ffd60a",
                "accent2": "#ffb703"
            },
            "youtube": {
                "dir": "",
                "format": "video",
                "res": "1080",
                "open_folder": True
            },
            "settings": {
                "sound_effects": True,
                "perf_mode": False,
                "check_updates": True,
                "notify_sound": True,
                "accent_theme": "dynamic",
                "glow_intensity": "normal",
                "speed_limit": "0",
                "file_conflict": "rename",
                "aria_connections": "16",
                "tray_on_minimize": True,
                "discord_presence": None,   # aún no se le ha preguntado
                "discord_picture": "both",
                "sections_order": list(SECTIONS),
                "sections_visibility": dict.fromkeys(SECTIONS, True)
            }
        }

    def load_config(self):
        default_config = self._get_default_config()
        if os.path.exists(CONFIG_FILE):
            try:
                with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    for k, v in data.items():
                        if isinstance(v, dict) and k in default_config and isinstance(default_config[k], dict):
                            default_config[k].update(v)
                        else:
                            default_config[k] = v
                    self._tidy_config(default_config)
                    # Quien viene de una versión sin novedades tiene por ver todo lo posterior a ella
                    default_config.setdefault("news_seen", data.get("app_version") or APP_VERSION)
                    default_config["app_version"] = APP_VERSION
                    return default_config
            except Exception:
                pass
        default_config["news_seen"] = APP_VERSION  # recién instalado: no hay nada que contar
        return default_config

    @staticmethod
    def _tidy_config(config):
        """Deja solo las secciones que existen y traduce los ajustes retirados."""
        if not isinstance(config.get("settings"), dict):
            config["settings"] = {}
        settings = config["settings"]
        order, shown = settings.get("sections_order"), settings.get("sections_visibility")
        order = [name for name in order if name in SECTIONS] if isinstance(order, list) else []
        settings["sections_order"] = list(dict.fromkeys([*order, *SECTIONS]))
        shown = shown if isinstance(shown, dict) else {}
        visible = {name: shown.get(name, True) is not False for name in SECTIONS}
        if not any(visible.values()):
            visible["anime"] = True
        settings["sections_visibility"] = visible
        if not visible.get(config.get("active_mode")):
            config["active_mode"] = next(name for name in settings["sections_order"] if visible[name])

        # «No hacer nada al terminar» mandaba sobre las dos secciones; ahora cada una tiene lo suyo
        if settings.pop("finish_action", None) == "none":
            for name in SECTIONS:
                if isinstance(config.get(name), dict):
                    config[name]["open_folder"] = False
        for retired in ("spinning_cover", "spin_speed"):
            settings.pop(retired, None)

    def save_config(self, new_data):
        """Fusiona y guarda la configuración sin escrituras concurrentes ni JSON parcial."""
        if not isinstance(new_data, dict):
            return False

        temp_path = CONFIG_FILE + ".tmp"
        with self._config_lock:
            for key, value in new_data.items():
                if key == "settings" and isinstance(value, dict):
                    if not isinstance(self.config.get("settings"), dict):
                        self.config["settings"] = {}
                    self.config["settings"].update(value)
                elif isinstance(value, dict) and isinstance(self.config.get(key), dict):
                    self.config[key].update(value)
                else:
                    self.config[key] = value

            self.config["app_version"] = APP_VERSION
            try:
                os.makedirs(os.path.dirname(CONFIG_FILE), exist_ok=True)
                with open(temp_path, "w", encoding="utf-8", newline="\n") as config_file:
                    json.dump(self.config, config_file, indent=2, ensure_ascii=False)
                    config_file.write("\n")
                    config_file.flush()
                    os.fsync(config_file.fileno())
                os.replace(temp_path, CONFIG_FILE)
                return True
            except (OSError, TypeError, ValueError) as exc:
                try:
                    if os.path.exists(temp_path):
                        os.remove(temp_path)
                except OSError:
                    pass
                print(f"[Core] Error guardando config.json: {exc}")
                return False

    def get_initial_state(self):
        self.config["app_version"] = APP_VERSION
        return self.config

    def toggle_mode(self, mode):
        self.config["active_mode"] = mode
        self.save_config(self.config)
        return True

    def open_external_browser(self, url):
        """Abre únicamente URLs HTTP(S) explícitas en el navegador externo."""
        if not is_http_url(url):
            return False
        import webbrowser
        threading.Thread(target=lambda: webbrowser.open(url), name="Aurion-Open-Browser", daemon=True).start()
        return True

    def select_folder(self, current_path=""):
        if not self._window:
            return current_path
        folder = self._window.create_file_dialog(
            webview.FOLDER_DIALOG,
            directory=current_path if (current_path and os.path.exists(current_path)) else os.path.expanduser("~")
        )
        if folder and len(folder) > 0:
            return folder[0]
        return current_path

    def get_disk_space(self, target_path):
        try:
            if target_path and os.path.exists(target_path):
                path = target_path
            elif target_path and os.path.splitdrive(target_path)[0]:
                path = os.path.splitdrive(target_path)[0] + "\\"
            else:
                path = os.path.expanduser("~")

            if not os.path.exists(path):
                path = os.path.abspath(os.sep)

            total, used, free = shutil.disk_usage(path)
            gb_total = round(total / (1024 ** 3), 1)
            gb_free = round(free / (1024 ** 3), 1)
            percent_used = round((used / total) * 100, 1)

            return {
                "drive": os.path.splitdrive(path)[0] or "Unidad",
                "total_gb": gb_total,
                "free_gb": gb_free,
                "percent_used": percent_used
            }
        except Exception:
            return {"drive": "N/A", "total_gb": 0, "free_gb": 0, "percent_used": 0}

    def clear_temp_cache(self):
        """Limpia archivos temporales de descarga residuales y devuelve los MB liberados."""
        total_freed = 0
        try:
            temp_dir = tempfile.gettempdir()
            for f in os.listdir(temp_dir):
                if f.startswith("aurion_"):
                    full_p = os.path.join(temp_dir, f)
                    try:
                        if os.path.isfile(full_p):
                            total_freed += os.path.getsize(full_p)
                            os.remove(full_p)
                        elif os.path.isdir(full_p):
                            total_freed += sum(
                                os.path.getsize(os.path.join(dirpath, filename))
                                for dirpath, _, filenames in os.walk(full_p)
                                for filename in filenames
                            )
                            shutil.rmtree(full_p, ignore_errors=True)
                    except Exception:
                        pass
            if self.downloader:
                # La limpieza desde ajustes nunca debe borrar temporales de descargas activas.
                self.downloader._cleanup_orphaned_temp_dirs()
        except Exception as e:
            print(f"[Core] Error limpiando temporales: {e}")

        return round(total_freed / (1024 * 1024), 1)

    def check_binaries_status(self):
        """Comprueba si aria2c y ffmpeg están disponibles a través del motor."""
        return {
            "aria2": bool(self.downloader and self.downloader.has_aria2),
            "ffmpeg": bool(self.downloader and self.downloader.has_ffmpeg),
            "receiver": self._httpd is not None
        }

    def open_section_folder(self, section):
        """Abre en Windows la carpeta donde guarda una sección."""
        if section not in SECTIONS or not isinstance(self.config.get(section), dict):
            return False
        folder = str(self.config[section].get("dir") or "").strip()
        if not folder or not os.path.isdir(folder):
            return False
        open_path(os.path.normpath(folder))
        return True

    def _read_limited_response(self, response, max_bytes=4 * 1024 * 1024):
        """Read a bounded response and reject redirects to non-public URL targets."""
        final_url = response.geturl() if hasattr(response, "geturl") else ""
        if final_url and not is_http_url(final_url):
            raise ValueError("El servidor redirigió a una URL no permitida.")
        content_length = response.headers.get("Content-Length") if getattr(response, "headers", None) else None
        if content_length:
            try:
                declared_size = int(content_length)
            except (TypeError, ValueError):
                declared_size = 0
            if declared_size > max_bytes:
                raise ValueError("La respuesta supera el tamaño máximo permitido.")
        data = response.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise ValueError("La respuesta supera el tamaño máximo permitido.")
        return data

    def get_dominant_colors(self, image_url):
        if not is_http_url(image_url):
            return None
        try:
            ctx = ssl.create_default_context()
            headers = {'User-Agent': 'Mozilla/5.0'}
            req = urllib.request.Request(image_url, headers=headers)
            with urllib.request.urlopen(req, context=ctx, timeout=5) as resp:
                data = self._read_limited_response(resp, max_bytes=8 * 1024 * 1024)
                img = Image.open(io.BytesIO(data)).convert('RGB')
                img = img.resize((60, 60))
                colors = img.getcolors(maxcolors=3600)
                if not colors:
                    return None

                def color_vibrance(rgb):
                    r, g, b = rgb
                    max_c = max(r, g, b)
                    min_c = min(r, g, b)
                    saturation = (max_c - min_c) / max_c if max_c > 0 else 0
                    brightness = max_c / 255.0
                    if brightness < 0.15 or (brightness > 0.85 and saturation < 0.15):
                        return -1
                    return saturation * brightness

                valid_colors = []
                for count, rgb in colors:
                    score = color_vibrance(rgb)
                    if score > 0:
                        valid_colors.append((score * (count ** 0.5), rgb))

                valid_colors.sort(key=lambda x: x[0], reverse=True)

                if len(valid_colors) >= 2:
                    c1_rgb = valid_colors[0][1]
                    c2_rgb = valid_colors[1][1]
                    for _, rgb in valid_colors[1:]:
                        diff = abs(rgb[0] - c1_rgb[0]) + abs(rgb[1] - c1_rgb[1]) + abs(rgb[2] - c1_rgb[2])
                        if diff > 80:
                            c2_rgb = rgb
                            break
                    c1 = f"rgb({c1_rgb[0]}, {c1_rgb[1]}, {c1_rgb[2]})"
                    c2 = f"rgb({c2_rgb[0]}, {c2_rgb[1]}, {c2_rgb[2]})"
                    return {"accent1": c1, "accent2": c2}
                elif len(valid_colors) == 1:
                    c1_rgb = valid_colors[0][1]
                    c1 = f"rgb({c1_rgb[0]}, {c1_rgb[1]}, {c1_rgb[2]})"
                    return {"accent1": c1, "accent2": "#ff3366"}
        except Exception:
            pass
        return None

    def get_cover_palette(self, image_url):
        """Los dos colores con más presencia en una portada: {'light', 'dark'} o None."""
        if not is_http_url(image_url):
            return None
        try:
            request = urllib.request.Request(image_url, headers={'User-Agent': 'Mozilla/5.0'})
            with urllib.request.urlopen(request, timeout=5) as response:
                return cover_palette(self._read_limited_response(response, max_bytes=8 * 1024 * 1024))
        except Exception:
            return None

    def get_openings(self, anilist_id):
        """Openings y endings de una serie: lista, vacía si no tiene, o None si no se ha podido preguntar."""
        if isinstance(anilist_id, bool) or not isinstance(anilist_id, int) or anilist_id <= 0:
            return []
        try:
            return fetch_openings(anilist_id)
        except Exception as exc:
            print(f"[Openings] {type(exc).__name__}: {exc}")
            return None

    def get_opening_audio(self, url, start):
        try:
            return fetch_audio_chunk(url, start)
        except Exception:
            return None

    def check_sites(self, urls):
        """Indica qué sitios contestan: {url: bool}. Vacío si no hay conexión para saberlo."""
        if not isinstance(urls, list):
            return {}
        targets = list(dict.fromkeys(url for url in urls if is_http_url(url)))[:12]
        if not targets:
            return {}

        def answers(url):
            # Una caída bloquea el sitio en la interfaz: se confirma con una petición normal
            for method in ("HEAD", "GET"):
                request = urllib.request.Request(url, method=method, headers={"User-Agent": "Mozilla/5.0"})
                try:
                    with urllib.request.urlopen(request, timeout=7):
                        return True
                except urllib.error.HTTPError as exc:
                    # Un 403 o un 405 rechaza la comprobación, pero el sitio está en pie
                    if exc.code not in {500, 502, 504} and not 520 <= exc.code <= 530:
                        return True
                except Exception:
                    pass
            return False

        with ThreadPoolExecutor(max_workers=len(targets), thread_name_prefix="Aurion-Sites") as pool:
            status = dict(zip(targets, pool.map(answers, targets)))
        return status if any(status.values()) else {}

    def search_anime(self, query):
        """Animes que coinciden, cada uno con sus temporadas en orden. None si AniList no responde."""
        if not isinstance(query, str) or not 2 <= len(query.strip()) <= 200:
            return []
        try:
            return self._catalog.search(query.strip())
        except Exception as exc:
            print(f"[Catálogo] Falló la búsqueda: {exc}")
            return None

    def get_anime_collection(self, anime_id):
        """Todas las temporadas, películas y OVAs del anime al que pertenece esa entrada."""
        if not isinstance(anime_id, int) or isinstance(anime_id, bool) or anime_id <= 0:
            return None
        try:
            return self._catalog.collection(anime_id)
        except Exception as exc:
            print(f"[Catálogo] No se pudo leer la colección: {exc}")
            return None

    def plan_episodes(self, title, layout, episodes, anime_id=None):
        """
        Reparte los episodios de una web en las temporadas de la serie. `layout`: cómo la corta la web,
        [{season, first, last}]; `episodes`: [[temporada, número]]. Con `anime_id` la serie ya está elegida.
        {entries, places: [[entrega, temporada, episodio] o None], isSure, list: las parecidas}, o None si
        AniList no contesta o no la conoce.
        """
        layout = read_layout(layout)
        is_list = isinstance(episodes, list) and 0 < len(episodes) <= MAX_EPISODES
        if not isinstance(title, str) or not 2 <= len(title.strip()) <= 200 or not layout or not is_list:
            return None
        wanted = [tuple(row) if isinstance(row, list) and len(row) == 2 and all(type(n) is int and 0 <= n <= 9999 for n in row) else (0, 0) for row in episodes]
        is_sure = anime_id is not None
        alike = []
        try:
            if anime_id is None:
                name = title.strip()
                groups = self._groups_named(name)
                scored = [(max(likeness(name, entry_names(entry)) for entry in group["entries"]), group) for group in groups[:8]]
                if not scored:
                    return None
                score, group = max(scored, key=lambda pair: pair[0])     # a igualdad, la primera
                is_sure = score >= LIKELY
                anime_id = group["matches"][0]
                alike = [one["entries"][0] for one in groups]
            elif type(anime_id) is not int or anime_id <= 0:
                return None
            collection = self._catalog.collection(anime_id)
        except Exception as exc:
            print(f"[Catálogo] No se pudieron repartir los episodios: {exc}")
            return None
        if not collection:
            return None
        entries = collection["entries"]
        chosen = next((index for index, entry in enumerate(entries) if entry["id"] == anime_id), 0)
        # Hay webs con una página por temporada: su título dice de cuál es
        show = show_of_page(title, entries, layout)
        at = entry_of_page(title, entries) if len(layout) == 1 and not show else None
        if show:
            places = place_in_show(entries, show, layout, wanted)
        else:
            places = place(entries, layout, wanted) if at is None else place_from(entries, at, layout, wanted)
        is_sure = is_sure or at is not None or show is not None
        if at is None and not show and entries[chosen]["kind"] != "season" and not any(entry["kind"] == "season" for entry in entries):
            places = [(chosen, 1, number) for _season, number in wanted]    # una película o un especial
        return {"entries": entries, "places": places, "isSure": is_sure, "list": alike}

    PAGE_MEMORY_SECONDS = 600
    _pages = {}

    def _groups_named(self, name):
        """Lo que AniList tiene con ese nombre. Se recuerda un rato: abrir varias páginas de una serie no gasta cupo."""
        now = time.monotonic()
        self._pages = {key: value for key, value in self._pages.items() if value[0] > now}
        if name not in self._pages:
            groups = self._catalog.search(name) or self._catalog.search(re.split(r"[:(]", name)[0].strip())
            if not groups:
                return groups
            self._pages[name] = (now + self.PAGE_MEMORY_SECONDS, groups)
        return self._pages[name][1]

    def guide_page(self, data):
        """
        Las temporadas de verdad de la serie que se está viendo en una web, y cuáles marcar.
        {groups: [{label, season}], places: [grupo de cada episodio], marked: [grupos], isChosen}, o None si no se
        sabe. `isChosen`: es la temporada puesta en Aurion; si no, la primera, o la última de una serie en emisión.
        """
        plan = self.plan_episodes(data.get("title"), data.get("layout"), data.get("episodes"))
        if not plan or not plan["isSure"] or not all(plan["places"]):
            return None
        entries, spots = plan["entries"], [index for index, *_ in plan["places"]]
        order = sorted(set(spots))
        groups = [{"label": entries[index].get("label") or "Episodios", "season": entries[index].get("season") or 1} for index in order]
        anime = self.config.get("anime")
        anime = anime if isinstance(anime, dict) else {}
        chosen = chosen_entries(entries, anime.get("active_title"), anime.get("season"))
        marked = [at for at, index in enumerate(order) if index in chosen]
        is_running = entries[order[-1]].get("episodes") is None
        return {
            "groups": groups, "places": [order.index(index) for index in spots],
            "marked": marked or [len(order) - 1 if is_running else 0], "isChosen": bool(marked),
        }

    def get_volumes(self, anime_id, episodes=None):
        """Temporadas de una entrega larga: [{season, first, last}]. Vacía si es una sola o no se sabe."""
        def is_count(value):
            return isinstance(value, int) and not isinstance(value, bool) and value > 0
        if not is_count(anime_id) or not (episodes is None or is_count(episodes)):
            return []
        if episodes is not None and episodes < MIN_EPISODES:
            return []
        return [{key: volume[key] for key in ("season", "first", "last")} for volume in self._catalog.volumes(anime_id, episodes)]

    def get_anime_scenes(self, anime_id, season=1):
        """Fotogramas de los primeros episodios, para las viñetas del tomo: {art, shots}. None si no se conocen."""
        if type(anime_id) is not int or anime_id <= 0:
            return None
        return self._catalog.scenes(anime_id, season if type(season) is int else 1)

    def search_media(self, mode, query):
        """Series de AniList con ese nombre, o None si AniList no ha contestado (sin red o sin cupo)."""
        if mode != "anime" or not isinstance(query, str):
            return []
        query = query.strip()
        if len(query) < 2 or len(query) > 200:
            return []

        clean_q = query.lower()
        if clean_q in ["episodio", "episode", "capitulo", "cap", "video", "anime"]:
            return []

        query = query.strip()
        headers = {'User-Agent': 'Mozilla/5.0'}
        ctx = ssl.create_default_context()

        graphql_query = """
        query ($search: String) {
          Page (page: 1, perPage: 8) {
            media (search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
              id
              title { romaji english native }
              synonyms
              coverImage { extraLarge large color }
              bannerImage
              status
              averageScore
              seasonYear
              episodes
            }
          }
        }
        """

        def _query_anilist(search_term):
            if not search_term or len(search_term.strip()) < 2:
                return []
            payload = json.dumps({'query': graphql_query, 'variables': {'search': search_term.strip()}}).encode('utf-8')
            req_obj = urllib.request.Request(
                'https://graphql.anilist.co',
                data=payload,
                headers={'Content-Type': 'application/json', 'User-Agent': headers['User-Agent']}
            )
            try:
                with urllib.request.urlopen(req_obj, context=ctx, timeout=5) as resp:
                    res = json.loads(self._read_limited_response(resp, max_bytes=2 * 1024 * 1024).decode("utf-8"))
                    return res.get('data', {}).get('Page', {}).get('media', [])
            except Exception:
                return None

        items = _query_anilist(query)

        if items == [] and "season" in query.lower():
            alt_season_query = re.sub(r'season\s*(\d+)', r'\1', query, flags=re.IGNORECASE).strip()
            items = _query_anilist(alt_season_query)

        if items == []:
            words = query.split()
            if len(words) > 2:
                items = _query_anilist(" ".join(words[:3]))

        if items == [] and len(query.split()) >= 2:
            items = _query_anilist(" ".join(query.split()[:2]))

        if items is None:
            return None

        results = []
        for a in items:
            status = 'TERMINADO' if a.get('status') == 'FINISHED' else ('EN EMISIÓN' if a.get('status') == 'RELEASING' else a.get('status'))
            score = f"{a.get('averageScore', 0) / 10:.1f}" if a.get('averageScore') else 'N/A'
            titles = a.get('title', {})
            chosen_title = titles.get('romaji') or titles.get('english') or 'Desconocido'

            cover_data = a.get('coverImage', {})
            high_res_img = cover_data.get('extraLarge') or cover_data.get('large') or ''

            synonyms_list = a.get('synonyms') or []
            results.append({
                'id': a.get('id'),
                'title': chosen_title,
                'alt_title': titles.get('english') or '',
                'synonyms': synonyms_list[:5],
                'image': high_res_img,
                'color': cover_data.get('color'),
                'banner': a.get('bannerImage') or '',
                'year': a.get('seasonYear'),
                'episodes': a.get('episodes'),
                'meta': f"{status} • ★ {score}"
            })
        return results

    def bring_forward(self):
        """Pone Aurion delante: ha llegado un episodio y hay que contestar."""
        return bool(self._window) and (self.tray.show() or bring_to_front(self._window))

    def ask_attention(self):
        """El botón de la barra de tareas parpadea si Aurion está detrás de otra ventana."""
        if self.tray.say("La cola ha terminado", "Algún episodio ha fallado. Pulsa aquí para verlo."):
            return True
        return bool(self._window) and flash_taskbar(self._window)

    def _settings(self):
        settings = self.config.get("settings")
        return settings if isinstance(settings, dict) else {}

    def minimize_window(self):
        """El botón de minimizar de Aurion: junto al reloj o, si se prefiere, en la barra de tareas."""
        if not self._window:
            return
        if not self._hide_by_the_clock():
            self._window.minimize()

    def leave_window(self):
        """La X de Aurion: sigue junto al reloj, y se cierra del todo con «Salir» en su icono o si se prefiere así."""
        if self._window and not self._hide_by_the_clock():
            self.close_app()

    def _hide_by_the_clock(self):
        if self._settings().get("tray_on_minimize", True) is False or not self.tray.hide(self._window):
            return False
        self._on_minimized(True)
        if not self.config.get("tray_exit_told"):
            self.save_config({"tray_exit_told": True})
            self.tray.say("Aurion sigue aquí", "Pulsa el icono para volver. Para cerrarlo del todo: clic derecho y «Salir».")
        return True

    # ---------------------------------------------------------------- Discord
    def _anime_folder(self):
        anime = self.config.get("anime")
        folder = anime.get("dir") if isinstance(anime, dict) else ""
        return folder.strip() if isinstance(folder, str) and folder.strip() else self.downloader._get_fallback_default_dir()

    def _discord_answer(self):
        answer = self._settings().get("discord_presence")
        return answer if isinstance(answer, bool) else None

    def _on_presence(self, state):
        """Lo cuenta a la interfaz y, si hace falta una respuesta y Aurion no está a la vista, avisa una vez."""
        if not self._window:
            return
        self._window.evaluate_js(f"window.onPresence && window.onPresence({json.dumps(state)})")
        playing = state["playing"]
        if not playing or not (state["answer"] is None or playing["status"] in ("confirm", "unknown")):
            return
        about = playing["key"] if state["answer"] else "answer"
        if about not in self._asked_about:
            self._asked_about.add(about)
            self.tray.say(f"¿Estás viendo {playing['title']}?", "Pulsa aquí para enseñarlo en Discord.")

    def get_presence(self):
        return self.presence.state

    def set_presence(self, is_on):
        """Enciende o apaga la tarjeta de Discord."""
        if not isinstance(is_on, bool):
            return False
        saved = self.save_config({"settings": {"discord_presence": is_on}})
        self.presence.refresh()
        return saved

    def _discord_picture(self):
        wanted = self._settings().get("discord_picture")
        return wanted if wanted in ("cover", "scene") else "both"

    def set_presence_picture(self, picture):
        """Qué imagen lleva la tarjeta: la portada (cover), la escena del episodio (scene) o una y otra (both)."""
        if picture not in ("cover", "scene", "both"):
            return False
        saved = self.save_config({"settings": {"discord_picture": picture}})
        self.presence.refresh()
        return saved

    def choose_presence(self, key, anime_id):
        """Qué anime es lo que se está viendo; None para no enseñar esa serie."""
        if not isinstance(key, str) or not 0 < len(key) <= 400 or not (anime_id is None or type(anime_id) is int and anime_id > 0):
            return False
        try:
            return self.presence.choose(key, anime_id)
        except Exception as exc:
            print(f"[Discord] {type(exc).__name__}: {exc}")
            return False

    def toggle_maximize_window(self):
        if not self._window:
            return False

        # El estado y el aspecto del botón cambian cuando la ventana avisa (_on_window_state)
        if self._is_maximized:
            self._window.restore()
        else:
            self._window.maximize()
        return True

    def resize_window(self, edge):
        """Estira la ventana desde un borde (n, s, e, w) o una esquina (ne, nw, se, sw)."""
        if not self._window or self._is_maximized or self._companion.is_on or not isinstance(edge, str):
            return False
        return follow_mouse_resize(self._window, edge)

    def move_window(self):
        """Mueve la ventana con el ratón; soltarla en un borde de la pantalla la encaja."""
        if not self._window:
            return False
        result = self._mover.follow_mouse(self._window, self._is_maximized, can_snap=not self._companion.is_on)
        if result == "max":
            self._window.maximize()
        return bool(result)

    def enter_companion(self, width, height):
        """Deja Aurion en una tarjeta pequeña por encima de todo, para seguir un tutorial en el navegador."""
        sizes = (width, height)
        if not self._window or not all(isinstance(n, (int, float)) and 200 <= n <= 1000 for n in sizes):
            return False
        return self._companion.enter(self._window, width, height)

    def leave_companion(self):
        """Devuelve a Aurion su tamaño y su sitio, delante del navegador."""
        return bool(self._window) and self._companion.leave(self._window)

    def drag_extension_folder(self):
        """Arrastra la carpeta de la extensión desde Aurion. Hay que llamarlo con el botón pulsado."""
        path = os.path.normpath(self._extension_path())
        if not self._window or not os.path.isdir(path):
            return False
        return drag_path_out(self._window, path)

    def _set_window_movable(self, movable=True):
        """Bloquea o desbloquea el movimiento de la ventana a nivel de Windows."""
        try:
            import ctypes
            user32 = ctypes.windll.user32

            hwnd = None
            if hasattr(self._window, 'gui') and hasattr(self._window.gui, 'hwnd'):
                hwnd = self._window.gui.hwnd
            if not hwnd:
                hwnd = user32.FindWindowW(None, 'Aurion')

            if hwnd:
                hmenu = user32.GetSystemMenu(hwnd, False)
                SC_MOVE = 0xF010
                MF_BYCOMMAND = 0x00000000
                MF_DISABLED = 0x00000002
                MF_ENABLED = 0x00000000

                flags = MF_BYCOMMAND | (MF_ENABLED if movable else MF_DISABLED)
                user32.EnableMenuItem(hmenu, SC_MOVE, flags)
        except Exception:
            pass

    def close_app(self):
        """Cierra la aplicación y asegura el borrado de las carpetas temporales activas."""
        try:
            self.stop_internal_server()
            dl = getattr(self, 'downloader', None)
            if dl:
                threading.Thread(target=dl.cleanup_all_temp, daemon=True).start()
        except Exception as e:
            print(f"[Bridge] Error durante el cierre: {e}")

        if self._window:
            self.tray.remove()
            self._window.destroy()

    def cancel_download_task(self, task_id):
        """Notifica al downloader para detener la descarga de esta tarea."""
        self.downloader.cancel_task(task_id)
        return True

    def start_downloads(self, payload):
        if not isinstance(payload, dict):
            return False
        config = payload.get("config")
        tasks = payload.get("tasks")
        if not isinstance(config, dict) or not isinstance(tasks, list) or not tasks:
            return False
        config = dict(config)
        dest_dir = str(config.get("dir") or "").strip()
        if not dest_dir or len(dest_dir) > 1024:
            print("[BRIDGE ERROR] Descarga bloqueada: ruta de destino ausente o inválida.")
            return False

        # Inyectar ajustes globales sin mutar el objeto recibido desde JavaScript.
        user_settings = self.config.get("settings", {})
        if not isinstance(user_settings, dict):
            user_settings = {}
        config["speed_limit"] = str(user_settings.get("speed_limit", "0"))
        config["file_conflict"] = str(user_settings.get("file_conflict", "rename"))
        config["aria_connections"] = str(user_settings.get("aria_connections", "16"))
        config["notify_sound"] = bool(user_settings.get("notify_sound", True))

        print(f"\n[BRIDGE] Iniciando lote de {len(tasks)} tarea(s) -> Destino: {dest_dir}")
        return self.downloader.start_engine(config, tasks)

    def probe_stream_metadata(self, task_id, stream_url, page_url):
        """Sonda asíncrona de metadatos exactos (tamaño en bytes y resolución)."""
        if not is_safe_task_id(task_id) or not is_http_url(stream_url):
            return False
        if not is_http_url(page_url):
            page_url = ""

        def worker():
            size_bytes, res_str = self.downloader.probe_media_info(stream_url, page_url)
            if self._window:
                self._window.evaluate_js(
                    "window.updateTaskMetadata && window.updateTaskMetadata("
                    f"{json.dumps(task_id)}, {int(size_bytes)}, {json.dumps(str(res_str))});"
                )
        threading.Thread(target=worker, daemon=True).start()
        return True

    # ---------------------------------------------------------------- YouTube
    @staticmethod
    def _youtube_answer(work):
        """Los fallos llegan a la interfaz como {'error': mensaje}, nunca como una lista vacía."""
        try:
            return work()
        except YouTubeError as exc:
            return {"error": str(exc)}
        except Exception as exc:
            print(f"[YouTube] {type(exc).__name__}: {exc}")
            return {"error": "YouTube ha cambiado algo y no entiendo su respuesta."}

    @staticmethod
    def _page_bounds(start, count):
        try:
            return max(0, min(int(start), 10000)), max(1, min(int(count), 60))
        except (TypeError, ValueError):
            return 0, 12

    def prepare_youtube(self):
        """Carga yt-dlp por adelantado para que el primer vídeo no espere."""
        def work():
            try:
                from yt_dlp.extractor.youtube import YoutubeIE  # noqa: F401
            except Exception as exc:
                print(f"[YouTube] {exc}")

        threading.Thread(target=work, daemon=True).start()
        return True

    def search_youtube(self, query, search_type="video", start=0, count=12):
        """{'items', 'more'} o {'error'}. Un enlace de vídeo o de lista devuelve {'open', 'id'}."""
        if not isinstance(query, str) or not query.strip() or len(query) > 2048:
            return {"items": [], "more": False}
        query = query.strip()
        if query.startswith(("http://", "https://")) or re.match(r"(?:www\.|m\.)?youtu(?:be\.com|\.be)/", query):
            link = query if "://" in query else "https://" + query
            if not is_trusted_youtube_url(link):
                return {"error": "Ese enlace no es de YouTube."}
            video_id, list_id = video_id_from(link), list_id_from(link) if "list=" in link else None
            if list_id and (not video_id or not list_id.startswith("RD")):
                return {"open": "playlist", "id": list_id}
            if video_id:
                return {"open": "video", "id": video_id}
            return {"open": "channel", "id": link}
        start, count = self._page_bounds(start, count)
        return self._youtube_answer(lambda: self.downloader.youtube.search(query, search_type, start, count))

    def get_video_details(self, video):
        """Ficha del vídeo: calidades que existen, tamaños, fotogramas y datos del canal."""
        video_id = video_id_from(video) if isinstance(video, str) and len(video) <= 2048 else None
        if not video_id:
            return {"error": "Ese enlace no es de un vídeo."}
        return self._youtube_answer(lambda: self.downloader.youtube.details(video_id))

    def get_channel_details(self, channel_url_or_name, start=0, count=24):
        target = str(channel_url_or_name or "").strip()
        if not target or len(target) > 2048:
            return {"error": "Ese enlace no es de un canal."}
        if target.startswith(("http://", "https://")):
            if not is_trusted_youtube_url(target):
                return {"error": "Ese enlace no es de YouTube."}
        else:
            handle = re.sub(r"[^\w\-.]", "", target.lstrip("@"))[:100]
            if not handle:
                return {"error": "Ese enlace no es de un canal."}
            target = "https://www.youtube.com/@" + urllib.parse.quote(handle)
        start, count = self._page_bounds(start, count)
        return self._youtube_answer(lambda: self.downloader.youtube.channel(target, start, count))

    def get_playlist_details(self, playlist_url):
        value = str(playlist_url or "").strip()
        if value.startswith(("http://", "https://")) and not is_trusted_youtube_url(value):
            return {"error": "Ese enlace no es de YouTube."}
        list_id = list_id_from(value) if len(value) <= 2048 else None
        if not list_id:
            return {"error": "Ese enlace no es de una lista."}
        return self._youtube_answer(lambda: self.downloader.youtube.playlist(list_id))

    def get_recent_youtube(self, limit=12):
        """Lo último que se ha bajado de YouTube y sigue en el disco."""
        limit = max(1, min(limit, 40)) if type(limit) is int else 12
        found, seen = [], set()
        for item in self.db.get_history("youtube", "").get("items", []):
            path = item.get("file_path") or ""
            video_id = video_id_from(item.get("source_url"))
            if not video_id or path in seen or not os.path.isfile(path):
                continue
            seen.add(path)
            found.append({
                "id": video_id, "title": item.get("title") or "", "label": item.get("resolution") or "",
                "bytes": item.get("size_bytes") or 0, "path": path, "date": item.get("created_at") or "",
            })
            if len(found) >= limit:
                break
        return found

    def _notify_update(self, state):
        if self._window:
            self._window.evaluate_js(f"window.onUpdateState && window.onUpdateState({json.dumps(state)})")

    def get_update_state(self):
        return self.updater.state

    def check_for_updates(self):
        """Busca ahora; el resultado llega a la interfaz por `onUpdateState`."""
        self.updater.check_now()
        return True

    def restart_to_update(self, look=None):
        """Cierra Aurion para ponerse la versión lista y volver a abrirse en el mismo sitio."""
        if not self._window or not self.updater.request_restart():
            return False
        screen = {"maximized": self._is_maximized, "from": APP_VERSION, "to": self.updater.state["version"]}
        if not self._is_maximized:
            screen.update(x=self._window.x, y=self._window.y, width=self._window.width, height=self._window.height)
        colors = look if isinstance(look, dict) else {}
        screen["look"] = {
            name: value for name, value in colors.items()
            if name in ("paper", "ink", "seal") and re.fullmatch(r"#[0-9a-f]{6}", str(value))
        }
        self.updater.remember_screen(**screen)
        threading.Timer(0.1, self.close_app).start()  # primero se contesta a la interfaz
        return True

    def can_receive_links(self):
        """False mientras la ventana se abre. Si no avisa en 20 segundos, se intenta igualmente."""
        return self._is_interface_ready or time.monotonic() - self._opened_at > 20

    def on_interface_ready(self):
        """La interfaz ya se ve. Tras un reinicio, además, recupera la ventana maximizada."""
        self.updater.mark_alive()
        self._is_interface_ready = True
        self.presence.start()
        if self._came_from_browser and self._window:
            self._came_from_browser = False
            self.bring_forward()
        if self._starts_maximized and self._window:
            self._starts_maximized = False
            self._window.maximize()
        return True

    def get_news(self):
        """Novedades de la versión instalada y de las que se hayan saltado, la más nueva primero."""
        try:
            with open(os.path.join(_PROJECT_ROOT, "frontend", "news.json"), encoding="utf-8") as file:
                editions = json.load(file)
        except (OSError, ValueError):
            editions = []
        current, seen = parse_version(APP_VERSION), parse_version(self.config.get("news_seen"))
        editions = [edition for edition in editions if parse_version(edition["version"]) <= current]
        unseen = [edition for edition in editions if seen and parse_version(edition["version"]) > seen]
        return {
            "current": APP_VERSION,
            "from": self.config.get("news_seen") or "",
            "is_new": bool(unseen),
            "editions": unseen or editions[:1],
        }

    def mark_news_seen(self):
        return self.save_config({"news_seen": APP_VERSION})

    def get_engine_running_state(self):
        """Devuelve True solo si el motor de descargas está ejecutando tareas activamente."""
        return bool(self.downloader and self.downloader.is_downloading)

    def reset_factory_config(self):
        """Limpia la memoria RAM de Python y deja config.json como recién instalado."""
        clean_config = self._get_default_config()
        try:
            with open(CONFIG_FILE, "w", encoding="utf-8") as f:
                json.dump(clean_config, f, indent=2)
            self.config = clean_config
            print("[Core] ¡Reset de fábrica completado en disco y en memoria RAM!")
            return True
        except Exception as e:
            print(f"[Core] Error en reset_factory_config: {e}")
            return False

    def open_config_folder(self):
        """Abre la carpeta del sistema donde reside el archivo config.json."""
        try:
            folder_path = os.path.dirname(CONFIG_FILE)
            if os.path.exists(CONFIG_FILE):
                show_in_folder(CONFIG_FILE)
            else:
                open_path(os.path.normpath(folder_path))
            return True
        except Exception as e:
            print(f"[open_config_folder] Error: {e}")
            return False

    def open_download_diagnostics(self):
        """Abre el registro técnico local de descargas, sin incluir URLs ni cookies."""
        try:
            log_dir = os.path.join(get_app_data_dir(), "logs")
            os.makedirs(log_dir, exist_ok=True)
            log_path = os.path.join(log_dir, "download_diagnostics.jsonl")
            if not os.path.exists(log_path):
                with open(log_path, "a", encoding="utf-8"):
                    pass

            if hasattr(os, "startfile"):
                open_path(log_path)
            else:
                subprocess.Popen(["xdg-open", log_path])
            return True
        except Exception as exc:
            print(f"[open_download_diagnostics] Error: {exc}")
            return False

    @staticmethod
    def _extension_path():
        """Carpeta de la extensión que trae este Aurion."""
        if getattr(sys, 'frozen', False):
            exe_dir = os.path.dirname(sys.executable)
            candidates = [
                os.path.join(exe_dir, 'extension'),
                os.path.join(exe_dir, '_internal', 'extension'),
                os.path.join(getattr(sys, '_MEIPASS', exe_dir), 'extension')
            ]
            return next((p for p in candidates if os.path.exists(p)), candidates[0])
        return os.path.join(_PROJECT_ROOT, 'extension')

    def bundled_extension_version(self):
        try:
            with open(os.path.join(self._extension_path(), 'manifest.json'), encoding='utf-8') as manifest:
                version = json.load(manifest).get('version', '')
        except (OSError, ValueError, AttributeError):
            return ''
        return version if isinstance(version, str) else ''

    def on_extension_hello(self, data):
        """La extensión avisa de que está instalada: qué navegador, qué versión y si acaba de llegar."""
        browser, version = data.get('browser'), data.get('version')
        if not isinstance(browser, str) or browser not in self._get_known_browser_paths():
            return False
        if not isinstance(version, str) or not re.fullmatch(r'\d{1,5}(\.\d{1,5}){0,3}', version):
            return False
        link = {'browser': browser, 'version': version, 'is_new': data.get('is_new') is True}
        self._extension_links[browser] = link
        if self._window:
            message = json.dumps({**link, 'latest': self.bundled_extension_version()})
            self._window.evaluate_js(f'window.onExtensionHello && window.onExtensionHello({message});')
        return True

    def on_open_youtube(self, data):
        """Pone Aurion delante y abre en su sección el vídeo o la lista que se estaba viendo."""
        url = data.get("url")
        if not self._window or not isinstance(url, str) or not is_trusted_youtube_url(url):
            return False
        link = self.search_youtube(url)
        if link.get("open") not in {"video", "playlist"}:
            return False
        try:
            self._window.evaluate_js(f"window.onYouTubeLink && window.onYouTubeLink({json.dumps(link)});")
            self.bring_forward()
        except Exception as exc:
            print(f"[Core] No se pudo abrir el enlace de YouTube: {exc}")
            return False
        return True

    def get_extension_setup(self):
        """Lo que necesita el asistente: navegadores instalados, versión incluida y extensiones vistas."""
        browsers = []
        for key, paths in self._get_known_browser_paths().items():
            exe = next((p for p in paths if os.path.isfile(p)), None)
            if exe:
                browsers.append({'key': key, 'icon': self._read_program_icon(exe)})
        return {
            'browsers': browsers,
            'latest': self.bundled_extension_version(),
            'links': list(self._extension_links.values()),
        }

    @staticmethod
    def _read_program_icon(exe):
        """Icono del programa como PNG incrustado, o vacío si Windows no lo da."""
        if sys.platform != 'win32':
            return ''
        try:
            import base64
            import clr
            clr.AddReference('System.Drawing')
            from System.Drawing import Icon
            from System.Drawing.Imaging import ImageFormat
            from System.IO import MemoryStream
            stream = MemoryStream()
            Icon.ExtractAssociatedIcon(exe).ToBitmap().Save(stream, ImageFormat.Png)
            return 'data:image/png;base64,' + base64.b64encode(bytes(stream.ToArray())).decode('ascii')
        except Exception:
            return ''

    def open_extension_folder(self):
        try:
            ext_path = self._extension_path()
            base_dir = os.path.dirname(ext_path)

            if os.path.exists(ext_path):
                show_in_folder(ext_path)
                return True
            else:
                open_path(os.path.normpath(base_dir))
                return False
        except Exception as e:
            print(f"[open_extension_folder] Error: {e}")
            return False

    def _get_known_browser_paths(self):
        return {
            "brave": [
                os.path.expandvars(r"%ProgramFiles%\BraveSoftware\Brave-Browser\Application\brave.exe"),
                os.path.expandvars(r"%LocalAppData%\BraveSoftware\Brave-Browser\Application\brave.exe"),
                os.path.expandvars(r"%ProgramFiles(x86)%\BraveSoftware\Brave-Browser\Application\brave.exe")
            ],
            "chrome": [
                os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
                os.path.expandvars(r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"),
                os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe")
            ],
            "edge": [
                os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
                os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe")
            ],
            "opera": [
                os.path.expandvars(r"%LocalAppData%\Programs\Opera\launcher.exe"),
                os.path.expandvars(r"%ProgramFiles%\Opera\launcher.exe")
            ],
            "operagx": [
                os.path.expandvars(r"%LocalAppData%\Programs\Opera GX\launcher.exe"),
                os.path.expandvars(r"%ProgramFiles%\Opera GX\launcher.exe")
            ],
            "vivaldi": [
                os.path.expandvars(r"%LocalAppData%\Vivaldi\Application\vivaldi.exe"),
                os.path.expandvars(r"%ProgramFiles%\Vivaldi\Application\vivaldi.exe")
            ],
            "arc": [
                os.path.expandvars(r"%LocalAppData%\Programs\Arc\Arc.exe"),
                os.path.expandvars(r"%ProgramFiles%\Arc\Arc.exe")
            ],
            "chromium": [
                os.path.expandvars(r"%LocalAppData%\Chromium\Application\chrome.exe"),
                os.path.expandvars(r"%ProgramFiles%\Chromium\Application\chrome.exe")
            ]
        }

    def get_installed_browsers(self):
        """Devuelve un diccionario indicando cuáles navegadores Chromium están instalados en el sistema."""
        known_paths = self._get_known_browser_paths()
        return {b_key: any(os.path.isfile(p) for p in paths) for b_key, paths in known_paths.items()}

    def launch_browser_for_extension(self, target_url="chrome://extensions", browser_key="chrome"):
        """Copia la URL al portapapeles y abre la página de extensiones sin usar cmd/shell."""
        allowed_extension_pages = {
            "chrome://extensions",
            "brave://extensions",
            "edge://extensions",
            "opera://extensions",
            "vivaldi://extensions",
            "arc://extensions",
        }
        if target_url not in allowed_extension_pages:
            target_url = "chrome://extensions"

        def _worker():
            try:
                import winreg
                known_paths = self._get_known_browser_paths()

                chosen_exe = next((p for p in known_paths.get(browser_key, []) if os.path.isfile(p)), None)
                effective_url = target_url

                if not chosen_exe:
                    try:
                        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice") as key:
                            prog_id, _ = winreg.QueryValueEx(key, "ProgId")
                        with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, rf"{prog_id}\shell\open\command") as cmd_key:
                            raw_cmd, _ = winreg.QueryValueEx(cmd_key, "")
                        chosen_exe = raw_cmd.split('"')[1] if raw_cmd.startswith('"') else raw_cmd.split()[0]

                        exe_lower = (chosen_exe or "").lower()
                        if "brave" in exe_lower:
                            effective_url = "brave://extensions"
                        elif "edge" in exe_lower:
                            effective_url = "edge://extensions"
                        elif "opera" in exe_lower:
                            effective_url = "opera://extensions"
                        elif "vivaldi" in exe_lower:
                            effective_url = "vivaldi://extensions"
                        elif "arc" in exe_lower:
                            effective_url = "arc://extensions"
                        else:
                            effective_url = "chrome://extensions"
                    except Exception:
                        pass

                flags = 0x08000000 if sys.platform == "win32" else 0
                try:
                    subprocess.run(
                        ["clip.exe"],
                        input=effective_url,
                        text=True,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        creationflags=flags,
                        timeout=3,
                        check=False,
                    )
                except (OSError, subprocess.SubprocessError):
                    pass

                if chosen_exe and os.path.isfile(chosen_exe):
                    launch(
                        [chosen_exe, "--new-window", effective_url],
                        creationflags=flags,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                else:
                    open_path(effective_url)

            except Exception as e:
                print(f"[Core] Error abriendo navegador: {e}")

        threading.Thread(target=_worker, daemon=True).start()
        return True

    def get_download_history(self, mode_filter="all", search_query=""):
        """Devuelve el historial SQLite y las estadísticas globales."""
        return self.db.get_history(mode_filter, search_query, limit=1000)

    # ---------------------------------------------------------------- descubrir y calendario
    @staticmethod
    def _clean_titles(titles):
        return [title for title in (titles if isinstance(titles, list) else []) if isinstance(title, str) and 0 < len(title) <= 200][:60]

    def get_discover(self, titles):
        """Animes que no se tienen: según los de la carpeta y los más seguidos ahora. None si AniList no responde."""
        try:
            return self._discover.suggestions(self._clean_titles(titles), self._hidden_anime())
        except Exception as exc:
            print(f"[Descubrir] {type(exc).__name__}: {exc}")
            return None

    def get_calendar_month(self, year, month, titles):
        if not (type(year) is int and type(month) is int and 1960 <= year <= 2100 and 1 <= month <= 12):
            return None
        try:
            return self._discover.month(year, month, self._clean_titles(titles))
        except Exception as exc:
            print(f"[Calendario] {type(exc).__name__}: {exc}")
            return None

    def get_calendar_day(self, day, titles):
        try:
            return self._discover.day(date.fromisoformat(day), self._clean_titles(titles))
        except Exception as exc:
            print(f"[Calendario] {type(exc).__name__}: {exc}")
            return None

    def _hidden_anime(self):
        hidden = self.config.get("discover_hidden")
        return [item for item in hidden if type(item) is int] if isinstance(hidden, list) else []

    def hide_suggestion(self, anime_id, is_hidden=True):
        """«No me interesa»: deja de proponer un anime, o lo recupera."""
        if type(anime_id) is not int:
            return False
        hidden = [item for item in self._hidden_anime() if item != anime_id]
        return self.save_config({"discover_hidden": (hidden + [anime_id] if is_hidden else hidden)[-500:]})

    def get_anime_library(self, folder=""):
        """Episodios que hay ahora mismo en la carpeta de anime, los haya bajado Aurion o no."""
        folder = folder.strip() if isinstance(folder, str) and len(folder) <= 32767 else ""
        default = self.downloader._get_fallback_default_dir()
        library = scan_library(folder or default, self.db.get_known_resolutions())
        # La carpeta de fábrica se crea con la primera descarga: que aún no exista no es un fallo
        library["untouched"] = not library["available"] and (
            os.path.normcase(os.path.normpath(folder or default)) == os.path.normcase(os.path.normpath(default))
        )
        return library

    def read_video_quality(self, file_path):
        """Calidad real de un vídeo del disco, o "" si no se puede leer."""
        if not isinstance(file_path, str) or os.path.splitext(file_path)[1].lower() not in VIDEO_EXTENSIONS:
            return ""
        return self.downloader._read_file_resolution(file_path) or ""

    def delete_history_item(self, item_id):
        return self.db.delete_entry(item_id)

    def clear_download_history(self):
        return self.db.clear_all()

    def open_history_file(self, file_path, reveal_in_folder=False):
        """Abre un archivo de historial existente o lo resalta en el Explorador."""
        if not isinstance(file_path, str) or not file_path or len(file_path) > 32767:
            return False
        if not os.path.isfile(file_path):
            return False
        try:
            if reveal_in_folder:
                show_in_folder(file_path)
            else:
                open_path(os.path.normpath(os.path.abspath(file_path)))
            return True
        except (OSError, subprocess.SubprocessError) as exc:
            print(f"[Bridge] Error abriendo archivo de historial: {exc}")
            return False
    
    def save_yt_thumbnail(self, video_id, title, dest_dir=""):
        """Descarga y guarda la miniatura de un ID de vídeo de YouTube validado."""
        if not isinstance(video_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
            return False
        if not isinstance(dest_dir, str) or len(dest_dir) > 32767:
            return False

        target_dir = dest_dir.strip() or os.path.join(
            os.path.expanduser("~"), "Pictures", "Aurion_Thumbnails"
        )
        clean_title = sanitize_path_component(title or video_id, video_id, 100)
        out_path = os.path.abspath(
            os.path.join(target_dir, f"{clean_title} - portada.jpg")
        )
        try:
            os.makedirs(target_dir, exist_ok=True)
            base_dir = os.path.abspath(target_dir)
            if os.path.commonpath([base_dir, out_path]).lower() != base_dir.lower():
                return False

            ctx = ssl.create_default_context()
            for resolution in ("maxresdefault.jpg", "sddefault.jpg", "hqdefault.jpg"):
                url = f"https://i.ytimg.com/vi/{video_id}/{resolution}"
                temp_path = out_path + ".tmp"
                try:
                    request = urllib.request.Request(
                        url, headers={"User-Agent": "Mozilla/5.0"}
                    )
                    with urllib.request.urlopen(request, context=ctx, timeout=5) as response:
                        final_url = urllib.parse.urlsplit(response.geturl())
                        if (
                            response.status != 200
                            or final_url.scheme != "https"
                            or final_url.hostname != "i.ytimg.com"
                        ):
                            continue
                        data = self._read_limited_response(
                            response, max_bytes=8 * 1024 * 1024
                        )

                    if not data:
                        continue
                    with Image.open(io.BytesIO(data)) as image:
                        image.verify()

                    with open(temp_path, "wb") as output:
                        output.write(data)
                        output.flush()
                        os.fsync(output.fileno())
                    os.replace(temp_path, out_path)
                    return {"path": out_path, "width": image.width, "height": image.height}
                except (OSError, ValueError, urllib.error.URLError):
                    try:
                        if os.path.exists(temp_path):
                            os.remove(temp_path)
                    except OSError:
                        pass
                    continue
        except (OSError, ValueError) as exc:
            print(f"[Bridge] Error guardando miniatura: {exc}")
        return False
