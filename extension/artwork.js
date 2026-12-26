/*
 * Los colores de una portada, con el mismo cálculo que la app (core/palette.py): los dos tonos que más
 * sitio ocupan. Lo usa worker.js, que puede leer la imagen aunque sea de otra web.
 */
(() => {
  const WIDTH = 48;
  const HEIGHT = 68;
  const BINS = 24;
  const MIN_CHROMA = 0.035;       // por debajo es gris, negro o blanco
  const MIN_SPARK_DISTANCE = 50;  // grados de tono entre los dos colores
  const MIN_SPARK_SHARE = 0.1;    // peso mínimo del segundo color frente al primero
  const MAX_BYTES = 4 * 1024 * 1024;
  const MAX_KNOWN = 60;
  const known = new Map();

  const linear = (value) => (value /= 255) <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;

  function toOklab(red, green, blue) {
    const [r, g, b] = [linear(red), linear(green), linear(blue)];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
  }

  const hueOf = ([, a, b]) => (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
  const css = (lab) => `oklch(${lab[0].toFixed(3)} ${Math.hypot(lab[1], lab[2]).toFixed(3)} ${hueOf(lab).toFixed(1)})`;

  function mean(samples) {
    const total = samples.reduce((sum, [weight]) => sum + weight, 0);
    return [0, 1, 2].map((axis) => samples.reduce((sum, [weight, lab]) => sum + weight * lab[axis], 0) / total);
  }

  /** `data`: puntos RGBA seguidos. Devuelve { light, dark }. */
  function paletteOf(data) {
    const bins = Array.from({ length: BINS }, () => []);
    const everything = [];
    for (let at = 0; at + 3 < data.length; at += 4) {
      const lab = toOklab(data[at], data[at + 1], data[at + 2]);
      everything.push([1, lab]);
      const chroma = Math.hypot(lab[1], lab[2]);
      if (chroma < MIN_CHROMA || lab[0] <= 0.15 || lab[0] >= 0.97) continue;
      const hue = hueOf(lab);
      // La piel sale en casi todas las portadas y no las distingue
      const isSkin = hue > 25 && hue < 85 && chroma < 0.1 && lab[0] > 0.55;
      bins[Math.floor(hue / 360 * BINS) % BINS].push([chroma * (isSkin ? 0.3 : 1), lab]);
    }
    if (!everything.length) return null;
    const near = (index, step) => bins[(index + step + BINS) % BINS];
    const mass = bins.map((samples) => samples.reduce((sum, [weight]) => sum + weight, 0));
    const score = mass.map((own, index) => own + 0.6 * (mass[(index + BINS - 1) % BINS] + mass[(index + 1) % BINS]));
    const main = score.indexOf(Math.max(...score));
    if (score[main] < everything.length * 0.002) {
      const gray = css(mean(everything));
      return { light: gray, dark: gray };
    }
    const colorAt = (index) => mean([...near(index, -1), ...near(index, 0), ...near(index, 1)]);
    const distance = (index) => Math.min(Math.abs(index - main), BINS - Math.abs(index - main)) * 360 / BINS;
    let spark = main;
    let best = score[main] * MIN_SPARK_SHARE;
    score.forEach((value, index) => {
      if (mass[index] > 0 && distance(index) >= MIN_SPARK_DISTANCE && value >= best) { spark = index; best = value; }
    });
    const [dark, light] = [colorAt(main), colorAt(spark)].sort((a, b) => a[0] - b[0]);
    return { light: css(light), dark: css(dark) };
  }

  async function read(url) {
    const answer = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (!answer.ok || !/^image\//i.test(answer.headers.get('content-type') || '')) throw new Error('No es una imagen');
    if (Number(answer.headers.get('content-length')) > MAX_BYTES) throw new Error('Imagen demasiado grande');
    const image = await createImageBitmap(await answer.blob());
    const canvas = new OffscreenCanvas(WIDTH, HEIGHT).getContext('2d');
    canvas.drawImage(image, 0, 0, WIDTH, HEIGHT);
    image.close();
    return paletteOf(canvas.getImageData(0, 0, WIDTH, HEIGHT).data);
  }

  /** { light, dark } de una portada, o null si no se puede leer. */
  async function toneOf(url) {
    if (!/^https:\/\//i.test(String(url || '')) || url.length > 2048) return null;
    if (!known.has(url)) {
      if (known.size >= MAX_KNOWN) known.delete(known.keys().next().value);
      known.set(url, read(url).catch(() => { known.delete(url); return null; }));
    }
    return known.get(url);
  }

  globalThis.AurionArtwork = { paletteOf, toneOf };
})();
