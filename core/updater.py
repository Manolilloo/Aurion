"""Actualizaciones de Aurion: busca, descarga solo lo que cambia y lo deja listo para el relevo.

Cada versión publicada lleva un ZIP y una lista con la huella de cada archivo. Con ella se
aprovecha lo que ya hay instalado y del ZIP se piden únicamente los trozos que faltan. Nada
se da por bueno sin comprobar su huella. El cambio de carpetas lo hace `update_swap`.
"""
import hashlib
import json
import os
import re
import shutil
import ssl
import sys
import threading
import time
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from . import update_swap
from .updates import UnsafeUpdateArchive, release_zip_asset_url, safe_extract_zip, safe_target_path
from .validation import is_trusted_update_redirect_url, is_trusted_update_url

REPOSITORY = "Manolilloo/Aurion"
LATEST_URL = f"https://api.github.com/repos/{REPOSITORY}/releases/latest"
MANIFEST_SUFFIX = ".files.json"
MAX_PACKAGE = 512 * 1024 * 1024
MAX_UNPACKED = 1024 * 1024 * 1024
CHECK_EVERY = 6 * 3600
RETRY_AFTER = 15 * 60
TAIL = 1024 * 1024          # el índice de un ZIP va al final
JOIN_GAP = 256 * 1024       # huecos más cortos que esto salen más baratos de bajar que de saltar
PIECE = 4 * 1024 * 1024
CONNECTIONS = 4
ATTEMPTS = 4
_USER_AGENT = {"User-Agent": "Aurion-Desktop-App"}


class UpdateError(Exception):
    """Algo impide actualizar; el texto se puede enseñar."""


def parse_version(text):
    """'v2.0.1' -> (2, 0, 1); None si no es una versión publicada normal."""
    match = re.fullmatch(r"v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})", str(text or "").strip())
    return tuple(int(number) for number in match.groups()) if match else None


@dataclass(frozen=True)
class Release:
    version: str
    url: str
    size: int
    sha256: str
    manifest_url: str = ""
    manifest_sha256: str = ""


def _sha256_of(asset):
    match = re.fullmatch(r"sha256:([0-9a-f]{64})", str(asset.get("digest") or "").lower())
    return match.group(1) if match else ""


def read_release(data, current):
    """La última versión publicada, si es más nueva que `current` y se puede verificar; si no, None."""
    if not isinstance(data, dict) or data.get("draft") or data.get("prerelease"):
        return None
    version = parse_version(data.get("tag_name"))
    if not version or version <= parse_version(current):
        return None
    url = release_zip_asset_url(data)
    assets = {asset.get("browser_download_url"): asset for asset in data.get("assets") or [] if isinstance(asset, dict)}
    package = assets.get(url) or {}
    size, sha256 = package.get("size"), _sha256_of(package)
    if not is_trusted_update_url(url) or not sha256 or not isinstance(size, int) or not 0 < size <= MAX_PACKAGE:
        raise UpdateError("La versión publicada no incluye un paquete que se pueda comprobar.")
    manifest_url, manifest = next((
        (link, asset) for link, asset in assets.items()
        if str(asset.get("name")).endswith(MANIFEST_SUFFIX) and is_trusted_update_url(link) and _sha256_of(asset)
    ), ("", {}))
    return Release(".".join(map(str, version)), url, size, sha256, manifest_url, _sha256_of(manifest))


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        while chunk := file.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def link_or_copy(source, target):
    """Segundo nombre para el mismo archivo, sin gastar disco; si no se puede, una copia."""
    os.makedirs(os.path.dirname(target), exist_ok=True)
    try:
        os.link(source, target)
    except OSError:
        shutil.copy2(source, target)


def link_tree(source, target):
    for folder, _, names in os.walk(source):
        for name in names:
            path = os.path.join(folder, name)
            link_or_copy(path, os.path.join(target, os.path.relpath(path, source)))


def join_ranges(ranges, gap=JOIN_GAP):
    """Une los tramos (inicio, fin) que se tocan o casi."""
    joined = []
    for start, end in sorted(ranges):
        if joined and start - joined[-1][1] <= gap:
            joined[-1][1] = max(joined[-1][1], end)
        else:
            joined.append([start, end])
    return [tuple(item) for item in joined]


def subtract(ranges, start, end):
    """Quita de los tramos la zona [start, end), que ya está descargada."""
    left = []
    for first, last in ranges:
        if first < start:
            left.append((first, min(last, start)))
        if last > end:
            left.append((max(first, end), last))
    return [(first, last) for first, last in left if last > first]


