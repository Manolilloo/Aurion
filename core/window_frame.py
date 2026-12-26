"""Ventana sin marco: estirarla, moverla, encajarla en los bordes y encogerla durante los tutoriales."""
import ctypes
import sys
import time
from ctypes import wintypes

EDGES = {"n", "s", "e", "w", "ne", "nw", "se", "sw"}

# Superficie a la que se reparte la interfaz maximizada: lo que sobre se gasta en verla más grande
COMFORTABLE_WIDTH = 1700
COMFORTABLE_HEIGHT = 940
MAX_ZOOM = 2.5

SNAP_EDGE = 6          # píxeles junto al borde de la pantalla que activan el encaje
SNAP_CORNER = 90
DRAG_START = 5         # lo que hay que mover el ratón para que sea arrastrar y no hacer clic
COMPANION_MARGIN = 20

_SWP_NOZORDER = 0x0004
_SWP_NOACTIVATE = 0x0010
_SWP_SHOWWINDOW = 0x0040
_MONITOR_DEFAULTTONEAREST = 2
_VK_LBUTTON = 0x01
_VK_RBUTTON = 0x02
_SM_SWAPBUTTON = 23
_SW_RESTORE = 9
_FLASH_UNTIL_SEEN = 0x0000000E  # FLASHW_TRAY | FLASHW_TIMERNOFG


def resized_rect(rect, edge, dx, dy, min_size):
    """Nuevo (izquierda, arriba, derecha, abajo) al mover `edge`; el lado contrario no se mueve."""
    left, top, right, bottom = rect
    min_width, min_height = min_size
    if "w" in edge:
        left = min(left + dx, right - min_width)
    if "e" in edge:
        right = max(right + dx, left + min_width)
    if "n" in edge:
        top = min(top + dy, bottom - min_height)
    if "s" in edge:
        bottom = max(bottom + dy, top + min_height)
    return left, top, right, bottom


def comfortable_zoom(width, height):
    """Aumento para una ventana maximizada de ese tamaño lógico, en pasos de 0,05 y nunca menor que 1."""
    zoom = min(width / COMFORTABLE_WIDTH, height / COMFORTABLE_HEIGHT)
    return max(1.0, min(MAX_ZOOM, int(zoom * 20 + 1e-6) / 20))


def follow_mouse_resize(window, edge):
    """Estira la ventana con el ratón hasta que se suelta el botón."""
    form = getattr(window, "native", None)
    if edge not in EDGES or form is None or sys.platform != "win32":
        return False
    user32 = ctypes.windll.user32
    hwnd = wintypes.HWND(form.Handle.ToInt64())
    min_size = (form.MinimumSize.Width, form.MinimumSize.Height)
    button = _VK_RBUTTON if user32.GetSystemMetrics(_SM_SWAPBUTTON) else _VK_LBUTTON

    rect = wintypes.RECT()
    start = wintypes.POINT()
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)) or not user32.GetCursorPos(ctypes.byref(start)):
        return False
    original = shown = (rect.left, rect.top, rect.right, rect.bottom)
    point = wintypes.POINT()
    while user32.GetAsyncKeyState(button) & 0x8000 and user32.IsWindow(hwnd):
        if user32.GetCursorPos(ctypes.byref(point)):
            target = resized_rect(original, edge, point.x - start.x, point.y - start.y, min_size)
            if target != shown:
                left, top, right, bottom = shown = target
                # Espera a que la ventana se pinte: así el tamaño nunca se adelanta al contenido
                user32.SetWindowPos(
                    hwnd, None, left, top, right - left, bottom - top, _SWP_NOZORDER | _SWP_NOACTIVATE
                )
        time.sleep(0.006)
    return True


def restore_size(window, width, height):
    """Tamaño exacto antes de enseñarse: al quitarle el marco, pywebview la deja algo más pequeña."""
    form = getattr(window, "native", None)
    if form is None or sys.platform != "win32":
        return
    from System.Drawing import Size
    scale = form.DeviceDpi / 96
    form.Size = Size(round(width * scale), round(height * scale))


def apply_zoom(window, is_maximized):
    """Agranda la interfaz si la ventana está maximizada y la devuelve a su tamaño si no."""
    form = getattr(window, "native", None)
    if form is None or sys.platform != "win32":
        return
    from System import Func, Type

    def change():
        zoom = 1.0
        if is_maximized:
            scale = form.DeviceDpi / 96
            zoom = comfortable_zoom(form.ClientSize.Width / scale, form.ClientSize.Height / scale)
        form.webview.ZoomFactor = zoom

    try:
        form.Invoke(Func[Type](change))
    except Exception as exc:
        print(f"[Ventana] No se pudo ajustar el tamaño de la interfaz: {exc}")


