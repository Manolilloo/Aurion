"""Pasa al español las sinopsis, que las guías de anime solo tienen en inglés.

MyMemory es gratuita y no pide clave. Solo recibe el resumen público del capítulo, nunca qué archivo es ni quién
lo ve. Cada texto se traduce una vez: queda guardado, y así tampoco se gasta su cupo diario.
"""
import html
import json
import re
import ssl
import time
import urllib.parse
import urllib.request

URL = "https://api.mymemory.translated.net/get?"
MAX_RESPONSE = 256 * 1024
MAX_TEXT = 240          # de sobra para el cartel de Discord. El tope del traductor es 500
RETRY_SECONDS = 1800    # sin red o sin cupo no se insiste


def shorten(text, limit=MAX_TEXT):
    """Las frases enteras que quepan; si no cabe ni la primera, cortada por una palabra."""
    text = " ".join(str(text or "").split())
    if len(text) <= limit:
        return text
    ends = [match.end() for match in re.finditer(r"[.!?…]['\"»”)]*(?=\s)", text[:limit + 1]) if match.end() > 40]
    return text[:ends[-1]] if ends else text[:limit].rsplit(" ", 1)[0].rstrip(" ,;:") + "…"


def ask_mymemory(text, timeout=6):
    address = URL + urllib.parse.urlencode({"langpair": "en|es", "mt": 1, "q": text})
    request = urllib.request.Request(address, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, context=ssl.create_default_context(), timeout=timeout) as response:
        answer = json.loads(response.read(MAX_RESPONSE).decode("utf-8"))
    translated = (answer.get("responseData") or {}).get("translatedText")
    # Sin cupo contesta con un aviso en el sitio de la traducción
    if str(answer.get("responseStatus")) != "200" or not isinstance(translated, str) or "MYMEMORY WARNING" in translated.upper():
        raise ValueError(f"no traduce ({answer.get('responseStatus')})")
    return " ".join(html.unescape(translated).split())


class Spanish:
    def __init__(self, db, ask=ask_mymemory, clock=time.monotonic):
        self._db, self._ask, self._clock = db, ask, clock
        self._known = {}
        self._wait_until = 0.0

    def of(self, text):
        """El texto, resumido y en español; "" mientras no se pueda traducir."""
        text = shorten(text)
        if len(text) < 20 or sum(char.isascii() for char in text) < len(text) * .8:
            return ""       # no hay nada que contar o no está en inglés
        if text not in self._known:
            saved = self._db.get_translation(text)
            if not saved:
                if self._clock() < self._wait_until:
                    return ""
                try:
                    saved = self._ask(text)
                except Exception as exc:
                    print(f"[Discord] Sinopsis sin traducir: {type(exc).__name__}: {exc}")
                    self._wait_until = self._clock() + RETRY_SECONDS
                    return ""
                self._db.save_translation(text, saved)
            self._known[text] = saved
        return self._known[text]
