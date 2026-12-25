"""Pone la versión nueva en el sitio de la vieja.

Lo ejecuta una copia de Aurion que corre desde `.update/run`, cuando la ventana ya se ha
cerrado: renombra carpetas, sin copiar nada, sin consola y sin permisos especiales. Si algo
falla, o si la versión nueva no llega a abrirse, vuelve a dejar la anterior.
"""
import ctypes
import json
import os
import shutil
import subprocess
import sys
import time

FLAG = "--finish-update"
AFTER_FLAG = "--updated"
WORK_DIR = ".update"
EXE = "Aurion.exe"
PARTS = ("_internal", EXE)  # lo que forma una versión, en el orden en que se cambia
WAIT_FOR_CLOSE = 90
WAIT_FOR_START = 90
_SYNCHRONIZE = 0x00100000


def wait_for_exit(pid, seconds):
    """Espera a que termine un proceso. True si ya no está."""
    if sys.platform != "win32":
        return True
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    handle = kernel32.OpenProcess(_SYNCHRONIZE, False, int(pid))
    if not handle:
        return True
    try:
        return kernel32.WaitForSingleObject(handle, int(seconds * 1000)) == 0
    finally:
        kernel32.CloseHandle(handle)


def _rename(source, target, seconds):
    """Renombra insistiendo: un antivirus o un proceso que se cierra puede retener la carpeta."""
    deadline = time.monotonic() + seconds
    while True:
        try:
            os.rename(source, target)
            return
        except OSError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.15)


def swap(install, seconds=20):
    """Cambia la versión instalada por la preparada en `.update/new`. O todo o nada."""
    work = os.path.join(install, WORK_DIR)
    new, old = os.path.join(work, "new"), os.path.join(work, "old")
    if not all(os.path.exists(os.path.join(new, part)) for part in PARTS):
        raise FileNotFoundError("La versión preparada está incompleta.")
    shutil.rmtree(old, ignore_errors=True)
    os.makedirs(old, exist_ok=True)
    steps = [(os.path.join(install, part), os.path.join(old, part)) for part in PARTS]
    steps += [(os.path.join(new, part), os.path.join(install, part)) for part in PARTS]
    done = []
    try:
        for source, target in steps:
            _rename(source, target, seconds)
            done.append((source, target))
    except OSError:
        for source, target in reversed(done):
            _rename(target, source, seconds)
        raise


def undo(install, seconds=20):
    """Devuelve la versión anterior a su sitio después de un cambio completo."""
    work = os.path.join(install, WORK_DIR)
    old, failed = os.path.join(work, "old"), os.path.join(work, "failed")
    shutil.rmtree(failed, ignore_errors=True)
    os.makedirs(failed, exist_ok=True)
    for part in PARTS:
        _rename(os.path.join(install, part), os.path.join(failed, part), seconds)
        _rename(os.path.join(old, part), os.path.join(install, part), seconds)


def sync_extension(install):
    """El navegador lee la extensión de `extension/`, junto al programa: se pone al día archivo a archivo."""
    source = os.path.join(install, "_internal", "extension")
    target = os.path.join(install, "extension")
    if not os.path.isfile(os.path.join(source, "manifest.json")) or not os.path.isdir(target):
        return False
    wanted = set()
    # El manifiesto va el último: es lo que dice al navegador que hay versión nueva
    files = sorted(
        (os.path.relpath(os.path.join(folder, name), source) for folder, _, names in os.walk(source) for name in names),
        key=lambda name: name == "manifest.json",
    )
    for relative in files:
        wanted.add(os.path.normcase(relative))
        destination = os.path.join(target, relative)
        os.makedirs(os.path.dirname(destination), exist_ok=True)
        partial = destination + ".aurion-new"
        shutil.copyfile(os.path.join(source, relative), partial)
        os.replace(partial, destination)
    for folder, _, names in os.walk(target):
        for name in names:
            path = os.path.join(folder, name)
            if os.path.normcase(os.path.relpath(path, target)) not in wanted:
                os.remove(path)
    return True


def _set_installed_version(install, version):
    """Actualiza el número que Windows enseña en «Aplicaciones instaladas»."""
    try:
        import winreg
        root = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{E8D799B2-3A58-4C3A-9E5C-6E64B4D72A1B}_is1"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, root, 0, winreg.KEY_READ | winreg.KEY_SET_VALUE) as key:
            location = winreg.QueryValueEx(key, "InstallLocation")[0]
            if os.path.normcase(os.path.normpath(location)) != os.path.normcase(os.path.normpath(install)):
                return
            winreg.SetValueEx(key, "DisplayVersion", 0, winreg.REG_SZ, version)
    except (ImportError, OSError):
        pass


def clean_environment():
    """Variables para abrir otro Aurion: sin las que PyInstaller deja para sus propios hijos."""
    environment = {key: value for key, value in os.environ.items() if not key.startswith("_PYI")}
    environment["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    return environment


def start(executable, *arguments, cwd):
    """Abre un programa suelto, sin consola y sin heredar nada de este."""
    if sys.platform == "win32":
        ctypes.windll.kernel32.SetDllDirectoryW(None)
    return subprocess.Popen(
        [executable, *map(str, arguments)], cwd=cwd, env=clean_environment(), close_fds=True,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=0x08000000 if sys.platform == "win32" else 0,
    )


def _write_result(install, **result):
    with open(os.path.join(install, WORK_DIR, "result.json"), "w", encoding="utf-8") as file:
        json.dump(result, file)


def _has_started(process, alive, seconds):
    """True si la versión nueva avisa de que ya se ve en pantalla. Si se queda a medias, la cierra."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if os.path.exists(alive):
            return True
        if process.poll() is not None:
            return process.returncode == 0  # la ha cerrado la persona, no un fallo
        time.sleep(0.2)
    process.kill()
    process.wait()
    return False


def finish(install, pid, version, relaunch, launch=start, start_seconds=WAIT_FOR_START):
    """Todo el relevo. Devuelve True si ha quedado puesta la versión nueva."""
    executable = os.path.join(install, EXE)
    alive = os.path.join(install, WORK_DIR, "alive")
    if not wait_for_exit(pid, WAIT_FOR_CLOSE):
        return False  # sigue abierta: se intentará al cerrarla
    if os.path.exists(alive):
        os.remove(alive)
    try:
        swap(install)
    except OSError as error:
        _write_result(install, ok=False, version=version, error=f"swap: {error}")
        if relaunch:
            launch(executable, cwd=install)
        return False
    _write_result(install, ok=True, version=version)
    if relaunch:
        process = launch(executable, AFTER_FLAG, os.getpid(), cwd=install)
        if not _has_started(process, alive, start_seconds):
            undo(install)
            _write_result(install, ok=False, version=version, error=f"start: {process.returncode}")
            launch(executable, cwd=install)
            return False
    _set_installed_version(install, version)
    try:
        sync_extension(install)
    except OSError:
        pass  # Aurion la revisa otra vez al abrirse
    return True


def main(arguments):
    """`Aurion.exe --finish-update <carpeta> <pid> <versión> <1|0>`"""
    install, pid, version, relaunch = arguments
    os.chdir(os.path.dirname(os.path.abspath(sys.executable)))
    return 0 if finish(install, int(pid), version, relaunch == "1") else 1
