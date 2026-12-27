"""Tuberías con nombre de Windows: así hablan con otros programas Discord y mpv. Nunca se queda esperando."""
import os
import sys
import time

ROOT = r"\\.\pipe" + "\\"


def list_pipes():
    """Nombres de las tuberías abiertas ahora mismo."""
    if sys.platform != "win32":
        return []
    try:
        return os.listdir(ROOT)
    except OSError:
        return []


class NamedPipe:
    """Un extremo ya conectado. Todo lo que falla es un OSError."""

    def __init__(self, name):
        if sys.platform != "win32":
            raise OSError("solo en Windows")
        import msvcrt
        self._file = open(ROOT + name, "r+b", buffering=0)
        self._handle = msvcrt.get_osfhandle(self._file.fileno())

    def write(self, data):
        self._file.write(data)

    def read(self, size, seconds=2.0):
        """Exactamente `size` bytes; si no llegan a tiempo, TimeoutError."""
        import _winapi
        data = b""
        deadline = time.monotonic() + seconds
        while len(data) < size:
            waiting = _winapi.PeekNamedPipe(self._handle, 0)[0]
            if waiting:
                data += self._file.read(min(waiting, size - len(data)))
            elif time.monotonic() > deadline:
                raise TimeoutError("no contesta")
            else:
                time.sleep(0.01)
        return data

    def read_line(self, seconds=2.0, limit=1 << 20):
        line = b""
        deadline = time.monotonic() + seconds
        while not line.endswith(b"\n"):
            if len(line) > limit:
                raise OSError("línea demasiado larga")
            line += self.read(1, max(0.0, deadline - time.monotonic()))
        return line

    def close(self):
        try:
            self._file.close()
        except OSError:
            pass
