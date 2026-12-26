/**
 * Aurion - Piezas comunes de la sección de YouTube
 */
window.YouTubeKit = (function () {
  const $ = id => document.getElementById(id);
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const EASE = 'cubic-bezier(.2,.9,.2,1)';

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (tag === 'button') node.type = 'button';
    if (text != null) node.textContent = text;
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = `<use href="#ic-${name}"/>`;
    return svg;
  }

  /** Python contesta con datos o con { error }. Nunca deja una promesa rota. */
  async function call(name, ...args) {
    try {
      const answer = await window.pyCall(name, ...args);
      return answer ?? { error: 'Aurion no ha contestado. Prueba otra vez.' };
    } catch (error) {
      console.error(`[YouTube] ${name}:`, error);
      return { error: 'Algo ha fallado al preguntar. Prueba otra vez.' };
    }
  }

  /* ------------------------------------------------------------------ textos */
  function clock(seconds, tenths = false) {
    const total = Math.max(0, tenths ? Math.round(seconds * 10) / 10 : Math.round(seconds));
    const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
    const rest = tenths && s % 1 ? s.toFixed(1).padStart(4, '0').replace('.', ',') : String(Math.floor(s)).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
  }
  /** «1:02,5» o «62» a segundos; null si no es una hora. */
  function seconds(text) {
    const clean = String(text).trim().replace(',', '.');
    if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(clean)) return null;
    return clean.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  }
  const number = (value, digits) => value.toLocaleString('es', { maximumFractionDigits: digits, minimumFractionDigits: digits });
  function size(bytes) {
    if (!bytes) return '';
    if (bytes >= 1e9) return `${number(bytes / 1e9, 1)} GB`;
    if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
    return `${number(bytes / 1e6, bytes < 1e7 ? 1 : 0)} MB`;
  }
  function span(total) {
    const h = Math.floor(total / 3600), m = Math.round(total % 3600 / 60);
    if (!h && total < 60) return `${Math.round(total)} s`;
    return h ? `${h} h ${m} min` : `${m} min`;
  }
  const count = (n, one, many) => `${n.toLocaleString('es')} ${n === 1 ? one : many}`;
  /** «1,3 M» + «suscriptores» se lee «1,3 M de suscriptores». */
  const people = (text, noun) => (!text || text === '--' ? '' : `${text}${/\d$/.test(text) ? '' : ' de'} ${noun}`);

  /* --------------------------------------------------------------- calidades */
  const QUALITIES = [[144, '144'], [240, '240'], [360, '360'], [480, '480'], [720, '720'], [1080, '1080'], [1440, '2K'], [2160, '4K'], [4320, '8K']];
  /** Puesto de una calidad guardada: «max» es la más alta y lo que no se entiende, 1080. */
  const indexOf = value => {
    const found = QUALITIES.findIndex(([height]) => height === Number(value));
    return found >= 0 ? found : value === 'max' ? QUALITIES.length - 1 : 5;
  };

  /** Cada calidad, escrita con el grosor que tiene. canPick(alto) y tell(alto) dicen si existe y qué trae. */
  function drawQualities(box, { current, canPick, tell, onPick }) {
    box.replaceChildren(...QUALITIES.map(([height, name], i) => {
      const button = make('button', '', name);
      button.style.setProperty('--w', `${66 + i * 10.5}%`);
      button.style.setProperty('--g', 330 + i * 71);
      button.disabled = !canPick(height);
      button.title = button.disabled ? 'Este vídeo no la tiene' : tell?.(height) || '';
      button.setAttribute('aria-pressed', String(i === current));
      button.addEventListener('click', () => {
        [...box.children].forEach((node, j) => node.setAttribute('aria-pressed', String(j === i)));
        window.playTick?.(i);   // la línea engorda y la nota sube
        onPick(i);
      });
      return button;
    }));
  }
  /** Lo gruesa que es la línea con cada calidad. */
  const thickness = i => 7 + i * 4.2;

  /* --------------------------------------------------------------- imágenes */
  const art = {
    small: id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    big: id => `https://i.ytimg.com/vi/${id}/hq720.jpg`,
    moment: (id, n) => `https://i.ytimg.com/vi/${id}/hq${n}.jpg`
  };
  /** Miniatura del tamaño justo para una tarjeta: la grande solo si la ventana la aprovecha. */
  const fitting = url => (url && innerWidth * devicePixelRatio < 1500 ? url.replace('/hqdefault.', '/mqdefault.') : url);
  /** Imagen que prueba varias direcciones: YouTube contesta con una de 120 px cuando no la tiene. */
  function picture(urls, className) {
    const image = make('img', className);
    let turn = 0;
    const next = () => { if (urls[++turn]) image.src = urls[turn]; };
    image.alt = '';
    image.decoding = 'async';
    image.draggable = false;
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', next);
    image.addEventListener('load', () => { if (image.naturalWidth <= 120) next(); });
    image.src = urls[0];
    return image;
  }

  /** Al pasar el ratón, la miniatura enseña tres momentos del vídeo. */
  function preview(card, frame, id) {
    let timer = 0;
    card.addEventListener('pointerenter', () => {
      if (calm.matches) return;
      if (!frame.querySelector('.yt-moment')) frame.append(...[1, 2, 3].map(n => picture([art.moment(id, n)], 'yt-moment')));
      const moments = [...frame.querySelectorAll('.yt-moment')];
      let shown = 0;
      clearInterval(timer);
      timer = setInterval(() => { moments.forEach((node, i) => node.classList.toggle('is-on', i === shown % 4 && node.naturalWidth > 120)); shown++; }, 620);
    });
    card.addEventListener('pointerleave', () => {
      clearInterval(timer);
      frame.querySelectorAll('.yt-moment').forEach(node => node.classList.remove('is-on'));
    });
  }

  /** Aviso dentro de la página, con su salida. */
  function note(text, label, action) {
    const box = make('div', 'yt-note');
    box.setAttribute('role', 'status');
    box.append(make('p', '', text));
    if (label) {
      const button = make('button', 'yt-btn', label);
      button.addEventListener('click', action);
      box.append(button);
    }
    return box;
  }

  return { $, calm, EASE, make, icon, call, clock, seconds, size, span, count, people, QUALITIES, indexOf, drawQualities, thickness, art, fitting, picture, preview, note };
})();