class Package:
    """El ZIP publicado, del que solo se descargan los trozos que se piden."""

    def __init__(self, release, path, should_stop, opener=None):
        self.release = release
        self.path = path
        self._should_stop = should_stop
        self._open = opener or open_url
        self._lock = threading.Lock()
        with open(path, "wb") as file:
            file.truncate(release.size)
        self.tail_start = max(0, release.size - TAIL)

    def fetch(self, ranges, on_bytes=lambda count: None):
        pieces = [(at, min(at + PIECE, end)) for start, end in ranges for at in range(start, end, PIECE)]
        with open(self.path, "r+b") as file, ThreadPoolExecutor(CONNECTIONS) as pool:
            jobs = [pool.submit(self._fetch_piece, file, start, end, on_bytes) for start, end in pieces]
            try:
                for job in jobs:
                    job.result()
            except BaseException:
                for job in jobs:
                    job.cancel()
                raise

    def _fetch_piece(self, file, start, end, on_bytes):
        at, failures = start, 0
        while at < end:
            if self._should_stop():
                raise UpdateError("Descarga detenida.")
            try:
                with self._open(self.release.url, {"Range": f"bytes={at}-{end - 1}"}) as response:
                    if response.status != 206 or not str(response.headers.get("Content-Range")).startswith(f"bytes {at}-"):
                        raise UpdateError("El servidor no permite descargar por partes.")
                    while at < end and not self._should_stop():
                        chunk = response.read(min(128 * 1024, end - at))
                        if not chunk:
                            break
                        with self._lock:
                            file.seek(at)
                            file.write(chunk)
                        at += len(chunk)
                        failures = 0
                        on_bytes(len(chunk))
            except (OSError, ssl.SSLError) as error:  # incluye URLError y los cortes de conexión
                failures += 1
                if failures >= ATTEMPTS or getattr(error, "code", 500) in (403, 404, 410):
                    raise
                time.sleep(failures * 1.5)
            else:
                if at < end:
                    failures += 1
                    if failures >= ATTEMPTS:
                        raise UpdateError("La conexión se corta una y otra vez.")

    def ranges_of(self, names):
        """Tramos del ZIP que ocupan esos archivos. Necesita la cola ya descargada."""
        with zipfile.ZipFile(self.path) as archive:
            entries = sorted(archive.infolist(), key=lambda entry: entry.header_offset)
            ends = [entry.header_offset for entry in entries[1:]] + [archive.start_dir]
        return join_ranges((entry.header_offset, end) for entry, end in zip(entries, ends) if entry.filename in names)


class _TrustedRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, new_url):
        if not is_trusted_update_redirect_url(new_url):
            raise UpdateError("La descarga ha intentado salir de GitHub.")
        return super().redirect_request(request, fp, code, msg, headers, new_url)


def open_url(url, headers=None, timeout=30):
    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=ssl.create_default_context()), _TrustedRedirects()
    )
    return opener.open(urllib.request.Request(url, headers={**_USER_AGENT, **(headers or {})}), timeout=timeout)


def _read_all(response, limit):
    data = response.read(limit + 1)
    if len(data) > limit:
        raise UpdateError("La respuesta es más grande de lo esperado.")
    return data


def read_manifest(raw, sha256):
    """{'ruta/archivo': (tamaño, huella)} de la versión publicada."""
    if hashlib.sha256(raw).hexdigest() != sha256:
        raise UpdateError("La lista de archivos no coincide con la publicada.")
    files = json.loads(raw)["files"]
    root = os.path.realpath(os.path.abspath("x"))
    keys = {safe_target_path(root, name)[1] for name in files}
    if len(keys) != len(files) or len(files) > 10000 or sum(item["size"] for item in files.values()) > MAX_UNPACKED:
        raise UnsafeUpdateArchive("La lista de archivos no es válida.")
    return {name: (item["size"], item["sha256"]) for name, item in files.items()}


