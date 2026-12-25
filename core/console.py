"""Salida de mensajes que admite cualquier texto, también sin consola."""
import os
import sys


def accept_any_text():
    """Evita que un título con emojis corte lo que se esté haciendo solo por escribirlo.

    Abierto con pythonw no hay consola, y pywebview pone en su lugar una salida que solo entiende
    letras occidentales: el primer emoji lanzaba un error en mitad de la descarga.
    """
    for name in ("stdout", "stderr"):
        stream = getattr(sys, name)
        if stream is None:
            setattr(sys, name, open(os.devnull, "w", encoding="utf-8", errors="replace"))
        elif hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
