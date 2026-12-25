/**
 * Aurion - Asistente de la extensión
 *
 * Lista los navegadores del equipo, dice en cuáles está puesta y acompaña la instalación.
 * El final no lo marca el usuario: la extensión saluda a Aurion en cuanto se instala
 * (POST /api/hello) y entonces se da por conectada.
 */
window.ExtensionSetup = (function () {
  const LINKS_KEY = 'aurion_extension_links';
  const READY_KEY = 'aurion_extension_configured';
  const BROWSERS = {
    brave: { name: 'Brave', url: 'brave://extensions' },
    chrome: { name: 'Chrome', url: 'chrome://extensions' },
    edge: { name: 'Edge', url: 'edge://extensions', isSwitchLeft: true },
    opera: { name: 'Opera', url: 'opera://extensions' },
    operagx: { name: 'Opera GX', url: 'opera://extensions' },
    vivaldi: { name: 'Vivaldi', url: 'vivaldi://extensions' },
    arc: { name: 'Arc', url: 'arc://extensions' },
    chromium: { name: 'Chromium', url: 'chrome://extensions' }
  };

  const $ = id => document.getElementById(id);
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  let step = 'pick';        // pick → address → switch → drop → done
  let picked = '';          // navegador que se está preparando
  let installed = [];
  let latest = '';
  let isLoaded = false;
  let opener = null;
  let links = {};           // navegador → última versión que saludó
  let doubtTimer = 0;

  const IN_BROWSER = ['address', 'switch', 'drop'];
  const CARD = [400, 560];  // tarjeta flotante mientras se está en el navegador

  try { links = JSON.parse(localStorage.getItem(LINKS_KEY)) || {}; } catch { links = {}; }

  const isOpen = () => $('ext-modal-overlay').classList.contains('active');
  const isReady = () => localStorage.getItem(READY_KEY) === 'true';
  const names = () => Object.keys(links).filter(key => BROWSERS[key]).map(key => BROWSERS[key].name);
  // Mandó episodios antes de que la extensión supiera saludar: está puesta, pero no se sabe dónde
  const isSilent = () => isReady() && !names().length;
  const isOld = key => !!(links[key] && latest && links[key] !== latest);

  function remember({ browser, version }) {
    if (!BROWSERS[browser]) return;
    links[browser] = version;
    localStorage.setItem(LINKS_KEY, JSON.stringify(links));
    localStorage.setItem(READY_KEY, 'true');
  }

  function onHello(link) {
    if (link.latest) latest = link.latest;
    const wasLinked = !!links[link.browser];
    remember(link);
    const isWaiting = isOpen() && (['switch', 'drop'].includes(step) || (step === 'address' && !wasLinked));
    if (isWaiting && (link.is_new || link.browser === picked)) {
      // Vivaldi o Arc se presentan como Chrome: si acaba de llegar, es el que se está preparando
      if (link.browser !== picked) {
        delete links[link.browser];
        remember({ browser: picked, version: link.version });
      }
      window.playSynth?.('chord');
      go('done');
    } else if (isOpen()) {
      render();
    }
    window.AnimeView?.notify('all');
  }

  function stateOf(key) {
    if (!links[key]) return isSilent() ? 'Sin confirmar' : 'Sin extensión';
    return isOld(key) ? 'Versión antigua' : 'Conectado';
  }

  function browserButton({ key, icon }) {
    const button = make('button', 'xt-browser');
    button.type = 'button';
    button.dataset.browser = key;
    button.classList.toggle('is-linked', !!links[key] && !isOld(key));
    if (icon) {
      const image = make('img');
      image.src = icon;
      image.alt = '';
      button.append(image);
    } else {
      button.append(make('span', 'xt-browser-letter', BROWSERS[key].name[0]));
    }
    button.append(make('b', '', BROWSERS[key].name), make('span', 'xt-browser-state', stateOf(key)));
    button.addEventListener('click', () => pick(key));
    return button;
  }

  function pick(key) {
    window.playSynth?.('click');
    picked = key;
    openBrowser();
    go('address');
  }

  const openBrowser = () => window.pyCall('launch_browser_for_extension', BROWSERS[picked].url, picked);

  function openFolder() {
    window.playSynth?.('click');
    window.pyCall('open_extension_folder');
  }

  const say = text => { $('xt-wait-text').textContent = text || `Esperando a ${BROWSERS[picked]?.name || 'tu navegador'}`; };

  /** Saca la carpeta de Aurion con el ratón, sin pasar por el Explorador de Windows. */
  async function dragFolder(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    clearTimeout(doubtTimer);
    $('xt-drag').classList.add('is-out');
    say();
    const isTaken = await window.pyCall('drag_extension_folder');
    $('xt-drag').classList.remove('is-out');
    if (step !== 'drop') return;
    if (!isTaken) { say('Ahí no la ha cogido. Suéltala sobre la lista de extensiones.'); return; }
    doubtTimer = setTimeout(() => {
      if (step === 'drop') say('¿No aparece? Mira que el modo de desarrollador siga encendido y prueba otra vez.');
    }, 3500);
  }

  function go(next) {
    step = next;
    clearTimeout(doubtTimer);
    render();
    if (IN_BROWSER.includes(step)) window.Companion.show('extension', ...CARD);
    else window.Companion.hide('extension');
    const target = step === 'pick' ? $('xt-browsers').querySelector('button')
      : $('ext-modal-overlay').querySelector('.xt-step.is-now .xt-go, .xt-done:not([hidden]) .xt-go');
    target?.focus({ preventScroll: true });
  }

  const ORDER = ['pick', 'address', 'switch', 'drop', 'done'];

  function render() {
    const { name = 'tu navegador', url = 'chrome://extensions', isSwitchLeft = false } = BROWSERS[picked] || {};
    const overlay = $('ext-modal-overlay');
    overlay.dataset.step = step;
    $('xt-window').dataset.scene = step;
    $('xt-window').classList.toggle('is-switch-left', isSwitchLeft);
    $('xt-url').textContent = url;
    overlay.querySelectorAll('[data-xt-name]').forEach(node => { node.textContent = name; });

    const now = ORDER.indexOf(step);
    overlay.querySelectorAll('.xt-step').forEach(node => {
      const index = ORDER.indexOf(node.dataset.step);
      node.classList.toggle('is-now', index === now);
      node.classList.toggle('is-past', index < now);
      if (index === now) node.setAttribute('aria-current', 'step'); else node.removeAttribute('aria-current');
    });

    if (step === 'drop') say();
    const isPick = step === 'pick';
    const isDone = step === 'done';
    $('xt-pick').hidden = !isPick;
    $('xt-steps').hidden = isPick || isDone;
    $('xt-done').hidden = !isDone;
    $('xt-back').hidden = isPick || isDone;
    $('xt-title').textContent = isDone ? 'Conectado' : 'Conecta tu navegador';
    $('xt-switch-where').textContent = isSwitchLeft ? 'a la izquierda' : 'arriba a la derecha';

    if (isPick) {
      const known = names();
      $('xt-lead').textContent = isSilent()
        ? 'Ya tenías la extensión, pero es anterior y no dice en qué navegador está. Elige el tuyo y pulsa la flecha de recargar en su tarjeta.'
        : known.length ? 'Elige otro navegador para ponerla también en él, o uno conectado para repetir los pasos.'
        : 'La extensión ve el episodio que abres y lo manda a Aurion. Elige dónde sueles ver anime.';
      const keys = installed.filter(({ key }) => BROWSERS[key]);
      $('xt-browsers').replaceChildren(...keys.map(browserButton));
      $('xt-none').hidden = !isLoaded || keys.length > 0;
      const old = keys.find(({ key }) => isOld(key));
      $('xt-old').hidden = !old;
      if (old) $('xt-old').textContent = `${BROWSERS[old.key].name} usa la versión ${links[old.key]} y la actual es la ${latest}. Pulsa la flecha de recargar en su tarjeta, dentro de la página de extensiones.`;
    }
  }

  async function open() {
    if (isOpen()) return;
    opener = document.activeElement;
    picked = '';
    $('ext-modal-overlay').classList.add('active');
    $('ext-modal-overlay').inert = false;
    go('pick');
    const setup = await window.pyCall('get_extension_setup');
    isLoaded = true;
    if (setup) {
      installed = setup.browsers || [];
      latest = setup.latest || '';
      (setup.links || []).forEach(remember);
    }
    if (isOpen()) go(step);
  }

  function close() {
    if (!isOpen()) return;
    window.playSynth?.('click');
    clearTimeout(doubtTimer);
    window.Companion.hide('extension');
    $('ext-modal-overlay').classList.remove('active');
    $('ext-modal-overlay').inert = true;
    opener?.focus?.({ preventScroll: true });
    if (opener?.id === 'btn-extension-helper') opener.blur();
    opener = null;
    window.AnimeView?.notify('all');
    window.dispatchEvent(new Event('extension-setup-closed'));
  }

  function onKey(event) {
    if (!isOpen()) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    // TAB y ESPACIO son atajos globales de Aurion: aquí se quedan dentro del asistente
    if (event.key === ' ' || event.key === 'Tab') event.stopPropagation();
    if (event.key !== 'Tab') return;
    const items = [...$('ext-modal-overlay').querySelectorAll('button')].filter(node => node.checkVisibility());
    const last = items.length - 1;
    const index = items.indexOf(document.activeElement);
    if (event.shiftKey ? index <= 0 : index === last) {
      event.preventDefault();
      items[event.shiftKey ? last : 0]?.focus();
    }
  }

  function init() {
    $('ext-modal-overlay').inert = true;
    $('ext-modal-close').addEventListener('click', close);
    $('xt-finish').addEventListener('click', close);
    $('xt-more').addEventListener('click', () => go('pick'));
    $('xt-back').addEventListener('click', () => go('pick'));
    $('xt-reopen').addEventListener('click', openBrowser);
    $('xt-arrived').addEventListener('click', () => { window.playSynth?.('click'); go('switch'); });
    $('xt-switched').addEventListener('click', () => { window.playSynth?.('click'); go('drop'); });
    $('xt-drag').addEventListener('pointerdown', dragFolder);
    window.Companion.bindHandle(document.querySelector('.xt-stage'));
    $('xt-refolder').addEventListener('click', openFolder);
    $('ext-modal-overlay').addEventListener('click', event => { if (event.target === event.currentTarget) close(); });
    window.addEventListener('keydown', onKey, true);
  }

  window.onExtensionHello = onHello;
  window.openExtensionModal = event => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    window.playSynth?.('click');
    open();
  };

  return { init, isReady, names };
})();