def prepare(release, install, on_progress, should_stop=lambda: False, opener=None):
    """Deja la versión nueva completa y comprobada en `.update/new`, y una copia de trabajo en `.update/run`."""
    opener = opener or open_url
    work = os.path.join(install, update_swap.WORK_DIR)
    discard(install)
    new = os.path.join(work, "new")
    os.makedirs(new)
    if sys.platform == "win32":
        import ctypes
        ctypes.windll.kernel32.SetFileAttributesW(work, 2)  # oculta

    manifest, missing = None, None
    if release.manifest_url:
        with opener(release.manifest_url) as response:
            manifest = read_manifest(_read_all(response, 8 * 1024 * 1024), release.manifest_sha256)
        missing = _reuse_installed(manifest, install, new, should_stop)

    package = Package(release, os.path.join(work, "package.zip"), should_stop, opener)
    if missing is None:
        ranges, tail = [(0, release.size)], []
    else:
        tail = [(package.tail_start, release.size)]
        package.fetch(tail)
        ranges = subtract(package.ranges_of(missing), *tail[0])
    total = sum(end - start for start, end in ranges + tail)
    done = sum(end - start for start, end in tail)
    counter = threading.Lock()

    def count(size):
        nonlocal done
        with counter:
            done += size
            on_progress(done, total)

    on_progress(done, total)
    package.fetch(ranges, count)

    if manifest is None and file_sha256(package.path) != release.sha256:
        raise UpdateError("El paquete descargado no coincide con el publicado.")
    if missing is None or missing:
        safe_extract_zip(package.path, new, only=missing, max_uncompressed_bytes=MAX_UNPACKED)
    for name in missing or ():
        path = os.path.join(new, *name.split("/"))
        if not os.path.isfile(path) or file_sha256(path) != manifest[name][1]:
            raise UpdateError(f"El archivo {name} ha llegado dañado.")
    os.remove(package.path)
    if not all(os.path.exists(os.path.join(new, part)) for part in update_swap.PARTS):
        raise UpdateError("El paquete no contiene Aurion completo.")

    link_tree(new, os.path.join(work, "run"))
    with open(os.path.join(work, "ready.json"), "w", encoding="utf-8") as file:
        json.dump({"version": release.version}, file)
    return total


def _reuse_installed(manifest, install, new, should_stop):
    """Aprovecha los archivos instalados que no cambian. Devuelve los nombres de los que faltan."""
    def reuse(item):
        name, (size, sha256) = item
        path = os.path.join(install, *name.split("/"))
        if should_stop() or not os.path.isfile(path) or os.path.getsize(path) != size or file_sha256(path) != sha256:
            return name
        link_or_copy(path, os.path.join(new, *name.split("/")))
        return None

    with ThreadPoolExecutor(CONNECTIONS) as pool:
        return {name for name in pool.map(reuse, manifest.items()) if name}


def discard(install):
    """Borra lo preparado o lo que quedó de una actualización anterior."""
    work = os.path.join(install, update_swap.WORK_DIR)
    # Lo primero, la marca: a medio borrar no debe parecer lista
    for name in ("ready.json", "result.json", "alive"):
        try:
            os.remove(os.path.join(work, name))
        except FileNotFoundError:
            pass
    shutil.rmtree(work, ignore_errors=True)


def _read_json(path):
    try:
        with open(path, encoding="utf-8") as file:
            data = json.load(file)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