def save_memory(window, is_saving):
    """Pide al navegador interno que suelte la memoria que solo guarda por si acaso."""
    form = getattr(window, "native", None)
    if form is None or sys.platform != "win32":
        return False

    def change():
        from Microsoft.Web.WebView2.Core import CoreWebView2MemoryUsageTargetLevel as Level
        form.webview.CoreWebView2.MemoryUsageTargetLevel = Level.Low if is_saving else Level.Normal

    try:
        run_on_ui(form, change)
    except Exception as exc:
        print(f"[Ventana] No se pudo ajustar la memoria: {exc}")
        return False
    return True


# ---------------------------------------------------------------- mover y encajar en los bordes
def snap_zone(point, monitor, work, min_size):
    """Dónde encaja la ventana al soltarla en `point`: "max", (izq, arriba, der, abajo) o None.

    Los laterales dan media pantalla; las esquinas, un cuarto si Aurion cabe en él.
    """
    x, y = point
    left, top, right, bottom = monitor
    if not (left <= x < right and top <= y < bottom):
        return None
    is_left, is_right = x < left + SNAP_EDGE, x >= right - SNAP_EDGE
    if not (is_left or is_right):
        return "max" if y < top + SNAP_EDGE else None

    work_left, work_top, work_right, work_bottom = work
    width = min(max((work_right - work_left) // 2, min_size[0]), work_right - work_left)
    half_height = (work_bottom - work_top) // 2
    new_left, new_right = (work_left, work_left + width) if is_left else (work_right - width, work_right)
    if half_height >= min_size[1]:
        if y < top + SNAP_CORNER:
            return new_left, work_top, new_right, work_top + half_height
        if y >= bottom - SNAP_CORNER:
            return new_left, work_bottom - half_height, new_right, work_bottom
    return new_left, work_top, new_right, work_bottom


def rect_under_cursor(point, rect, size):
    """Ventana de tamaño `size` agarrada por el mismo punto (en proporción) que `rect`."""
    left, top, right, _bottom = rect
    grip = (point[0] - left) / max(1, right - left)
    new_left = round(point[0] - size[0] * min(1, max(0, grip)))
    return new_left, top, new_left + size[0], top + size[1]


class _MonitorInfo(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT), ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD)
    ]


def _edges(rect):
    return rect.left, rect.top, rect.right, rect.bottom


def _monitor_at(user32, point):
    user32.MonitorFromPoint.argtypes = [wintypes.POINT, wintypes.DWORD]
    user32.MonitorFromPoint.restype = wintypes.HMONITOR
    user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(_MonitorInfo)]
    info = _MonitorInfo(cbSize=ctypes.sizeof(_MonitorInfo))
    user32.GetMonitorInfoW(user32.MonitorFromPoint(point, _MONITOR_DEFAULTTONEAREST), ctypes.byref(info))
    return _edges(info.rcMonitor), _edges(info.rcWork)


def run_on_ui(form, action):
    """Ejecuta `action` en el hilo de la ventana y espera a que termine."""
    from System import Func, Type
    form.Invoke(Func[Type](action))


class SnapPreview:
    """Rectángulo translúcido que enseña dónde va a quedar la ventana."""

    def __init__(self, form):
        self._owner = form
        self._form = None
        self._shown = None

    def show(self, rect):
        if rect == self._shown:
            return
        self._shown = rect
        run_on_ui(self._owner, self._paint)

    def close(self):
        self._shown = None
        if self._form is not None:
            run_on_ui(self._owner, self._paint)
            self._form = None

    def _paint(self):
        if self._shown is None:
            if self._form is not None:
                self._form.Close()
                self._form = None
            return
        if self._form is None:
            self._form = self._create()
        left, top, right, bottom = self._shown
        # Justo detrás de Aurion y sin quitarle el foco
        ctypes.windll.user32.SetWindowPos(
            wintypes.HWND(self._form.Handle.ToInt64()), wintypes.HWND(self._owner.Handle.ToInt64()),
            left + 8, top + 8, right - left - 16, bottom - top - 16, _SWP_NOACTIVATE | _SWP_SHOWWINDOW
        )

    @staticmethod
    def _create():
        import clr
        clr.AddReference("System.Windows.Forms")
        clr.AddReference("System.Drawing")
        import System.Windows.Forms as WinForms
        from System.Drawing import Color
        form = WinForms.Form()
        form.FormBorderStyle = getattr(WinForms.FormBorderStyle, "None")
        form.StartPosition = WinForms.FormStartPosition.Manual
        form.ShowInTaskbar = False
        form.Enabled = False
        form.BackColor = Color.FromArgb(236, 231, 220)
        form.Opacity = 0.32
        hwnd = wintypes.HWND(form.Handle.ToInt64())
        try:  # esquinas redondeadas de Windows 11
            ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, 33, ctypes.byref(ctypes.c_int(2)), 4)
        except (AttributeError, OSError):
            pass
        return form


