/*
 * Small, dependency-free parsers for HLS and DASH manifest metadata.
 * Shared by the MV3 service worker and Node.js unit tests.
 */
function parseHlsManifest(text) {
  const source = String(text || "");
  let bestHeight = 0;
  for (const match of source.matchAll(/RESOLUTION=\d+x(\d+)/gi)) {
    bestHeight = Math.max(bestHeight, Number.parseInt(match[1], 10) || 0);
  }

  let bestBandwidth = 0;
  for (const line of source.match(/^.*\bBANDWIDTH=\d+.*$/gim) || []) {
    // El pico puede triplicar la media: para calcular el tamaño vale la media si se anuncia.
    const match = line.match(/AVERAGE-BANDWIDTH=(\d+)/i) || line.match(/BANDWIDTH=(\d+)/i);
    bestBandwidth = Math.max(bestBandwidth, Number.parseInt(match[1], 10) || 0);
  }

  let totalSeconds = 0;
  for (const match of source.matchAll(/#EXTINF:([\d.]+)/gi)) {
    totalSeconds += Number.parseFloat(match[1]) || 0;
  }

  let bytes = 0;
  if (totalSeconds > 0 && bestBandwidth > 0) {
    bytes = Math.round((bestBandwidth * totalSeconds) / 8);
  } else if (bestBandwidth > 0) {
    bytes = Math.round((bestBandwidth * 1440) / 8);
  } else if (bestHeight > 0) {
    const bitrates = { 1080: 2500000, 720: 1400000, 480: 750000, 360: 400000 };
    bytes = Math.round(((bitrates[bestHeight] || 1600000) * 1440) / 8);
  }

  return {
    protocol: "hls",
    res: bestHeight > 0 ? `${bestHeight}p` : "Auto",
    bytes
  };
}

/*
 * Addresses of the playlists a master manifest points to (qualities, audio, thumbnails).
 * They are parts of the same video, so they must not be offered next to the master.
 */
function parseHlsVariants(text, baseUrl) {
  const source = String(text || "");
  if (!/#EXT-X-STREAM-INF/i.test(source)) return [];

  const uris = [];
  let expectsUri = false;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^#EXT-X-STREAM-INF/i.test(line)) {
      expectsUri = true;
    } else if (/^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF)/i.test(line)) {
      const uri = line.match(/\bURI="([^"]+)"/i);
      if (uri) uris.push(uri[1]);
    } else if (line && !line.startsWith("#") && expectsUri) {
      uris.push(line);
      expectsUri = false;
    }
  }

  const variants = new Set();
  for (const uri of uris.slice(0, 100)) {
    try {
      variants.add(new URL(uri, baseUrl).href);
    } catch (_) {}
  }
  return [...variants];
}

function parseIsoDurationSeconds(value) {
  const match = String(value || "").match(
    /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i
  );
  if (!match) return 0;

  const days = Number.parseFloat(match[1] || "0");
  const hours = Number.parseFloat(match[2] || "0");
  const minutes = Number.parseFloat(match[3] || "0");
  const seconds = Number.parseFloat(match[4] || "0");
  const total = days * 86400 + hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) && total > 0 ? total : 0;
}

function parseDashManifest(text) {
  const source = String(text || "");
  let bestHeight = 0;
  for (const match of source.matchAll(/\bheight\s*=\s*["'](\d+)["']/gi)) {
    bestHeight = Math.max(bestHeight, Number.parseInt(match[1], 10) || 0);
  }

  let bestBandwidth = 0;
  for (const match of source.matchAll(/\bbandwidth\s*=\s*["'](\d+)["']/gi)) {
    bestBandwidth = Math.max(bestBandwidth, Number.parseInt(match[1], 10) || 0);
  }

  let durationSeconds = 0;
  for (const match of source.matchAll(/\b(?:mediaPresentationDuration|duration)\s*=\s*["']([^"']+)["']/gi)) {
    durationSeconds = Math.max(durationSeconds, parseIsoDurationSeconds(match[1]));
  }

  const bytes = bestBandwidth > 0 && durationSeconds > 0
    ? Math.round((bestBandwidth * durationSeconds) / 8)
    : 0;

  return {
    protocol: "dash",
    res: bestHeight > 0 ? `${bestHeight}p` : "Auto",
    bytes
  };
}

function parseMediaManifest(url, text) {
  const isDashUrl = /\.mpd(?:[?#]|$)/i.test(String(url || ""));
  const isDashXml = /<(?:[\w.-]+:)?MPD(?:\s|>)/i.test(String(text || ""));
  return isDashUrl || isDashXml ? parseDashManifest(text) : parseHlsManifest(text);
}

if (typeof globalThis !== "undefined") {
  globalThis.parseMediaManifest = parseMediaManifest;
  globalThis.parseHlsVariants = parseHlsVariants;
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    parseHlsManifest,
    parseHlsVariants,
    parseDashManifest,
    parseIsoDurationSeconds,
    parseMediaManifest
  };
}
