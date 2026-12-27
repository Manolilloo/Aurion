import os
import sys

from core.console import accept_any_text

accept_any_text()  # antes de que nadie escriba nada

# Relevo de una actualización: solo cambia carpetas, así que ni ventana ni nada más
if __name__ == '__main__' and '--finish-update' in sys.argv[1:2]:
    from core.update_swap import main as finish_update
    sys.exit(finish_update(sys.argv[2:]))

# La extensión pide abrir Aurion: también se atiende sin cargar nada más
if __name__ == '__main__' and sys.argv[1:2] and sys.argv[1].startswith('chrome-extension://'):
    from core import browser_launch
    sys.exit(browser_launch.main() if browser_launch.is_browser_call(sys.argv[1:]) else 1)

from core.paths import get_app_data_dir
from core.single_instance import SingleInstance

# Si ya hay un Aurion abierto, sale el que había. El que releva a una actualización se abre siempre
instance = SingleInstance(get_app_data_dir())
if __name__ == '__main__' and not instance.claim() and '--updated' not in sys.argv[1:2]:
    sys.exit(0)

# Sincronización nativa a los Hz del monitor (165 Hz) sin saturar la CPU
os.environ['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = (
    '--enable-gpu-rasterization '
    '--enable-zero-copy '
    '--ignore-gpu-blocklist '
    '--canvas-oop-rasterization '
    '--enable-features=VaapiVideoDecoder '
    '--disk-cache-size=80000000 '
    '--js-flags=--expose-gc '
    # El motor de dibujo nuevo de Chromium gasta unos 100 MB más de gráfica para lo mismo
    '--disable-features=SkiaGraphite,ElasticOverscroll'
)

import bottle
import ctypes
import webview
from core.bridge import AurionBridge
from core.browser_launch import FROM_BROWSER, register_installed
from core.web_cache import always_check_files, drop_old_pages
from core.window_frame import restore_size

def get_base_dir():
    if getattr(sys, 'frozen', False):
        return getattr(sys, '_MEIPASS', os.path.dirname(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))

BASE_DIR = get_base_dir()

# Forzar ID de aplicación en Windows para que la barra de tareas fije el icono propio y no el de Python
try:
    myappid = 'manolilloo.aurion.desktop'
    ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(myappid)
except Exception:
    pass

def set_window_icon():
    """Fuerza el icono directamente en el HWND nativo de Windows."""
    try:
        candidates = [
            os.path.join(BASE_DIR, "assets", "icon.ico"),
            os.path.join(BASE_DIR, "icon.ico"),
            os.path.join(os.path.dirname(sys.executable), "_internal", "assets", "icon.ico"),
            os.path.join(os.path.dirname(sys.executable), "assets", "icon.ico")
        ]
        ico_path = next((p for p in candidates if os.path.exists(p)), None)
        if not ico_path:
            return

        # A 125 % o 150 % Windows pide iconos mayores que 32 y 16: con el tamaño justo no se ven borrosos
        big, small = (ctypes.windll.user32.GetSystemMetrics(metric) for metric in (11, 49))
        hicon_big = ctypes.windll.user32.LoadImageW(None, ico_path, 1, big, big, 0x00000010)
        hicon_small = ctypes.windll.user32.LoadImageW(None, ico_path, 1, small, small, 0x00000010)

        WM_SETICON = 0x0080

        EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        current_pid = os.getpid()

        def enum_windows_callback(hwnd, lParam):
            lpdwProcessId = ctypes.c_ulong()
            ctypes.windll.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(lpdwProcessId))
            if lpdwProcessId.value == current_pid:
                if hicon_big:
                    ctypes.windll.user32.SendMessageW(hwnd, WM_SETICON, 1, hicon_big)
                if hicon_small:
                    ctypes.windll.user32.SendMessageW(hwnd, WM_SETICON, 0, hicon_small)
            return True

        ctypes.windll.user32.EnumWindows(EnumWindowsProc(enum_windows_callback), 0)
    except Exception:
        pass

def on_loaded(window, bridge, helper_pid):
    import threading
    threading.Timer(0.3, set_window_icon).start()
    instance.on_ask(bridge.bring_forward)
    bridge.updater.start(helper_pid)
    register_installed(get_app_data_dir())

def restored_screen(bridge, was_updated):
    """Tamaño, sitio y telón con los que abrir: los de antes si Aurion se acaba de actualizar."""
    screen = bridge.updater.take_screen()
    place = {'width': 1320, 'height': 780, 'background_color': '#06090e'}
    if not was_updated or not screen:
        return 'frontend/index.html', place, False
    if all(isinstance(screen.get(key), int) for key in ('x', 'y', 'width', 'height')):
        place.update({key: screen[key] for key in ('x', 'y', 'width', 'height')})
    look = screen.get('look', {})
    place['background_color'] = look.get('paper', place['background_color'])
    look = '&'.join(f'{name}={value[1:]}' for name, value in look.items())
    return f"frontend/index.html#updated={screen.get('from')}&{look}", place, screen.get('maximized') is True

def main():
    was_updated = '--updated' in sys.argv[1:2]
    helper_pid = int(sys.argv[2]) if was_updated and sys.argv[2:3] and sys.argv[2].isdigit() else 0
    bridge = AurionBridge()
    page, place, bridge._starts_maximized = restored_screen(bridge, was_updated)

    window = webview.create_window(
        'Aurion',
        page,
        js_api=bridge,
        **place,
        frameless=True,
        easy_drag=False,
        resizable=True,
        min_size=(940, 650),  # media pantalla de 1920
    )
    bridge.set_window(window)
    bridge._came_from_browser = FROM_BROWSER in sys.argv[1:2]
    window.events.closed += instance.stop_answering
    if 'x' in place:
        window.events.before_show += lambda: restore_size(window, place['width'], place['height'])

    # Con carpeta propia, el volumen, los colores y lo que prepara la tarjeta gráfica sirven para la
    # próxima vez. En privado se rehacía todo en cada arranque y la ventana se trababa al abrir
    storage = os.path.join(get_app_data_dir(), 'webview')
    always_check_files(bottle)
    drop_old_pages(storage)
    webview.start(
        on_loaded, (window, bridge, helper_pid), gui='edgechromium', debug=False, http_port=8085,
        private_mode=False, storage_path=storage
    )

    # Liberar el puerto local también cuando la ventana se cierra desde Windows.
    try:
        bridge.stop_internal_server()
    except Exception:
        pass
    bridge.tray.remove()
    bridge.presence.stop()
    instance.release()  # con la ventana cerrada y el puerto libre ya se puede abrir otro

    # Limpieza final una vez que la ventana se ha destruido
    try:
        dl = getattr(bridge, 'downloader', None) or getattr(bridge, '_downloader', None)
        if dl:
            dl.cleanup_all_temp()  # Cancela el lote activo y difiere la limpieza de sus temporales
    except Exception:
        pass

    # Si hay una versión nueva lista, se pone ahora que la ventana ya no está
    if bridge.updater.hand_over():
        os._exit(0)

if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Recién actualizado y no arranca: se sale sin avisos y el relevo recupera la versión anterior
        if '--updated' in sys.argv[1:2]:
            os._exit(3)
        raise