class WindowMover:
    """Mueve la ventana con el ratón y la encaja en los bordes, como el resto de aplicaciones."""

    def __init__(self):
        self._free_size = None     # tamaño que tenía antes de encajarla
        self._snapped = None       # rectángulo en el que se encajó

    def follow_mouse(self, window, is_maximized, can_snap=True):
        """Devuelve "max" si se ha soltado arriba para maximizar, y True si solo se ha movido."""
        form = getattr(window, "native", None)
        if form is None or sys.platform != "win32":
            return False
        user32 = ctypes.windll.user32
        hwnd = wintypes.HWND(form.Handle.ToInt64())
        button = _VK_RBUTTON if user32.GetSystemMetrics(_SM_SWAPBUTTON) else _VK_LBUTTON
        min_size = (form.MinimumSize.Width, form.MinimumSize.Height)
        rect, start, point = wintypes.RECT(), wintypes.POINT(), wintypes.POINT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(rect)) or not user32.GetCursorPos(ctypes.byref(start)):
            return False

        # Un clic o un doble clic no mueven nada: hace falta arrastrar un poco
        while True:
            if not user32.GetAsyncKeyState(button) & 0x8000 or not user32.IsWindow(hwnd):
                return False
            if user32.GetCursorPos(ctypes.byref(point)) and max(abs(point.x - start.x), abs(point.y - start.y)) > DRAG_START:
                break
            time.sleep(0.006)

        original = current = _edges(rect)
        if is_maximized:
            window.restore()
            user32.GetWindowRect(hwnd, ctypes.byref(rect))
            free = _edges(rect)
            current = rect_under_cursor((start.x, start.y), original, (free[2] - free[0], free[3] - free[1]))
        elif can_snap and self._free_size and original == self._snapped:
            current = rect_under_cursor((start.x, start.y), original, self._free_size)
        if can_snap:
            self._snapped = None
        left, top, right, bottom = current
        size = (right - left, bottom - top)

        preview = SnapPreview(form)
        shown = zone = None
        try:
            while user32.GetAsyncKeyState(button) & 0x8000 and user32.IsWindow(hwnd):
                if user32.GetCursorPos(ctypes.byref(point)):
                    target = (left + point.x - start.x, top + point.y - start.y)
                    if target != shown:
                        shown = target
                        user32.SetWindowPos(hwnd, None, *target, *size, _SWP_NOZORDER | _SWP_NOACTIVATE)
                    if can_snap:
                        monitor, work = _monitor_at(user32, point)
                        zone = snap_zone((point.x, point.y), monitor, work, min_size)
                        preview.show(work if zone == "max" else zone)
                time.sleep(0.006)
        finally:
            preview.close()

        if zone is None:
            return True
        self._free_size = size
        if zone == "max":
            if not is_maximized:  # al restaurar volverá a donde estaba
                back = original if size == (original[2] - original[0], original[3] - original[1]) else current
                monitor, _work = _monitor_at(user32, point)
                if monitor[0] <= back[0] < monitor[2] and monitor[1] <= back[1] < monitor[3]:
                    user32.SetWindowPos(hwnd, None, back[0], back[1], *size, _SWP_NOZORDER | _SWP_NOACTIVATE)
            return "max"
        user32.SetWindowPos(
            hwnd, None, zone[0], zone[1], zone[2] - zone[0], zone[3] - zone[1], _SWP_NOZORDER | _SWP_NOACTIVATE
        )
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        self._snapped = _edges(rect)
        return True


