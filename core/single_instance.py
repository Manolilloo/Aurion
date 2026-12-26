"""Un solo Aurion abierto por usuario: abrirlo otra vez saca la ventana que ya había.

El primero se queda con un nombre de Windows y escucha. El segundo le avisa, espera a que conteste
y se cierra antes de cargar nada. Con dos abiertos, solo el primero recibía a la extensión.
"""
import ctypes
import hashlib
import os
import sys
import threading
import time

ANSWER_SECONDS = 8      # uno que no contesta en este tiempo está colgado: se abre otro
_ASK_AGAIN_MS = 250
_ALREADY_EXISTS = 183
_SIGNALED = 0
_ANY_PROCESS = 0xFFFFFFFF


def _kernel():
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.restype = kernel32.CreateEventW.restype = ctypes.c_void_p
    kernel32.CreateMutexW.argtypes = (ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p)
    kernel32.CreateEventW.argtypes = (ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_wchar_p)
    kernel32.WaitForSingleObject.argtypes = (ctypes.c_void_p, ctypes.c_ulong)
    kernel32.SetEvent.argtypes = kernel32.ResetEvent.argtypes = kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)
    return kernel32


class SingleInstance:
    def __init__(self, data_dir):
        # Cada carpeta de datos es un Aurion distinto: las copias de prueba no molestan al instalado
        key = hashlib.sha256(os.path.normcase(os.path.realpath(data_dir)).encode("utf-8")).hexdigest()[:16]
        self._name = f"Local\\Aurion-{key}"
        self._kernel = _kernel() if sys.platform == "win32" else None
        self._mutex = self._ask = self._reply = None
        self._listener = None
        self._is_listening = False
        self._show = None
        self._is_wanted = False
        self._lock = threading.Lock()

    def claim(self, seconds=ANSWER_SECONDS):
        """True si este Aurion debe abrirse. False si ya había otro y ha salido delante."""
        if self._kernel is None:
            return True
        self._ask = self._kernel.CreateEventW(None, False, False, f"{self._name}-ask")
        self._reply = self._kernel.CreateEventW(None, False, False, f"{self._name}-reply")
        if not self._ask or not self._reply:
            return True
        deadline = time.monotonic() + seconds
        while not self._take_name():
            if time.monotonic() > deadline:
                return True
            # Quien acaba de abrir la persona puede ceder el paso; un programa de fondo, no
            ctypes.windll.user32.AllowSetForegroundWindow(_ANY_PROCESS)
            self._kernel.SetEvent(self._ask)
            if self._kernel.WaitForSingleObject(self._reply, _ASK_AGAIN_MS) == _SIGNALED:
                return False
            # Sin respuesta: está cerrándose y soltará el nombre, o aún arranca y contestará
        self._kernel.ResetEvent(self._ask)
        self._is_listening = True
        self._listener = threading.Thread(target=self._listen, name="Aurion-Instance", daemon=True)
        self._listener.start()
        return True

    def _take_name(self):
        ctypes.set_last_error(0)
        mutex = self._kernel.CreateMutexW(None, False, self._name)
        if mutex and ctypes.get_last_error() != _ALREADY_EXISTS:
            self._mutex = mutex
            return True
        if mutex:
            self._kernel.CloseHandle(mutex)
        return False

    def _listen(self):
        while self._is_listening:
            if self._kernel.WaitForSingleObject(self._ask, _ASK_AGAIN_MS) != _SIGNALED or not self._is_listening:
                continue
            self._kernel.SetEvent(self._reply)
            with self._lock:
                show, self._is_wanted = self._show, self._show is None
            if show:
                self._bring(show)

    @staticmethod
    def _bring(show):
        try:
            show()
        except Exception as error:
            print(f"[Core] No se pudo poner Aurion delante: {error}")

    def on_ask(self, show):
        """Cómo sacar la ventana. Si alguien lo pidió mientras arrancaba, se hace ya."""
        with self._lock:
            self._show, is_wanted, self._is_wanted = show, self._is_wanted, False
        if is_wanted:
            self._bring(show)

    def stop_answering(self):
        """La ventana se ha cerrado: quien llegue ahora espera a que se suelte el nombre y se abre."""
        self._is_listening = False

    def release(self):
        self.stop_answering()
        if self._mutex:
            self._kernel.CloseHandle(self._mutex)
            self._mutex = None
