"""Abre programas ajenos (el reproductor, el navegador, el Explorador) sin que se lleven nada de Aurion.

PyInstaller añade la carpeta de Aurion a donde Windows busca librerías, y los programas que abre la heredan. mpv
cogía de ahí VCRUNTIME140.dll: al instalar una versión nueva Windows lo daba por parte de Aurion y lo cerraba.
"""
import contextlib
import ctypes
import os
import subprocess
import sys
import threading

from .update_swap import clean_environment

_lock = threading.Lock()


@contextlib.contextmanager
def _without_our_libraries():
    if sys.platform != "win32":
        yield
        return
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetDllDirectoryW.argtypes = [ctypes.c_uint32, ctypes.c_wchar_p]
    kernel.SetDllDirectoryW.argtypes = [ctypes.c_wchar_p]
    with _lock:
        ours = ctypes.create_unicode_buffer(32768)
        kernel.GetDllDirectoryW(len(ours), ours)
        kernel.SetDllDirectoryW(None)
        try:
            yield
        finally:
            kernel.SetDllDirectoryW(ours.value or None)


def open_path(target):
    """Como un doble clic: el archivo, la carpeta o la dirección con su programa de siempre."""
    with _without_our_libraries():
        os.startfile(target)


def show_in_folder(path):
    """Abre la carpeta de `path` con él marcado, en el gestor de archivos que se use. No espera a que se abra."""
    path = os.path.normpath(os.path.abspath(path))

    def show():
        try:
            _select(path)
        except OSError as exc:
            print(f"[Carpetas] {exc}")
            # Las comillas, solo en la ruta: con una lista, Python envuelve también `/select,` si hay un espacio
            # y Windows abre Documentos
            launch(f'explorer.exe /select,"{path}"')

    thread = threading.Thread(target=show, daemon=True)
    thread.start()
    return thread


def _select(path):
    """La función de Windows para esto. Con `/select,` RustyFiles no marca el archivo en una carpeta que no conocía."""
    shell, ole = ctypes.OleDLL("shell32"), ctypes.OleDLL("ole32")
    shell.SHParseDisplayName.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p), ctypes.c_ulong, ctypes.c_void_p]
    shell.SHOpenFolderAndSelectItems.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_void_p, ctypes.c_ulong]
    free = ctypes.WinDLL("ole32").CoTaskMemFree
    free.argtypes = [ctypes.c_void_p]
    item = ctypes.c_void_p()
    ole.CoInitializeEx(None, 2)
    try:
        shell.SHParseDisplayName(path, None, ctypes.byref(item), 0, None)
        with _without_our_libraries():
            shell.SHOpenFolderAndSelectItems(item, 0, None, 0)
    finally:
        free(item)
        ctypes.WinDLL("ole32").CoUninitialize()


def launch(command, **options):
    with _without_our_libraries():
        return subprocess.Popen(command, env=clean_environment(), **options)
