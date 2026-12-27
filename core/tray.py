"""Aurion escondido junto al reloj: sin ventana ni botón en la barra de tareas, con todo en marcha."""
import sys

from .window_frame import bring_to_front, run_on_ui


class Tray:
    """El icono solo está mientras la ventana está escondida."""

    def __init__(self, icon_path, on_exit, on_show=lambda: None):
        self._icon_path = icon_path
        self._on_exit, self._on_show = on_exit, on_show
        self._window = None
        self._icon = None
        self._was_maximized = False

    @property
    def is_hidden(self):
        return self._icon is not None and self._icon.Visible

    def hide(self, window):
        """Esconde la ventana. False si no se puede: entonces se minimiza como siempre."""
        form = getattr(window, "native", None)
        if form is None or sys.platform != "win32":
            return False
        self._window = window

        def change():
            import System.Windows.Forms as WinForms
            if self._icon is None:
                self._icon = self._create(WinForms)
            if form.WindowState != WinForms.FormWindowState.Minimized:
                self._was_maximized = form.WindowState == WinForms.FormWindowState.Maximized
            self._icon.Visible = True   # primero el icono: nunca se queda sin forma de volver
            form.Hide()

        try:
            run_on_ui(form, change)
        except Exception as exc:
            print(f"[Ventana] No se pudo esconder junto al reloj: {exc}")
            return False
        return self.is_hidden

    def show(self):
        """Devuelve la ventana a su sitio, delante de las demás."""
        if not self.is_hidden:
            return False
        form = self._window.native

        def change():
            import System.Windows.Forms as WinForms
            states = WinForms.FormWindowState
            form.Show()
            if form.WindowState == states.Minimized:
                form.WindowState = states.Maximized if self._was_maximized else states.Normal
            self._icon.Visible = False

        run_on_ui(form, change)
        bring_to_front(self._window)
        self._on_show()
        return True

    def say(self, title, text):
        """Un aviso de Windows junto al icono. Pulsarlo abre Aurion."""
        if not self.is_hidden:
            return False

        def tell():
            import System.Windows.Forms as WinForms
            self._icon.ShowBalloonTip(6000, title, text, getattr(WinForms.ToolTipIcon, "None"))

        run_on_ui(self._window.native, tell)
        return True

    def remove(self):
        """Antes de cerrar: si no, el icono se queda pintado hasta que se le pasa el ratón por encima."""
        icon, self._icon = self._icon, None
        if icon is not None:
            try:
                icon.Visible = False
                icon.Dispose()
            except Exception as exc:
                print(f"[Ventana] {exc}")

    def _create(self, WinForms):
        from System.Drawing import Icon, SystemIcons
        icon = WinForms.NotifyIcon()
        icon.Text = "Aurion"
        try:
            icon.Icon = Icon(self._icon_path, WinForms.SystemInformation.SmallIconSize)
        except Exception:
            icon.Icon = SystemIcons.Application
        menu = WinForms.ContextMenuStrip()
        menu.Items.Add("Abrir Aurion").Click += lambda *_: self.show()
        menu.Items.Add("Salir").Click += lambda *_: self._on_exit()
        icon.ContextMenuStrip = menu

        def on_click(_sender, event):
            if event.Button == WinForms.MouseButtons.Left:
                self.show()

        icon.MouseClick += on_click
        icon.BalloonTipClicked += lambda *_: self.show()
        return icon
