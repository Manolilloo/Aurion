/**
 * Aurion - Las imágenes de YouTube
 *
 * La pantalla en 3D del vídeo (se ve con la resolución elegida y se monta por bloques al
 * descargar), el fondo teñido y el muro de miniaturas del inicio.
 */
window.YouTubeScreen = (function () {
  const WIDTH = 1280, HEIGHT = 720;
  const COLUMNS = 32, BLOCKS = 576, BLOCK = WIDTH / COLUMNS;
  const calmQuery = matchMedia('(prefers-reduced-motion: reduce)');

  /** Los bloques aparecen en un orden revuelto, siempre el mismo. */
  const ORDER = (() => {
    const order = [...Array(BLOCKS).keys()];
    let seed = 7;
    for (let i = BLOCKS - 1; i; i--) {
      seed = (seed * 48271) % 2147483647;
      const j = seed % (i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
  })();

  // Las imágenes ya descomprimidas ocupan mucho: se guardan las últimas, hasta este tope
  const BUDGET = 40e6;
  const cache = new Map();
  const weights = new Map();
  const weigh = () => [...weights.values()].reduce((sum, bytes) => sum + bytes, 0);

  function trim(limit) {
    for (const url of cache.keys()) {
      if (weigh() <= limit) return;
      if (!weights.has(url)) continue;   // todavía está llegando
      const image = cache.get(url);
      cache.delete(url);
      weights.delete(url);
      // Con margen por si alguien la acaba de pedir para dibujarla
      setTimeout(() => image.then(known => { if (known && known !== still && known !== moment?.image) known.close?.(); }), 4000);
    }
  }

  /** Imagen lista para dibujar, o null. YouTube responde con una de 120 px cuando no la tiene. */
  function load(url) {
    if (!url) return Promise.resolve(null);
    if (cache.has(url)) {
      const known = cache.get(url);
      cache.delete(url);
      cache.set(url, known);
      return known;
    }
    const pending = new Promise(resolve => {
      const image = new Image();
      image.onload = () => {
        if (image.naturalWidth <= 120) return resolve(null);
        createImageBitmap(image).then(resolve, () => resolve(image));
        if (cache.get(url) === pending) weights.set(url, image.naturalWidth * image.naturalHeight * 4);
        trim(BUDGET);
      };
      image.onerror = () => { cache.delete(url); resolve(null); };
      image.src = url;
    });
    cache.set(url, pending);
    return pending;
  }

  const poster = id => `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;
  const thumb = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
  const loadPoster = async id => (await load(poster(id))) || (await load(`https://i.ytimg.com/vi/${id}/hq720.jpg`)) || load(thumb(id));

  /* ---------------------------------------------------------------- pantalla */
  let canvas, context, field = '#7a1018';
  const small = document.createElement('canvas');
  const smallContext = small.getContext('2d', { willReadFrequently: true });   // las hojas no suben a la gráfica
  let still = null;      // la portada
  let moment = null;     // { image, x, y, w, h } de un fotograma, mientras se recorta
  let columns = WIDTH;   // resolución elegida
  let laid = -1;         // bloques ya colocados
  let sharpening = 0;

  function drawSource(target, width, height) {
    if (moment) target.drawImage(moment.image, moment.x, moment.y, moment.w, moment.h, 0, 0, width, height);
    else if (still) {
      // Portadas 4:3 o verticales: se recorta el centro
      const ratio = Math.max(width / still.width, height / still.height);
      const w = width / ratio, h = height / ratio;
      target.drawImage(still, (still.width - w) / 2, (still.height - h) / 2, w, h, 0, 0, width, height);
    }
  }

  function drawAt(width, smooth) {
    if (!still && !moment) return;
    const wide = Math.max(8, Math.round(width));
    small.width = wide;
    small.height = Math.max(1, Math.round(wide * HEIGHT / WIDTH));
    smallContext.imageSmoothingQuality = 'high';
    drawSource(smallContext, small.width, small.height);
    context.imageSmoothingEnabled = smooth;
    context.drawImage(small, 0, 0, WIDTH, HEIGHT);
    context.imageSmoothingEnabled = true;
  }

  /** Enfoca la imagen hasta la resolución elegida. */
  function sharpen() {
    cancelAnimationFrame(sharpening);
    laid = -1;
    const started = performance.now(), target = columns;
    const step = time => {
      const progress = calmQuery.matches ? 1 : Math.min(1, (time - started) / 420);
      if (progress >= 1) return drawAt(target, true);
      drawAt(14 * (target / 14) ** (progress * .8), false);
      sharpening = requestAnimationFrame(step);
    };
    step(started);
  }

  /** Mientras se descarga, la imagen se monta con los bloques que ya han llegado. */
  function assemble(progress) {
    if (!still) return;
    cancelAnimationFrame(sharpening);
    const count = Math.floor(Math.min(1, progress) * BLOCKS);
    if (laid < 0 || count < laid) {
      moment = null;
      drawAt(COLUMNS, false);
      context.globalAlpha = .5;
      context.fillStyle = field;
      context.fillRect(0, 0, WIDTH, HEIGHT);
      context.globalAlpha = 1;
      small.width = WIDTH;
      small.height = HEIGHT;
      drawSource(smallContext, WIDTH, HEIGHT);
      laid = 0;
    }
    for (; laid < count; laid++) {
      const cell = ORDER[laid], x = cell % COLUMNS * BLOCK, y = Math.floor(cell / COLUMNS) * BLOCK;
      context.drawImage(small, x, y, BLOCK, BLOCK, x, y, BLOCK, BLOCK);
    }
  }

  /** Lado visible de la caja: varias capas detrás del lienzo le dan grosor. */
  function initScreen(box) {
    const layer = depth => {
      const slab = document.createElement('u');
      slab.style.setProperty('--s', depth);
      return slab;
    };
    canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    context = canvas.getContext('2d');
    box.replaceChildren(...[9, 8, 7, 6, 5, 4, 3, 2, 1].map(layer), canvas);
  }

  /* ------------------------------------------------------------------- fondo */
  let backdropTurn = 0;
  /** La imagen del vídeo, teñida con el color de la sección. Pequeña a propósito: va detrás de todo. */
  async function backdrop(target, source, colour) {
    const turn = ++backdropTurn;
    target.classList.remove('is-on');
    if (!source) return;
    const [image] = await Promise.all([typeof source === 'string' ? load(source) : source, new Promise(resolve => setTimeout(resolve, 420))]);
    if (!image || turn !== backdropTurn) return;
    const width = target.width = 400, height = target.height = 225;
    const draw = target.getContext('2d', { willReadFrequently: true });
    draw.filter = 'grayscale(1) contrast(1.15)';
    draw.drawImage(image, 0, 0, width, height);
    draw.filter = 'none';
    draw.globalCompositeOperation = 'multiply';
    draw.fillStyle = colour;
    draw.fillRect(0, 0, width, height);
    draw.globalCompositeOperation = 'source-over';
    draw.globalAlpha = .62;
    draw.fillRect(0, 0, width, height);
    draw.globalAlpha = 1;
    target.classList.add('is-on');
  }

  let wallKey = '';
  /** Muro inclinado con miniaturas de verdad: las de tus descargas y tus búsquedas. */
  async function wall(target, ids) {
    const key = ids.join();
    if (key === wallKey) return;
    wallKey = key;
    const images = (await Promise.all(ids.map(id => load(thumb(id))))).filter(Boolean);
    if (key !== wallKey) return;
    if (images.length < 6) { target.replaceChildren(); return; }
    const COLS = 6, ROWS = 6, W = 200, H = 113;
    const sheet = document.createElement('canvas');
    sheet.width = COLS * W;
    sheet.height = ROWS * 2 * H;
    const draw = sheet.getContext('2d', { willReadFrequently: true });
    draw.filter = 'grayscale(1) contrast(1.2)';
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        draw.save();
        draw.beginPath();
        draw.roundRect(x * W + 5, y * H + 5, W - 10, H - 10, 12);
        draw.clip();
        draw.drawImage(images[(y * COLS + x) * 5 % images.length], x * W + 5, y * H + 5, W - 10, H - 10);
        draw.restore();
      }
      await new Promise(resolve => setTimeout(resolve));   // una fila por turno: la ventana no se para
      if (key !== wallKey) return;
    }
    draw.filter = 'none';
    draw.globalCompositeOperation = 'source-atop';
    draw.globalAlpha = .86;
    draw.fillStyle = 'oklch(.47 .19 27)';
    draw.fillRect(0, 0, sheet.width, sheet.height / 2);
    draw.globalAlpha = 1;
    draw.globalCompositeOperation = 'source-over';
    draw.drawImage(sheet, 0, 0, sheet.width, sheet.height / 2, 0, sheet.height / 2, sheet.width, sheet.height / 2);
    target.replaceChildren(sheet);
  }

  return {
    load, loadPoster, poster, thumb, initScreen, sharpen, assemble, backdrop, wall,
    show(image) { still = image; moment = null; sharpen(); },
    clear() { still = moment = null; laid = -1; cancelAnimationFrame(sharpening); context.clearRect(0, 0, WIDTH, HEIGHT); },
    /** Fotograma de una hoja de la tira del vídeo. */
    peek(next) { moment = next; drawAt(Math.min(columns, 640), true); },
    settle() { if (moment) { moment = null; sharpen(); } },
    resolution(width) { columns = Math.max(64, Math.min(WIDTH, width)); },
    tint(colour) { field = colour; },
    /** Al salir de la sección suelta las imágenes guardadas. */
    rest() { trim(0); }
  };
})();
