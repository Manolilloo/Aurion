"""Habla con el Discord abierto en este ordenador para enseñar en el perfil lo que se está viendo.

Es la conexión local que Discord ofrece a los juegos: ni cuenta, ni contraseña, ni permisos.
"""
import json
import os
import struct
import uuid

from .named_pipe import NamedPipe

HANDSHAKE, FRAME, CLOSE, PING, PONG = range(5)
MAX_FRAME = 1 << 20
WATCHING = 3
SHOW_NAME, SHOW_DETAILS = 0, 2     # qué línea sale junto al nombre de la persona


class DiscordRefused(OSError):
    """Discord está abierto, pero no acepta esta aplicación."""


class DiscordLink:
    def __init__(self, app_id, open_pipe=NamedPipe):
        self._app_id = str(app_id)
        self._open = open_pipe
        self._pipe = None

    @property
    def is_open(self):
        return self._pipe is not None

    def connect(self):
        """Busca Discord. OSError si no está abierto."""
        self.close()
        for number in range(10):
            try:
                self._pipe = self._open(f"discord-ipc-{number}")
            except OSError:
                continue
            try:
                self._send(HANDSHAKE, {"v": 1, "client_id": self._app_id})
                code, answer = self._receive()
            except (OSError, ValueError):
                self.close()
                continue
            if code == FRAME and answer.get("evt") == "READY":
                return
            self.close()
            raise DiscordRefused(str(answer.get("message") or "no acepta la conexión"))
        raise OSError("Discord no está abierto")

    def show(self, activity):
        """Pone la tarjeta, o la quita con None. Devuelve lo que Discord dice que enseña."""
        if not self._pipe:
            raise OSError("sin conexión")
        nonce = str(uuid.uuid4())
        try:
            self._send(FRAME, {"cmd": "SET_ACTIVITY", "args": {"pid": os.getpid(), "activity": activity}, "nonce": nonce})
            for _ in range(20):
                code, answer = self._receive()
                if code == PING:
                    self._send(PONG, answer)
                elif code == CLOSE:
                    raise OSError(str(answer.get("message") or "Discord ha cerrado la conexión"))
                elif answer.get("nonce") == nonce:
                    if answer.get("evt") == "ERROR":
                        raise DiscordRefused(str((answer.get("data") or {}).get("message") or "tarjeta rechazada"))
                    return answer.get("data") or {}
            raise OSError("Discord no contesta")
        except DiscordRefused:
            raise
        except (OSError, ValueError) as exc:
            self.close()
            raise OSError(str(exc)) from exc

    def close(self):
        """Al cerrar, Discord quita la tarjeta solo."""
        if self._pipe:
            self._pipe.close()
            self._pipe = None

    def _send(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self._pipe.write(struct.pack("<II", code, len(body)) + body)

    def _receive(self):
        code, size = struct.unpack("<II", self._pipe.read(8))
        if size > MAX_FRAME:
            raise OSError("respuesta demasiado grande")
        answer = json.loads(self._pipe.read(size))
        return code, answer if isinstance(answer, dict) else {}
