"""Descarga directa por trozos cortos, cada uno con su propia conexión.

Varios servidores dan los primeros megas de cada conexión a toda velocidad y luego la
frenan. Pedir trozos pequeños con conexiones nuevas mantiene el ritmo sin abrir más
conexiones a la vez de las que ya usaba aria2.
"""
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
import http.client
import re
import ssl
import threading
import time
import urllib.error
import urllib.request

from .validation import is_http_url

BLOCK_SIZE = 256 * 1024
RETRY_BASE_SECONDS = 0.25
MAX_RENEWALS = 12
MIN_PIECE = 1024 * 1024
MAX_PIECE = 32 * 1024 * 1024
REFUSED_PAUSE = 3       # segundos que descansa una conexión que el servidor no admite
MAX_REFUSALS = 3        # si la rechaza tantas veces seguidas, sobra: siguen las demás
DENIED_RETRIES = 2      # lo que insiste la única que queda antes de dar el enlace por muerto
MAX_FILE_BYTES = 100 * 1024 * 1024 * 1024
_CONTENT_RANGE = re.compile(r"bytes\s+(\d+)-(\d+)/(\d+)", re.IGNORECASE)
_FATAL_STATUS = {400, 401, 403, 404, 410, 416}
_DENIED_STATUS = {403, 404, 410}


class RangeDownloadError(Exception):
    """El servidor no permite bajar el archivo por trozos o ha dejado de responder."""


class RangeDownloadCancelled(Exception):
    """El usuario ha cancelado la descarga."""


def _open_range(url, headers, start, end, timeout, context):
    request = urllib.request.Request(url, headers={
        **headers, "Range": f"bytes={start}-{end}", "Accept-Encoding": "identity",
    })
    response = urllib.request.urlopen(request, timeout=timeout, context=context)
    try:
        if not is_http_url(response.geturl()):
            raise RangeDownloadError("El servidor redirigió a una dirección no permitida.")
        match = _CONTENT_RANGE.match(response.headers.get("Content-Range") or "")
        if response.status != 206 or not match or int(match.group(1)) != start:
            raise RangeDownloadError("El servidor no admite descargas por trozos.")
        return response, int(match.group(3))
    except BaseException:
        response.close()
        raise


