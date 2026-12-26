/**
 * Aurion - Cuánto falta para que baje todo
 *
 * Se parte de lo que queda por bajar y de la velocidad media de los últimos segundos: la del momento
 * sube y baja demasiado, y entre un episodio y otro hay ratos a cero que también cuentan.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AnimeTime = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const MB = 1048576;
  const WARM_UP = 6;    // segundos hasta poder decir algo
  const MEMORY = 20;    // segundos que pesan en la media
  const LONGEST = 48 * 3600;

  function createClock() {
    let started = 0, last = 0, pace = 0, weight = 0;

    /**
     * `tasks`: las que faltan. `speed`: MB/s de ahora. `average`: lo que suele pesar un episodio.
     * Devuelve los segundos que faltan, o null si aún no se puede saber.
     */
    function left(tasks, speed, average, now) {
      if (!started) started = last = now;
      const passed = Math.max(0, now - last) / 1000;
      last = now;
      // Media que olvida poco a poco; dividir por el peso la hace justa también al principio
      const keep = Math.exp(-passed / MEMORY);
      pace = pace * keep + speed * (1 - keep);
      weight = weight * keep + (1 - keep);
      if (now - started < WARM_UP * 1000 || !weight || pace / weight < 0.02) return null;

      const known = tasks.filter((task) => task.bytes > 0).map((task) => task.bytes);
      const usual = known.length ? known.reduce((sum, bytes) => sum + bytes, 0) / known.length : average;
      if (!usual) return null;
      const bytes = tasks.reduce((sum, task) => sum + (task.bytes > 0 ? task.bytes : usual) * (1 - Math.min(100, Math.max(0, Number(task.progress) || 0)) / 100), 0);
      const seconds = bytes / MB / (pace / weight);
      return seconds > LONGEST ? null : seconds;
    }

    return { left, reset() { started = last = pace = weight = 0; } };
  }

  /** "menos de 1 min", "unos 12 min", "1 h 20 min" */
  function textOf(seconds) {
    if (seconds === null || !Number.isFinite(seconds)) return '';
    if (seconds < 55) return 'menos de 1 min';
    let minutes = Math.round(seconds / 60);
    if (minutes < 60) return minutes === 1 ? '1 min' : `unos ${minutes} min`;
    minutes = Math.round(minutes / 5) * 5;
    const hours = Math.floor(minutes / 60);
    return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  }

  return { createClock, textOf };
});
