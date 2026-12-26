/*
 * Conservative stream classification shared by the extension service worker and tests.
 */
function classifyStreamUrl(rawUrl, contentType = "") {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ""));
  } catch (_) {
    return {
      protocol: "http",
      kind: "unknown",
      sourceLabel: "DIRECT VIDEO",
      isManifest: false,
      isAudioOnly: false,
      isVideoCandidate: false
    };
  }

  const pathname = parsed.pathname.toLowerCase();
  const filename = pathname.split("/").pop() || "";
  const mime = String(contentType || "").split(";")[0].trim().toLowerCase();

  const isDash = /\.mpd$/i.test(pathname) || mime.includes("dash+xml");
  const isHls = /\.m3u8$/i.test(pathname)
    || mime.includes("mpegurl")
    || mime.includes("vnd.apple.mpegurl")
    || mime.includes("x-mpegurl");
  const isManifest = isDash || isHls;

  // Explicit audio rendition names (for example audio_es_2c_128k_aac.mp4)
  // and audio MIME types must never be offered as standalone video sources.
  // "index-a1.m3u8" is the audio track of a stream split into index-a1 and index-v1.
  const isAudioOnly = (mime.startsWith("audio/") && !isManifest)
    || /^(?:audio|sound|voice)(?:[._-]|$)/i.test(filename)
    || /^index(?:-a\d+)+\.(?:m3u8|txt)$/i.test(filename);

  let kind = "unknown";
  if (isDash) kind = "dash";
  else if (isHls) kind = "hls";
  else if (/\.webm$/i.test(pathname) || mime === "video/webm") kind = "webm";
  else if (/\.mkv$/i.test(pathname) || mime === "video/x-matroska") kind = "mkv";
  else if (/\.mp4$/i.test(pathname) || mime === "video/mp4") kind = "mp4";

  const hasDirectVideoPath = /\.(?:mp4|webm|mkv)$/i.test(pathname)
    || /\/(?:videoplayback|get_video)$/i.test(pathname)
    || /\/dl$/i.test(pathname) && /(?:^|[?&])mime=video(?:%2f|\/)/i.test(parsed.search);
  const isVideoCandidate = !isManifest && !isAudioOnly
    && (hasDirectVideoPath || mime.startsWith("video/"));

  let sourceLabel = "DIRECT VIDEO";
  if (kind === "dash") sourceLabel = "DASH STREAM";
  else if (kind === "hls") sourceLabel = "HLS STREAM";
  else if (kind === "webm") sourceLabel = "DIRECT WEBM";
  else if (kind === "mkv") sourceLabel = "DIRECT MKV";
  else if (kind === "mp4") sourceLabel = "DIRECT MP4";

  return {
    protocol: isDash ? "dash" : (isHls ? "hls" : "http"),
    kind,
    sourceLabel,
    isManifest,
    isAudioOnly,
    isVideoCandidate
  };
}

const IGNORED_FILE_EXTENSION = /\.(?:ts|m4s|aac|vtt|srt|key|css|png|jpe?g|gif|svg|woff2?)$/i;
const IGNORED_SEGMENT = /\/(?:(?:init|seg|segment|frag|fragment)(?:[-_.]?[av]?\d[\w.-]*)?|chunk[-_.]?\w*\d[\w.-]*)\.(?:mp4|webm|mkv)$/i;
const IGNORED_HOST = /(?:doubleclick|googlesyndication|google-analytics|popads|exoclick|(?:^|\.)(?:test-videos\.co\.uk|sample-videos\.com)$)/i;
const IGNORED_PATH = /\/(?:ads?|analytics|ping)(?:\/|$)|\/vast\.xml$|preroll/i;
const EMBED_PAGE_PATH = /\/(?:embed|e)\/|\/embed\.html$/i;

/*
 * Discards segments, page assets, ads and embed pages. Every rule looks at the host or
 * the path separately, so a domain or a query parameter cannot trigger a path rule.
 */
function shouldIgnoreMediaUrl(rawUrl, contentType = "") {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ""));
  } catch (_) {
    return true;
  }

  if (!["http:", "https:"].includes(parsed.protocol)) return true;
  if (["127.0.0.1:6800", "localhost:6800"].includes(parsed.host)) return true;
  if (IGNORED_HOST.test(parsed.hostname)) return true;
  if (IGNORED_FILE_EXTENSION.test(parsed.pathname)) return true;
  if (IGNORED_SEGMENT.test(parsed.pathname)) return true;
  if (IGNORED_PATH.test(parsed.pathname)) return true;

  if (!EMBED_PAGE_PATH.test(parsed.pathname)) return false;
  const classification = classifyStreamUrl(rawUrl, contentType);
  return !classification.isManifest && !classification.isVideoCandidate;
}

if (typeof globalThis !== "undefined") {
  globalThis.classifyStreamUrl = classifyStreamUrl;
  globalThis.shouldIgnoreMediaUrl = shouldIgnoreMediaUrl;
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = { classifyStreamUrl, shouldIgnoreMediaUrl };
}