class Updater:
    """Estado de la actualización, para la interfaz.

    phase: idle, checking, current, waiting (hay descargas en marcha), downloading, ready,
    manual (hay versión nueva, pero esta copia de Aurion no se instala sola) o error.
    """

    def __init__(self, current, state_file, notify, is_busy, is_enabled, install=None, opener=None):
        self.current = current
        self.install = install if install is not None else self._find_install()
        self._state_file = state_file
        self._notify = notify
        self._is_busy = is_busy
        self._is_enabled = is_enabled
        self._open = opener or open_url
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._wants_manual = False
        self._relaunch = False
        self._thread = None
        self._last_notice = 0.0
        self.state = {"phase": "idle", "current": current, "version": "", "done": 0, "total": 0, "message": ""}

    @staticmethod
    def _find_install():
        """Carpeta del programa instalado, o vacío si se ejecuta desde el código."""
        if not getattr(sys, "frozen", False):
            return ""
        folder = os.path.dirname(os.path.abspath(sys.executable))
        return folder if os.path.isdir(os.path.join(folder, "_internal")) else ""

    def _can_install(self):
        if not self.install:
            return False
        try:
            probe = os.path.join(self.install, f".aurion-{os.getpid()}")
            os.mkdir(probe)
            os.rmdir(probe)
            return True
        except OSError:
            return False

    # ------------------------------------------------------------ interfaz
    def _set(self, phase, **values):
        with self._lock:
            self.state = {**self.state, "phase": phase, "message": "", **values}
            snapshot = dict(self.state)
        self._notify(snapshot)

    def _on_progress(self, done, total):
        now = time.monotonic()
        if done < total and now - self._last_notice < 0.2:
            return
        self._last_notice = now
        self._set("downloading", done=done, total=total)

    # ------------------------------------------------------------ ciclo
    def start(self, helper_pid=0):
        self._thread = threading.Thread(target=self._run, args=(helper_pid,), name="Aurion-Updater", daemon=True)
        self._thread.start()

    def check_now(self):
        """La persona pulsa «Buscar»: se mira aunque estén apagadas las automáticas."""
        self._wants_manual = True
        self._wake.set()

    def stop(self):
        self._stop.set()
        self._wake.set()

    def _run(self, helper_pid):
        self._tidy(helper_pid)
        self._wake.wait(3)
        while not self._stop.is_set():
            manual, self._wants_manual = self._wants_manual, False
            self._wake.clear()
            if self.state["phase"] != "ready" and (manual or self._is_enabled()):
                try:
                    self._update(manual)
                except (UpdateError, UnsafeUpdateArchive) as error:
                    self._set("error", message=str(error))
                except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
                    print(f"[Updater] {type(error).__name__}: {error}")
                    is_offline = isinstance(error, urllib.error.URLError) and not isinstance(error, urllib.error.HTTPError)
                    self._set("error", message="No hay conexión con GitHub." if is_offline else "No se ha podido completar.")
            self._wake.wait(RETRY_AFTER if self.state["phase"] == "error" else CHECK_EVERY)

    def _tidy(self, helper_pid):
        """Al abrir: recoge lo que dejó el relevo, o recupera una versión que quedó preparada."""
        if not self.install:
            return
        work = os.path.join(self.install, update_swap.WORK_DIR)
        if not os.path.isdir(work):
            return
        if helper_pid:
            update_swap.wait_for_exit(helper_pid, 120)
        result = _read_json(os.path.join(work, "result.json"))
        if result.get("ok") is False and str(result.get("error")).startswith("start"):
            self._remember(skip=result.get("version"))  # no volver a ponerla sola: no arranca
            self._set("idle", rolled_back=result.get("version"))
        ready = _read_json(os.path.join(work, "ready.json")).get("version")
        is_whole = all(os.path.exists(os.path.join(work, "new", part)) for part in update_swap.PARTS)
        if is_whole and (parse_version(ready) or (0,)) > parse_version(self.current) and ready != self._memory().get("skip"):
            self._set("ready", version=ready)
            return
        try:
            update_swap.sync_extension(self.install)
        except OSError:
            pass
        discard(self.install)

    def _update(self, manual):
        self._set("checking")
        with self._open(LATEST_URL, {"Accept": "application/vnd.github+json"}) as response:
            data = json.loads(_read_all(response, 2 * 1024 * 1024))
        release = read_release(data, self.current)
        if not release or (release.version == self._memory().get("skip") and not manual):
            self._set("current")
            return
        if not self._can_install():
            self._set("manual", version=release.version)
            return
        while self._is_busy() and not self._stop.is_set():
            if self.state["phase"] != "waiting":
                self._set("waiting", version=release.version)
            self._stop.wait(5)
        self._set("downloading", version=release.version, done=0, total=0)
        try:
            prepare(release, self.install, self._on_progress, self._stop.is_set, self._open)
        except BaseException:
            discard(self.install)
            raise
        self._set("ready", version=release.version)

    # ------------------------------------------------------------ relevo
    def request_restart(self):
        if self.state["phase"] != "ready" or self._is_busy():
            return False
        self._relaunch = True
        return True

    def hand_over(self, launch=update_swap.start):
        """Al cerrarse Aurion: si hay una versión lista, deja a la copia de trabajo haciendo el cambio."""
        self.stop()
        if self.state["phase"] != "ready":
            return False
        run = os.path.join(self.install, update_swap.WORK_DIR, "run")
        try:
            launch(
                os.path.join(run, update_swap.EXE), update_swap.FLAG,
                self.install, os.getpid(), self.state["version"], int(self._relaunch), cwd=run,
            )
        except OSError as error:
            print(f"[Updater] No se pudo hacer el relevo: {error}")
            return False
        return True

    def mark_alive(self):
        """La interfaz ya se ve: el relevo puede darse por bueno."""
        work = os.path.join(self.install, update_swap.WORK_DIR) if self.install else ""
        if work and os.path.isdir(work):
            with open(os.path.join(work, "alive"), "w", encoding="utf-8"):
                pass

    # ------------------------------------------------------------ memoria entre una versión y la siguiente
    def _memory(self):
        return _read_json(self._state_file)

    def _remember(self, **values):
        data = {**self._memory(), **values}
        with open(self._state_file, "w", encoding="utf-8") as file:
            json.dump(data, file)

    def remember_screen(self, **screen):
        self._remember(screen=screen)

    def take_screen(self):
        """Ventana y aspecto que había antes del reinicio. Solo sirve una vez."""
        screen = self._memory().get("screen")
        if screen is not None:
            self._remember(screen=None)
        return screen if isinstance(screen, dict) else {}
