"""Que la ventana use siempre los archivos de esta versión y no los que guardó de otra."""
import functools
import os
import shutil
import time

_MARK = "aurion-pages.txt"


def always_check_files(bottle):
    """Obliga a preguntar por cada archivo antes de usar el guardado.

    pywebview pide que no se guarde nada, pero bottle descarta esas cabeceras al responder con un
    archivo. Sin ellas, el navegador interno daba por bueno durante días lo de la versión anterior.
    """
    send = bottle.static_file
    if getattr(send, "checks_files", False):
        return

    @functools.wraps(send)
    def static_file(*args, **kwargs):
        response = send(*args, **kwargs)
        response.set_header("Cache-Control", "no-cache")
        return response

    static_file.checks_files = True
    bottle.static_file = static_file


def drop_old_pages(storage_path, wait=3.0):
    """Tira una sola vez lo guardado sin esa orden. No toca ajustes, sesiones ni la gráfica."""
    mark = os.path.join(storage_path, _MARK)
    if os.path.exists(mark):
        return False
    cache = os.path.join(storage_path, "EBWebView", "Default", "Cache")
    deadline = time.monotonic() + wait
    # Al actualizarse, la ventana anterior puede tardar un momento en soltar los archivos
    while os.path.isdir(cache):
        shutil.rmtree(cache, ignore_errors=True)
        if not os.path.isdir(cache):
            break
        if time.monotonic() >= deadline:
            return False  # se vuelve a intentar la próxima vez
        time.sleep(0.1)
    try:
        os.makedirs(storage_path, exist_ok=True)
        with open(mark, "w", encoding="utf-8") as file:
            file.write("1\n")
    except OSError:
        pass
    return True
