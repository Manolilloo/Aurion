"""Turnos para los servidores que cortan cuando les llegan muchas peticiones seguidas."""
import threading
import time
from urllib.parse import urlparse

from .stream_links import BUSY, DownloadFailure

# Segundos entre dos peticiones, medidos el 26/12/2026. El servidor de vídeo de JKAnime corta con unas 25 en
# 10 segundos y perdona a los 10. Su web corta con unas 70 seguidas y tarda un cuarto de hora en perdonar.
_SPACING = {"nika.playmudos.com": 0.7, "jkanime.net": 1.2}
REST = 12           # lo que se le deja descansar cuando ya ha cortado y no dice cuánto
MAX_REST = 1200
PATIENCE = 60       # si hay que esperar más, mejor probar otro reproductor


def host_of(url):
    host = (urlparse(url or "").hostname or "").lower()
    return host if host in _SPACING else ""


class Pace:
    """Reparte los turnos entre todas las descargas a la vez."""

    def __init__(self, clock=time.monotonic, sleep=time.sleep):
        self._lock = threading.Lock()
        self._next = {}     # cuándo le toca al siguiente
        self._open = {}     # hasta cuándo descansa
        self._delay = {}    # lo que se ha retrasado a los que ya tenían turno
        self._clock = clock
        self._sleep = sleep

    def left(self, url):
        """Segundos que faltan para poder pedirle algo."""
        return max(self._next.get(host_of(url), 0) - self._clock(), 0)

    def wait(self, url, requests=1, stop=None, patience=PATIENCE):
        """
        Espera el turno. `requests`: cuántas peticiones se van a hacer; `stop` recibe los segundos que
        faltan y puede lanzar para salir. Si hay que esperar más de `patience`, DownloadFailure.
        """
        host = host_of(url)
        if not host:
            return
        with self._lock:
            now = self._clock()
            turn = max(self._next.get(host, 0), now)
            if turn - now > patience:
                raise DownloadFailure(BUSY, f"{host} pide descansar {turn - now:.0f} segundos.")
            self._next[host] = turn + _SPACING[host] * requests
            turn -= self._delay.get(host, 0)
        while True:
            left = turn + self._delay.get(host, 0) - self._clock()
            if left > patience:
                raise DownloadFailure(BUSY, f"{host} pide descansar {left:.0f} segundos.")
            if stop:
                stop(max(left, 0))
            if left <= 0:
                return
            self._sleep(min(left, 0.5))

    def rest(self, url, seconds=REST):
        """El servidor ha cortado: nadie le pide nada hasta que descanse, tampoco los que ya tenían turno."""
        host = host_of(url)
        if not host:
            return
        with self._lock:
            now = self._clock()
            until = now + min(max(seconds, REST), MAX_REST)
            delay = until - max(self._open.get(host, 0), now)
            if delay > 0:
                self._open[host] = until
                self._next[host] = max(self._next.get(host, 0), now) + delay
                self._delay[host] = self._delay.get(host, 0) + delay
