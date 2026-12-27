"""Qué vídeo se está viendo ahora mismo en este ordenador. Solo mira: no toca el reproductor.

mpv lo cuenta todo si tiene abierta su conexión (`input-ipc-server`): archivo, minuto y pausa. De los demás
solo se ve el título de la ventana, que lleva el nombre del archivo.
"""
import ctypes
import json
import os
import re
import sys
from ctypes import wintypes

from .library import VIDEO_EXTENSIONS
from .named_pipe import NamedPipe, list_pipes

# Programa -> lo que añade al nombre del archivo en el título de su ventana
PLAYERS = {
    "vlc.exe": r" [-–] [^-–]*VLC[^-–]*$",
    "mpc-hc.exe": r" [-–] MPC-HC.*$", "mpc-hc64.exe": r" [-–] MPC-HC.*$",
    "mpc-be.exe": r" [-–] MPC-BE.*$", "mpc-be64.exe": r" [-–] MPC-BE.*$",
    "potplayer.exe": r" [-–] PotPlayer.*$", "potplayermini.exe": r" [-–] PotPlayer.*$", "potplayermini64.exe": r" [-–] PotPlayer.*$",
    "mpv.exe": r" [-–] mpv(?:\.net)?.*$", "mpvnet.exe": r" [-–] mpv(?:\.net)?.*$",
    "kmplayer64.exe": r" [-–] KMPlayer.*$", "smplayer.exe": r" [-–] SMPlayer.*$",
    "microsoft.media.player.exe": r" [-–] (?:Media Player|Reproductor multimedia).*$",
}
_THUMBNAILS = re.compile(r"thumb|miniatura|preview|-glaz-\d", re.IGNORECASE)   # un segundo mpv que solo dibuja miniaturas
_QUERY_LIMITED = 0x1000


# ---------------------------------------------------------------- mpv
def ask_mpv(name, properties, open_pipe=NamedPipe):
    """Valores de esas propiedades, con None en las que no tenga."""
    pipe = open_pipe(name)
    try:
        for number, prop in enumerate(properties):
            pipe.write(json.dumps({"command": ["get_property", prop], "request_id": number + 1}).encode() + b"\n")
        found = {}
        for _ in range(200):    # entre las respuestas llegan avisos que no se han pedido
            answer = json.loads(pipe.read_line(1.0))
            number = answer.get("request_id")
            if isinstance(number, int) and 0 < number <= len(properties) and "error" in answer:
                found[properties[number - 1]] = answer.get("data") if answer["error"] == "success" else None
            if len(found) == len(properties):
                return found
        raise OSError("mpv no contesta")
    finally:
        pipe.close()


def read_mpv(pipes=None, ask=ask_mpv):
    """{path, position, duration, paused} del mpv que esté en marcha, o None."""
    best = None
    for name in pipes if pipes is not None else list_pipes():
        if "mpv" not in name.lower() or _THUMBNAILS.search(name):
            continue
        try:
            state = ask(name, ["path", "working-directory", "time-pos", "duration", "pause", "speed"])
        except (OSError, ValueError):
            continue
        path = state["path"]
        if not isinstance(path, str) or "://" in path:
            continue
        if not os.path.isabs(path):
            path = os.path.join(state["working-directory"] or "", path)
        playing = {
            "path": os.path.normpath(path), "position": _seconds(state["time-pos"]), "duration": _seconds(state["duration"]),
            "paused": state["pause"] is True, "speed": _seconds(state["speed"]) or 1.0,
        }
        if not playing["paused"]:
            return playing
        best = best or playing
    return best


def _seconds(value):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0 else None


# ---------------------------------------------------------------- los demás
def file_in_title(program, title):
    """El archivo que dice el título de la ventana de un reproductor, sin extensión, o None si no hay ninguno."""
    pattern = PLAYERS.get(program.lower())
    if not pattern or not title:
        return None
    name = re.sub(pattern, "", title, flags=re.IGNORECASE).strip()
    stem, extension = os.path.splitext(name)
    if extension.lower() in VIDEO_EXTENSIONS:
        return stem or None
    return name if name and name != title.strip() else None


def _windows():
    """(programa, título) de cada ventana a la vista."""
    if sys.platform != "win32":
        return []
    user32, kernel32 = ctypes.WinDLL("user32"), ctypes.WinDLL("kernel32")
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    names, found = {}, []

    def program_of(pid):
        if pid not in names:
            names[pid] = ""
            handle = kernel32.OpenProcess(_QUERY_LIMITED, False, pid)
            if handle:
                size = wintypes.DWORD(1024)
                buffer = ctypes.create_unicode_buffer(size.value)
                if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                    names[pid] = os.path.basename(buffer.value).lower()
                kernel32.CloseHandle(handle)
        return names[pid]

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def look(hwnd, _):
        if user32.IsWindowVisible(hwnd) and user32.GetWindowTextLengthW(hwnd):
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            program = program_of(pid.value)
            if program in PLAYERS:
                title = ctypes.create_unicode_buffer(1024)
                user32.GetWindowTextW(hwnd, title, 1024)
                found.append((program, title.value))
        return True

    user32.EnumWindows(look, 0)
    return found


def read_titles(windows=None):
    """Nombres de archivo, sin extensión, que enseñan los reproductores abiertos."""
    names = (file_in_title(program, title) for program, title in (windows if windows is not None else _windows()))
    return list(dict.fromkeys(name for name in names if name))