def download_in_ranges(
    url,
    headers,
    output_file,
    connections=4,
    chunk_size=8 * 1024 * 1024,
    on_progress=None,
    is_cancelled=None,
    timeout=15,
    max_retries=5,
    rate_limit=None,
    span=None,
    renew=None,
    piece_seconds=None,
):
    """Guarda `url` en `output_file` y devuelve su tamaño, o lanza una excepción.

    `span` (primer byte, último byte) guarda solo esa parte del archivo. `renew` recibe la
    dirección que el servidor acaba de denegar y devuelve otra del mismo archivo.

    Con `piece_seconds` cada conexión pide trozos que le duren más o menos eso: pequeños si va
    lenta, grandes si va rápida. Las que acaban ayudan a las que siguen, así que no se queda una
    sola conexión arrastrando el final.
    """
    origin = span[0] if span else 0
    context = ssl.create_default_context()
    is_cancelled = is_cancelled or (lambda: False)
    stop = threading.Event()
    lock = threading.Lock()
    received = 0
    next_slot = 0.0
    renewals = 0
    source_url = url

    def throttle(size):
        """Reparte `rate_limit` (bytes por segundo) entre todas las conexiones."""
        nonlocal next_slot
        with lock:
            next_slot = max(next_slot, time.monotonic()) + size / rate_limit
            delay = next_slot - time.monotonic()
        if delay > 0:
            stop.wait(delay)

    def check_stop():
        if is_cancelled():
            stop.set()
            raise RangeDownloadCancelled()
        if stop.is_set():
            raise RangeDownloadError("Descarga interrumpida.")

    renewal_lock = threading.Lock()

    def renewed(denied):
        """Dirección nueva para seguir donde se quedó, o None si ya no hay remedio."""
        nonlocal renewals, source_url
        with renewal_lock:
            if source_url != denied:
                return source_url          # otra conexión ya la ha cambiado
            if renew is None or renewals >= MAX_RENEWALS:
                return None
            check_stop()
            renewals += 1
            source_url = renew(denied) or denied
            return source_url if source_url != denied else None

    returned = []            # partes que una conexión ha dejado para otra
    cursor = 0
    busy = waiting = 0
    last_accepted = 0.0

    def take(size):
        """Siguiente parte por bajar, None si ya están todas repartidas."""
        nonlocal cursor, busy
        with lock:
            if returned:
                start, end = returned.pop()
                if piece_seconds and end - start + 1 > size + MIN_PIECE:
                    returned.append((start + size, end))
                    end = start + size - 1
            elif cursor <= last:
                start, end = cursor, min(cursor + size - 1, last)
                cursor = end + 1
            else:
                return None
            busy += 1
            return start, end

    def give_back(start, end):
        with lock:
            returned.append((start, end))

    def shorten(position, end, began):
        """Deja parte de lo que queda si hay conexiones paradas o si esta se ha vuelto muy lenta."""
        rest = end - position + 1
        if rest <= MIN_PIECE:
            return end
        if time.monotonic() - began > piece_seconds * 3:
            give_back(position, end)
            return position - 1
        with lock:
            if waiting > len(returned) and rest > 2 * MIN_PIECE:
                middle = position + rest // 2
                returned.append((middle, end))
                return middle - 1
        return end

    def work(piece=None, response=None):
        nonlocal busy, waiting
        size = chunk_size
        refusals, refused_at = 0, None
        with open(output_file, "r+b") as output:
            while True:
                piece = piece or take(size)
                if piece is None:
                    with lock:
                        if not busy and not returned:
                            return
                        waiting += 1
                    try:
                        check_stop()
                        stop.wait(0.1)
                    finally:
                        with lock:
                            waiting -= 1
                    continue
                began = time.monotonic()
                try:
                    done = fetch(output, *piece, response, refused_at)
                finally:
                    with lock:
                        busy -= 1
                piece = response = None
                if done is None:
                    refusals += 1
                    refused_at = time.monotonic()
                    if refusals >= MAX_REFUSALS:
                        return
                    stop.wait(REFUSED_PAUSE)
                    continue
                refusals, refused_at = 0, None
                if piece_seconds:
                    pace = done / max(0.001, time.monotonic() - began)
                    size = int(max(MIN_PIECE, min(MAX_PIECE, pace * piece_seconds)))

    def is_one_too_many(refused_at):
        """
        Si las demás siguen, lo normal es que sobre esta conexión. Si al volver a probar el servidor
        no ha admitido a ninguna otra, es el enlace lo que ha caducado.
        """
        with lock:
            return busy > 1 and (refused_at is None or last_accepted > refused_at)

    def is_alone():
        with lock:
            return busy <= 1

    def fetch(output, start, end, response=None, refused_at=None):
        """Baja una parte y devuelve cuánto ha guardado; None si el servidor no admite más conexiones."""
        nonlocal received, last_accepted
        began = time.monotonic()
        position = start
        failures = 0
        output.seek(start - origin)
        while position <= end:
            check_stop()
            before = position
            address = source_url
            try:
                if response is None:
                    response, seen_total = _open_range(
                        address, headers, position, end, timeout, context
                    )
                    if seen_total != total:
                        raise RangeDownloadError("El archivo ha cambiado durante la descarga.")
                    with lock:
                        last_accepted = time.monotonic()
                with response:
                    while position <= end:
                        block = response.read(min(BLOCK_SIZE, end - position + 1))
                        if not block:
                            break
                        output.write(block)
                        position += len(block)
                        with lock:
                            received += len(block)
                        if rate_limit:
                            throttle(len(block))
                        check_stop()
                        if piece_seconds:
                            end = shorten(position, end, began)
                if position <= end:
                    raise ConnectionError("El servidor cortó el trozo antes de tiempo.")
            except urllib.error.HTTPError as error:
                error.close()
                if piece_seconds and error.code in _DENIED_STATUS and is_one_too_many(refused_at):
                    give_back(position, end)
                    return None
                if error.code in _DENIED_STATUS and renewed(address):
                    continue
                if piece_seconds and error.code in _DENIED_STATUS and not is_alone():
                    give_back(position, end)
                    return None
                # El servidor puede contar todavía las conexiones que acaban de cerrarse
                may_pass = piece_seconds and error.code in _DENIED_STATUS and failures < DENIED_RETRIES
                if error.code in _FATAL_STATUS and not may_pass:
                    raise RangeDownloadError(f"El servidor respondió {error.code}.") from error
                failures += 1
            except (OSError, http.client.HTTPException):
                failures = 1 if position > before else failures + 1
            finally:
                response = None
            if position <= end:
                if failures > max_retries:
                    raise RangeDownloadError("El servidor ha dejado de responder.")
                if failures and stop.wait(min(4, RETRY_BASE_SECONDS * 2 ** failures)):
                    check_stop()
        return position - start

    check_stop()
    first_end = origin + chunk_size - 1
    if span:
        first_end = min(first_end, span[1])
    while True:
        try:
            first, total = _open_range(source_url, headers, origin, first_end, timeout, context)
            break
        except (OSError, http.client.HTTPException) as error:
            denied = isinstance(error, urllib.error.HTTPError) and error.code in _DENIED_STATUS
            if not denied or not renewed(source_url):
                raise RangeDownloadError(f"No se pudo iniciar la descarga por trozos: {error}") from error
    if not 0 < total <= MAX_FILE_BYTES:
        first.close()
        raise RangeDownloadError("El tamaño del archivo no es válido.")

    last = min(span[1], total - 1) if span else total - 1
    size = last - origin + 1
    if renew is None:
        source_url = first.geturl()
    with open(output_file, "wb") as output:
        output.truncate(size)

    samples = [(time.monotonic(), 0)]

    def report():
        if not on_progress:
            return
        now = time.monotonic()
        with lock:
            done = received
        samples.append((now, done))
        while len(samples) > 2 and now - samples[1][0] >= 2:
            samples.pop(0)
        elapsed = now - samples[0][0]
        on_progress(done, size, (done - samples[0][1]) / elapsed if elapsed > 0 else 0)

    first_piece = (origin, min(first_end, last))
    cursor = first_piece[1] + 1
    busy = 1
    last_accepted = time.monotonic()
    executor = ThreadPoolExecutor(max_workers=max(1, connections), thread_name_prefix="Aurion-Range")
    try:
        pending = {executor.submit(work, first_piece, first)}
        pending.update(executor.submit(work) for _ in range(1, max(1, connections)))
        while pending:
            finished, pending = wait(pending, timeout=0.3, return_when=FIRST_COMPLETED)
            for future in finished:
                future.result()
            report()
    finally:
        stop.set()
        executor.shutdown(wait=True, cancel_futures=True)

    if received != size:
        raise RangeDownloadError("La descarga ha quedado incompleta.")
    return size
