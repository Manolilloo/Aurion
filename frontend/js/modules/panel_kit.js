/**
 * Aurion - Piezas comunes del episodio que llega y del Historial (css/panels.css)
 */
window.PanelKit = (function () {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const isCalm = () => reduced.matches || document.body.classList.contains('perf-mode-active');

  function el(tag, className = '', text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  function icon(path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.append(document.createElementNS(svg.namespaceURI, 'path'));
    svg.firstChild.setAttribute('d', path);
    return svg;
  }

  const safeImage = url => (/^https:\/\/[^"'()\\\s]+$/.test(url || '') ? url : '');

  /** Color propio para lo que no tiene portada: siempre el mismo para el mismo nombre. */
  function toneFromName(name) {
    let hue = 7;
    for (const char of String(name)) hue = (hue * 31 + char.codePointAt(0)) % 360;
    return { light: `oklch(.78 .09 ${hue})`, dark: `oklch(.46 .1 ${hue})`, accent: `oklch(.6 .1 ${hue})` };
  }

  /** Colores de una portada; los del nombre si no se han podido saber. */
  async function toneOf(image, color, name) {
    const palette = safeImage(image) ? await window.AnimeLibrary.paletteFor(image) : null;
    return palette ? { light: palette.light, dark: palette.dark, accent: color || palette.dark } : toneFromName(name);
  }

  function paint(node, tone) {
    for (const key of ['light', 'dark', 'accent']) node.style.setProperty(`--${key}`, tone[key]);
  }

  /** 178961595 -> ["171", "MB"] */
  function sizeOf(bytes) {
    return bytes >= 1024 ** 3 ? [(bytes / 1024 ** 3).toFixed(1).replace('.', ','), 'GB'] : [String(Math.round((bytes || 0) / 1024 ** 2)), 'MB'];
  }

  /** Los trozos de un nombre: «Shangri-La» no se parte por el guion. */
  function nameParts(name) {
    return String(name).split(/(\s+)/).map(word => {
      if (!word.includes('-') || word.length > 16) return word;
      const whole = el('span', '', word);
      whole.style.whiteSpace = 'nowrap';
      return whole;
    });
  }

  /** TAB da vueltas dentro del panel abierto. */
  function keepFocus(panel, event) {
    const stops = [...panel.querySelectorAll('button:not(:disabled), input')].filter(node => node.checkVisibility({ visibilityProperty: true }));
    if (!stops.length) return;
    const at = stops.indexOf(document.activeElement), last = stops.length - 1;
    if (at < 0 || at === (event.shiftKey ? 0 : last)) {
      event.preventDefault();
      stops[event.shiftKey ? last : 0].focus();
    }
  }

  const SPINE_SIZES = [[33, 'nowrap'], [27, 'nowrap'], [23, 'nowrap'], [19, 'nowrap'], [16.5, 'nowrap'], [14, 'nowrap'], [17, 'normal'], [14.5, 'normal'], [12.5, 'normal'], [11, 'normal']];
  /** El nombre de un lomo, tan grande como quepa entero: en una línea o, si es largo, en varias. */
  function fitSpine(node, max = 27) {
    for (const [size, wrap] of SPINE_SIZES) {
      if (size > max) continue;
      node.style.fontSize = `${size}px`;
      node.style.whiteSpace = wrap;
      if (node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1) return;
    }
  }

  return { fitSpine, isCalm, el, icon, safeImage, toneFromName, toneOf, paint, sizeOf, nameParts, keepFocus };
})();
