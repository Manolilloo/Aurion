"""Ejecuta aria2 leyendo su avance en directo y parándolo al cancelar.

Cuando es yt-dlp quien lanza aria2 no llega ningún aviso hasta que termina.
"""
import os
import re
import subprocess
import sys
import threading

MIN_VIDEO_BYTES = 1024 * 1024
_READOUT = re.compile(rb"\[#[0-9a-f]+ (\d+)B/(\d+)B[^\]]*\]")
_SPEED = re.compile(rb" DL:(\d+)B")


class Aria2DownloadError(Exception):
    """aria2 no ha podido completar la descarga."""


class Aria2DownloadCancelled(Exception):
    """El usuario ha cancelado la descarga."""


def parse_readout(output):
    """Devuelve (bytes bajados, total, velocidad) del último aviso completo, o None."""
    matches = list(_READOUT.finditer(output))
    if not matches or int(matches[-1].group(2)) <= 0:
        return None
    speed = _SPEED.search(matches[-1].group(0))
    return int(matches[-1].group(1)), int(matches[-1].group(2)), int(speed.group(1)) if speed else 0


def download_with_aria2(
    aria2_path, url, headers, output_file, options=(), on_progress=None, is_cancelled=None
):
    """Guarda `url` en `output_file` y devuelve su tamaño, o lanza una excepción."""
    is_cancelled = is_cancelled or (lambda: False)
    folder, name = os.path.split(os.path.abspath(output_file))
    command = [aria2_path, "--no-conf"]
    command += [option for option in options if not option.startswith("--header")]
    command += [f"--header={key}: {value}" for key, value in headers.items()]
    command += [
        "--summary-interval=0", "--console-log-level=error", "--download-result=hide",
        "--show-console-readout=true", "--human-readable=false", "--enable-color=false",
        "--allow-overwrite=true", "--auto-file-renaming=false", "--always-resume=false",
        # Si Aurion se cierra, aria2 no se queda bajando por su cuenta.
        f"--stop-with-process={os.getpid()}",
        "--dir", folder + os.path.sep, "--out", "./" + name, "--", url,
    ]
    if is_cancelled():
        raise Aria2DownloadCancelled()

    process = subprocess.Popen(
        command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        creationflags=0x08000000 if sys.platform == "win32" else 0,
    )
    latest = None
    changed = threading.Condition()
    tail = b""

    def read_output():
        nonlocal latest, tail
        while True:
            data = os.read(process.stdout.fileno(), 4096)
            if not data:
                return
            tail = (tail + data)[-8192:]
            progress = parse_readout(tail)
            if progress:
                with changed:
                    latest = progress
                    changed.notify()

    reader = threading.Thread(target=read_output, name="Aurion-aria2", daemon=True)
    reader.start()
    reported = None
    try:
        while process.poll() is None:
            if is_cancelled():
                raise Aria2DownloadCancelled()
            with changed:
                if latest == reported:
                    changed.wait(0.2)
                current = latest
            if current != reported:
                reported = current
                if on_progress:
                    on_progress(*current)
    finally:
        if process.poll() is None:
            process.kill()
        process.wait()
        reader.join(timeout=2)
        process.stdout.close()

    if process.returncode != 0:
        raise Aria2DownloadError(f"aria2 terminó con el código {process.returncode}.")
    size = os.path.getsize(output_file) if os.path.isfile(output_file) else 0
    if size < MIN_VIDEO_BYTES:
        raise Aria2DownloadError("El servidor no ha devuelto un vídeo.")
    return size