# ---------------------------------------------------------------- tarjeta flotante de los tutoriales
def companion_rect(work, width, height, scale):
    """Esquina inferior derecha del área de trabajo: deja libres la barra y los interruptores del navegador."""
    left, top, right, bottom = work
    margin = round(COMPANION_MARGIN * scale)
    width = min(round(width * scale), right - left - 2 * margin)
    height = min(round(height * scale), bottom - top - 2 * margin)
    return right - margin - width, bottom - margin - height, right - margin, bottom - margin


class Companion:
    """Encoge Aurion a una tarjeta que se queda por encima del navegador y luego lo deja como estaba."""

    def __init__(self):
        self._saved = None

    @property
    def is_on(self):
        return self._saved is not None

    def enter(self, window, width, height):
        form = getattr(window, "native", None)
        if form is None or sys.platform != "win32":
            return False

        def change():
            import System.Windows.Forms as WinForms
            from System.Drawing import Size
            area = WinForms.Screen.FromControl(form).WorkingArea
            if self._saved is None:
                is_maximized = form.WindowState == WinForms.FormWindowState.Maximized
                if form.WindowState != WinForms.FormWindowState.Normal:
                    form.WindowState = WinForms.FormWindowState.Normal
                self._saved = (form.Bounds, form.MinimumSize, is_maximized)
            form.MinimumSize = Size(0, 0)
            form.TopMost = True
            left, top, right, bottom = companion_rect(
                (area.Left, area.Top, area.Right, area.Bottom), width, height, form.DeviceDpi / 96
            )
            form.SetBounds(left, top, right - left, bottom - top)

        run_on_ui(form, change)
        return True

    def leave(self, window):
        form = getattr(window, "native", None)
        if form is None or self._saved is None:
            return False

        def change():
            import System.Windows.Forms as WinForms
            bounds, minimum, is_maximized = self._saved
            self._saved = None
            if form.WindowState != WinForms.FormWindowState.Normal:
                form.WindowState = WinForms.FormWindowState.Normal
            form.SetBounds(bounds.X, bounds.Y, bounds.Width, bounds.Height)
            form.MinimumSize = minimum
            if is_maximized:
                form.WindowState = WinForms.FormWindowState.Maximized
            form.TopMost = False  # se queda delante del navegador, pero ya se puede tapar
            form.Activate()

        run_on_ui(form, change)
        return True


def bring_to_front(window):
    """Pone la ventana delante de las demás con el tamaño que tenía, aunque estuviera minimizada."""
    form = getattr(window, "native", None)
    if form is None or sys.platform != "win32":
        return False

    def change():
        user32 = ctypes.windll.user32
        hwnd = wintypes.HWND(form.Handle.ToInt64())
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, _SW_RESTORE)
        # Windows no deja que un programa de fondo se cuele delante: encima de todo un instante, sí
        is_top_most = form.TopMost
        form.TopMost = True
        form.TopMost = is_top_most
        form.Activate()

    run_on_ui(form, change)
    return True


class _FlashInfo(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.UINT), ("hwnd", wintypes.HWND), ("dwFlags", wintypes.DWORD), ("uCount", wintypes.UINT), ("dwTimeout", wintypes.DWORD)]


def flash_taskbar(window):
    """Hace parpadear el botón de la barra de tareas hasta que se mire la ventana. No la pone delante."""
    form = getattr(window, "native", None)
    if form is None or sys.platform != "win32":
        return False

    def flash():
        user32 = ctypes.windll.user32
        hwnd = wintypes.HWND(form.Handle.ToInt64())
        if user32.GetForegroundWindow() != hwnd.value:
            user32.FlashWindowEx(ctypes.byref(_FlashInfo(ctypes.sizeof(_FlashInfo), hwnd, _FLASH_UNTIL_SEEN, 3, 0)))

    run_on_ui(form, flash)
    return True


def drag_path_out(window, path):
    """Empieza a arrastrar `path` como desde el Explorador. True si algún programa lo ha aceptado."""
    form = getattr(window, "native", None)
    if form is None or sys.platform != "win32":
        return False
    result = []

    def drag():
        import System.Windows.Forms as WinForms
        from System.Collections.Specialized import StringCollection
        files = StringCollection()
        files.Add(path)
        data = WinForms.DataObject()
        data.SetFileDropList(files)
        effects = WinForms.DragDropEffects
        result.append(form.DoDragDrop(data, effects.Copy | effects.Link) != getattr(effects, "None"))

    run_on_ui(form, drag)
    return bool(result and result[0])
