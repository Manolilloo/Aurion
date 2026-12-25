"""Deja que la extensión abra Aurion cuando está cerrado (mensajería nativa del navegador).

El navegador solo arranca el programa apuntado en el registro del usuario, y solo si se lo pide
una de las extensiones de la lista: las dos copias que trae Aurion. Lo único que sabe hacer es
abrir la ventana; el enlace llega después por el receptor local, como siempre.
"""
import ctypes
import hashlib
import json
import os
import re
import socket
import struct
import sys

from . import update_swap

HOST_NAME = "com.manolilloo.aurion"
FROM_BROWSER = "--from-browser"
MANIFEST = "navegador.json"
REGISTRY_ROOTS = (
    r"Software\Google\Chrome\NativeMessagingHosts",
    r"Software\Microsoft\Edge\NativeMessagingHosts",
)
_MAX_MESSAGE = 1024
_RECEIVER = ("127.0.0.1", 6800)


def is_browser_call(arguments):
    """El navegador arranca `Aurion.exe chrome-extension://<id>/ [--parent-window=…]`."""
    return bool(arguments) and bool(re.fullmatch(r"chrome-extension://[a-p]{32}/", arguments[0]))


def extension_id(folder):
    """Identificador que el navegador da a una extensión sin empaquetar: sale de su carpeta."""
    path = os.path.realpath(folder)
    path = path[:1].upper() + path[1:]
    digest = hashlib.sha256(path.encode("utf-16-le")).hexdigest()[:32]
    return "".join(chr(ord("a") + int(digit, 16)) for digit in digest)


# ---------------------------------------------------------------- apuntarse
def describe(install):
    """Lo que lee el navegador: qué programa es y qué extensiones lo pueden abrir."""
    folders = (os.path.join(install, "extension"), os.path.join(install, "_internal", "extension"))
    return {
        "name": HOST_NAME,
        "description": "Abre Aurion desde su extensión",
        "path": os.path.join(install, update_swap.EXE),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{extension_id(folder)}/" for folder in folders if os.path.isdir(folder)],
    }


def register(install, data_dir):
    """Escribe la descripción y la apunta en el registro del usuario, solo si algo ha cambiado."""
    path = os.path.join(data_dir, MANIFEST)
    text = json.dumps(describe(install), ensure_ascii=False, indent=2)
    try:
        with open(path, encoding="utf-8") as file:
            is_same = file.read() == text
    except (OSError, ValueError):
        is_same = False
    if not is_same:
        with open(path + ".tmp", "w", encoding="utf-8", newline="\n") as file:
            file.write(text)
        os.replace(path + ".tmp", path)
    import winreg
    for root in REGISTRY_ROOTS:
        key = f"{root}\\{HOST_NAME}"
        try:
            if winreg.QueryValue(winreg.HKEY_CURRENT_USER, key) == path:
                continue
        except OSError:
            pass
        winreg.SetValue(winreg.HKEY_CURRENT_USER, key, winreg.REG_SZ, path)


def register_installed(data_dir):
    """Al abrirse el programa instalado. Desde el código no se apunta nada."""
    if sys.platform != "win32" or not getattr(sys, "frozen", False):
        return False
    try:
        register(os.path.dirname(os.path.abspath(sys.executable)), data_dir)
        return True
    except OSError as error:
        print(f"[Core] La extensión no podrá abrir Aurion: {error}")
        return False


# ---------------------------------------------------------------- atender al navegador
def _pipe(number):
    """Entrada o salida que da el navegador. Sin consola, Python no las abre por su cuenta."""
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetStdHandle.restype = ctypes.c_void_p
    import msvcrt
    handle = kernel32.GetStdHandle(number & 0xFFFFFFFF)
    return msvcrt.open_osfhandle(handle, os.O_BINARY | (os.O_RDONLY if number == -10 else 0))


def _read_exactly(source, size):
    data = b""
    while len(data) < size:
        chunk = os.read(source, size - len(data))
        if not chunk:
            break
        data += chunk
    return data


def read_message(source):
    """Un mensaje del navegador: cuatro bytes con el tamaño y luego JSON. None si no vale."""
    header = _read_exactly(source, 4)
    if len(header) != 4:
        return None
    size = struct.unpack("=I", header)[0]
    if not 0 < size <= _MAX_MESSAGE:
        return None
    try:
        return json.loads(_read_exactly(source, size).decode("utf-8"))
    except ValueError:
        return None


def write_message(target, message):
    data = json.dumps(message).encode("utf-8")
    os.write(target, struct.pack("=I", len(data)) + data)


def is_running():
    """True si ya hay un Aurion escuchando a la extensión."""
    try:
        with socket.create_connection(_RECEIVER, timeout=0.3):
            return True
    except OSError:
        return False


def answer(source, target, executable, launch=update_swap.start, running=is_running):
    """Atiende la única petición que se admite. Devuelve True si Aurion está o va a estar abierto."""
    if read_message(source) != {"open": True}:
        write_message(target, {"ok": False})
        return False
    try:
        if not running():
            launch(executable, FROM_BROWSER, cwd=os.path.dirname(executable))
    except OSError:
        write_message(target, {"ok": False})
        return False
    write_message(target, {"ok": True})
    return True


def main():
    """`Aurion.exe chrome-extension://<id>/`: abre la ventana en otro proceso y termina."""
    return 0 if answer(_pipe(-10), _pipe(-11), os.path.abspath(sys.executable)) else 1
