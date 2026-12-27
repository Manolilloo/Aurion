/**
 * Aurion - Ajustes: guardar y aplicar
 * Aquí vive el estado y lo que cada ajuste cambia en la app. El panel está en settings_view.js.
 */
window.SettingsModule = (function () {
  const STORE = 'aurion_user_settings';
  // Nombre aquí -> nombre en config.json
  const KEYS = {
    soundVolumes: 'sound_volumes', trayOnMinimize: 'tray_on_minimize', discordPresence: 'discord_presence',
    soundEffects: 'sound_effects', notifySound: 'notify_sound', performanceMode: 'perf_mode', checkUpdatesOnStartup: 'check_updates',
    accentTheme: 'accent_theme', glowIntensity: 'glow_intensity', speedLimit: 'speed_limit', fileConflict: 'file_conflict',
    ariaConnections: 'aria_connections', sectionsOrder: 'sections_order', sectionsVisibility: 'sections_visibility'
  };
  /** Tanto por ciento. `all` manda sobre los demás; `notice` son los avisos de descarga. */
  const VOLUMES = { all: 80, touch: 100, move: 60, type: 60, notice: 100 };
  const DEFAULTS = {
    soundVolumes: null, trayOnMinimize: true, discordPresence: null,   // null: aún no se le ha preguntado
    soundEffects: true, notifySound: true, performanceMode: false, checkUpdatesOnStartup: true,
    accentTheme: 'dynamic', glowIntensity: 'normal', speedLimit: '0', fileConflict: 'rename', ariaConnections: '16',
    sectionsOrder: ['anime', 'youtube'], sectionsVisibility: { anime: true, youtube: true }
  };
  const TONES = {
    gold: ['rgb(255, 214, 10)', 'rgb(255, 183, 3)'], neon: ['rgb(255, 0, 127)', 'rgb(255, 0, 85)'],
    cyan: ['rgb(0, 245, 212)', 'rgb(0, 187, 249)'], purple: ['rgb(191, 90, 242)', 'rgb(94, 92, 230)']
  };
  const GLOW = { subtle: '0.08', normal: '0.16', intense: '0.32' };

  let current = { ...DEFAULTS };
  let shownSections = '';

  /** Solo deja lo que sigue existiendo: una versión anterior pudo guardar otras secciones. */
  function clean(settings) {
    const next = Object.fromEntries(Object.keys(DEFAULTS).map(key => [key, settings[key] ?? DEFAULTS[key]]));
    const known = DEFAULTS.sectionsOrder;
    const order = Array.isArray(next.sectionsOrder) ? next.sectionsOrder.filter(name => known.includes(name)) : [];
    next.sectionsOrder = [...new Set([...order, ...known])];
    next.sectionsVisibility = Object.fromEntries(known.map(name => [name, next.sectionsVisibility?.[name] !== false]));
    if (!known.some(name => next.sectionsVisibility[name])) next.sectionsVisibility.anime = true;
    next.soundVolumes = cleanVolumes(next);
    // Los dos interruptores que había hasta la 2.12: el motor de descargas y una versión anterior los siguen leyendo
    const { all, touch, move, type, notice } = next.soundVolumes;
    next.soundEffects = all > 0 && touch + move + type > 0;
    next.notifySound = all > 0 && notice > 0;
    next.speedLimit = String(next.speedLimit);
    next.ariaConnections = String(next.ariaConnections);
    return next;
  }

  /** Quien tenía apagado un interruptor empieza con esos sonidos a cero. */
  function cleanVolumes({ soundVolumes, soundEffects, notifySound }) {
    const old = { touch: soundEffects, move: soundEffects, type: soundEffects, notice: notifySound };
    return Object.fromEntries(Object.entries(VOLUMES).map(([name, usual]) => {
      const value = soundVolumes?.[name];
      if (typeof value === 'number' && value >= 0 && value <= 100) return [name, Math.round(value)];
      return [name, !soundVolumes && old[name] === false ? 0 : usual];
    }));
  }

  function loadSettings(saved = null) {
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(STORE)) || {}; } catch (_) { /* se queda con lo de fábrica */ }
    if (saved) for (const [key, name] of Object.entries(KEYS)) if (saved[name] !== undefined) stored[key] = saved[name];
    current = clean(stored);
    if (saved) localStorage.setItem(STORE, JSON.stringify(current));
    apply();
  }

  function saveSettings(changes) {
    current = clean({ ...current, ...changes });
    localStorage.setItem(STORE, JSON.stringify(current));
    apply();
    window.pyCall?.('save_config', { settings: Object.fromEntries(Object.entries(KEYS).map(([key, name]) => [name, current[key]])) });
  }

  function apply() {
    window.AurionSounds?.setVolumes(current.soundVolumes);
    document.body.classList.toggle('perf-mode-active', !!current.performanceMode);
    document.documentElement.style.setProperty('--ambient-opacity', GLOW[current.glowIntensity] || GLOW.normal);

    const wasFixed = document.body.classList.contains('has-fixed-tone');
    document.body.classList.toggle('has-fixed-tone', !!fixedTone());
    const anime = window.modeStates?.anime;
    if (window.currentMode === 'anime' && anime) window.applyDynamicPalette?.(anime.accent1, anime.accent2);
    if (wasFixed && !fixedTone()) recoverCoverTone();

    const sections = JSON.stringify([current.sectionsOrder, current.sectionsVisibility]);
    if (sections !== shownSections && window.updateMatrixSwitchUI) {
      shownSections = sections;
      window.updateMatrixSwitchUI(current.sectionsOrder, current.sectionsVisibility);
    }
  }

  /** Color elegido a mano para Anime, o null si manda la portada. */
  const fixedTone = () => TONES[current.accentTheme] || null;

  /** Al volver al color de la portada se mide otra vez: el guardado puede ser de antes. */
  async function recoverCoverTone() {
    const cover = String(window.modeStates?.anime.bg || '').match(/url\(["']?(https:[^"')]+)/)?.[1];
    const palette = cover && await window.pyCall?.('get_dominant_colors', cover);
    if (palette?.accent1 && !fixedTone() && window.currentMode === 'anime') window.applyDynamicPalette(palette.accent1, palette.accent2);
  }

  return { TONES, VOLUMES, loadSettings, saveSettings, fixedTone, getSettings: () => structuredClone(current) };
})();
