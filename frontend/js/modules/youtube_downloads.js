/**
 * Aurion - Descargas de YouTube
 *
 * Una descarga vive aparte de la pantalla: se puede volver atrás, buscar otra cosa o cambiar de
 * sección y sigue. Las pantallas la pintan si es la suya; si no, la enseña la pastilla de abajo.
 */
window.YouTubeDownloads = (function () {
  const { $, make, call, size } = window.YouTubeKit;
  const FINISHING = { merge: 'Uniendo imagen y sonido', cut: 'Recortando', convert: 'Convirtiendo a MP3' };
  const BUSY = 'Aurion ya está descargando otra cosa. En cuanto acabe podrás empezar esta.';

  let job = null;
  let listener = () => {};

  const isRunning = () => !!job?.isRunning;
  const find = key => (job?.key === key ? job : null);
  const announce = () => { paintPill(); listener(job); };

  /** Devuelve '' si ha empezado, o por qué no. weights: lo que cuenta cada vídeo en el total. */
  async function start({ key, title, tasks, weights, config, open }) {
    if (isRunning()) return BUSY;
    const whole = weights.reduce((sum, weight) => sum + weight, 0) || 1;
    const mine = job = {
      key, title, open, isRunning: true, isCancelled: false, percent: 0, state: 'start', folder: '', error: '',
      parts: tasks.map((task, i) => ({ id: task.id, index: task.index, weight: weights[i] / whole, percent: 0, state: 'wait', message: '', path: '' }))
    };
    announce();
    const answer = await call('start_downloads', { tasks, config });
    if (answer === true || job !== mine || !mine.isRunning) return '';
    job = null;
    announce();
    return answer?.error || BUSY;
  }

  function cancel() {
    if (!isRunning() || job.isCancelled) return;
    job.isCancelled = true;
    window.playSynth?.('drop');
    call('cancel_download_task', 'youtube_active');
    announce();
  }

  /** Quita de la vista una descarga terminada. */
  function dismiss() {
    if (isRunning()) return;
    job = null;
    announce();
  }

  window.onYouTubeProgress = event => {
    const part = job?.parts.find(item => item.id === event.id);
    if (!part) return;
    if (event.state === 'error' && part.state !== 'error') window.playSynth?.('fail');
    part.state = event.state;
    part.percent = event.state === 'done' ? 100 : Math.max(part.percent, Math.min(99.4, event.percent || 0));
    if (event.state === 'download') Object.assign(part, { done: event.done, total: event.total, speed: event.speed });
    if (event.state === 'done') Object.assign(part, { bytes: event.bytes, label: event.label, path: event.path, isSkipped: !!event.skipped });
    if (event.state === 'error') part.message = event.message || 'No se ha podido descargar.';
    if (part.state !== 'download') part.speed = 0;
    // Uno que falla también cuenta como terminado: si no, el total nunca llegaría al final
    job.percent = job.parts.reduce((sum, item) => sum + item.weight * (['error', 'cancelled'].includes(item.state) ? 100 : item.percent), 0);
    announce();
  };

  window.onYouTubeBatch = batch => {
    if (!job) return;
    const { isCancelled, title, parts } = job;
    if (isCancelled && !batch.done) {
      job = null;
      announce();
      return;
    }
    job.isRunning = false;
    job.saved = batch.done;
    job.folder = batch.folder || '';
    if (!batch.done) {
      job.error = batch.error || parts.find(part => part.message)?.message || 'No se ha podido descargar.';
      if (!parts.some(part => part.state === 'error')) window.playSynth?.('fail');
    } else {
      job.percent = 100;
      window.playSynth?.('finish');
    }
    announce();
    if (window.currentMode === 'youtube') return;
    window.showAurionToast?.(
      job.error ? `«${title}»: ${job.error}` : `«${title}» ya está en tu carpeta`, '',
      job.error ? 'Ver' : 'Abrir carpeta',
      () => { if (job?.error) window.setAppMode('youtube', true); else reveal(); }, 6500
    );
  };

  /** Enseña en el Explorador lo último que se ha guardado. */
  async function reveal() {
    const path = job?.parts.findLast(part => part.path)?.path;
    if (path) await call('open_history_file', path, true);
  }

  /* ------------------------------------------------------------------ textos */
  function describe(target) {
    const { parts } = target;
    if (target.isCancelled && target.isRunning) return 'Cancelando';
    if (target.error) return target.error;
    const single = parts.length === 1 ? parts[0] : null;
    if (!target.isRunning) {
      if (single) return single.isSkipped ? 'Ya lo tenías guardado' : ['Guardado', single.label, size(single.bytes)].filter(Boolean).join(', ').replace(',', ':');
      const failed = parts.filter(part => part.state === 'error').length;
      return failed ? `Guardados ${target.saved} de ${parts.length}. En la lista tienes por qué ha fallado el resto.` : `Guardados los ${parts.length} vídeos`;
    }
    const speed = parts.reduce((sum, part) => sum + (part.speed || 0), 0);
    const pace = speed ? `${size(speed)}/s` : '';
    if (single) {
      if (FINISHING[single.state]) return FINISHING[single.state];
      if (!single.total) return 'Preparando';
      return [`${size(single.done) || '0 MB'} de ${size(single.total)}`, pace].filter(Boolean).join(', ');
    }
    const ready = parts.filter(part => ['done', 'error'].includes(part.state)).length;
    return [`${ready} de ${parts.length} vídeos`, pace].filter(Boolean).join(', ');
  }

  /** Barra de abajo de una pantalla mientras hay descarga suya. Devuelve si la hay. */
  function paintBar(view, target) {
    view.classList.toggle('is-busy', !!target);
    view.classList.toggle('is-over', !!target && !target.isRunning);
    if (!target) return false;
    const percent = view.querySelector('.yt-pct'), go = view.querySelector('.yt-go');
    percent.textContent = target.error ? '' : `${Math.floor(target.percent)} %`;
    percent.style.fontStretch = `${50 + target.percent}%`;
    view.querySelector('.yt-state').textContent = describe(target);
    go.classList.toggle('is-stop', target.isRunning);
    go.disabled = target.isRunning && target.isCancelled;
    go.textContent = target.isRunning ? 'Cancelar' : target.error ? 'Reintentar' : 'Abrir carpeta';
    return true;
  }

  /** Pastilla para una descarga que no es de la pantalla que se está viendo. */
  function paintPill() {
    const pill = $('yt-pill');
    const isElsewhere = !!job && window.YouTubeSection.key() !== job.key;
    pill.hidden = !isElsewhere;
    if (!isElsewhere) return;
    pill.classList.toggle('is-over', !job.isRunning);
    pill.style.setProperty('--p', job.error ? 0 : job.percent / 100);
    $('yt-pill-name').textContent = job.title;
    $('yt-pill-state').textContent = job.isRunning && !job.isCancelled ? `${Math.floor(job.percent)} %, ${describe(job)}` : describe(job);
    $('yt-pill-act').textContent = job.isRunning ? 'Cancelar' : job.error ? 'Cerrar' : 'Abrir carpeta';
  }

  function init(onChange) {
    listener = onChange;
    $('yt-pill-open').addEventListener('click', () => job?.open());
    $('yt-pill-act').addEventListener('click', () => {
      if (isRunning()) return cancel();
      if (!job.error) reveal();
      dismiss();
    });
  }

  return { init, start, cancel, dismiss, reveal, find, isRunning, paintBar, paintPill, get percent() { return isRunning() ? job.percent / 100 : null; } };
})();
