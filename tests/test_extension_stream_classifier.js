const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyStreamUrl, shouldIgnoreMediaUrl } = require("../extension/stream_classifier.js");

test("recognizes DASH manifests even with query strings", () => {
  const result = classifyStreamUrl("https://cdn.example/dash.mpd?token=abc");
  assert.equal(result.protocol, "dash");
  assert.equal(result.isManifest, true);
  assert.equal(result.sourceLabel, "DASH STREAM");
  assert.equal(result.isVideoCandidate, false);
});

test("recognizes DASH from MIME type when the URL has no .mpd extension", () => {
  const result = classifyStreamUrl(
    "https://cdn.example/manifest?id=abc",
    "application/dash+xml"
  );
  assert.equal(result.protocol, "dash");
  assert.equal(result.isManifest, true);
  assert.equal(result.sourceLabel, "DASH STREAM");
});

test("recognizes HLS manifests", () => {
  const byUrl = classifyStreamUrl("https://cdn.example/master.m3u8?token=abc");
  const byMime = classifyStreamUrl("https://cdn.example/manifest", "application/vnd.apple.mpegurl");
  assert.equal(byUrl.protocol, "hls");
  assert.equal(byMime.protocol, "hls");
  assert.equal(byUrl.sourceLabel, "HLS STREAM");
});

test("labels direct WebM separately from MP4", () => {
  const webm = classifyStreamUrl("https://cdn.example/video_576p_vp9.webm");
  const mp4 = classifyStreamUrl("https://cdn.example/video_720p.mp4");
  assert.equal(webm.sourceLabel, "DIRECT WEBM");
  assert.equal(webm.kind, "webm");
  assert.equal(webm.isVideoCandidate, true);
  assert.equal(mp4.sourceLabel, "DIRECT MP4");
  assert.equal(mp4.isVideoCandidate, true);
});

test("does not expose explicit audio rendition MP4 as a video source", () => {
  const audio = classifyStreamUrl(
    "https://storage.googleapis.com/shaka-demo-assets/angel-one/audio_es_2c_128k_aac.mp4"
  );
  assert.equal(audio.isAudioOnly, true);
  assert.equal(audio.isVideoCandidate, false);
});

test("does not expose audio MIME responses as video sources", () => {
  const audio = classifyStreamUrl("https://cdn.example/track.mp4", "audio/mp4");
  assert.equal(audio.isAudioOnly, true);
  assert.equal(audio.isVideoCandidate, false);
});

test("recognizes extensionless video playback URLs from video MIME", () => {
  const result = classifyStreamUrl("https://cdn.example/videoplayback?id=123", "video/webm");
  assert.equal(result.isVideoCandidate, true);
  assert.equal(result.sourceLabel, "DIRECT WEBM");
});

test("rejects malformed URLs", () => {
  const result = classifyStreamUrl("not a url");
  assert.equal(result.isManifest, false);
  assert.equal(result.isVideoCandidate, false);
});

test("ignores segments, assets, ads and embed pages", () => {
  for (const url of [
    "https://cdn.example/hls/seg-1.ts?x=1",
    "https://cdn.example/dash/chunk.m4s",
    "https://cdn.example/subs/es.vtt",
    "https://cdn.example/poster.jpg",
    "https://ad.doubleclick.net/video.mp4",
    "https://cdn.example/ads/spot.mp4",
    "https://player.example/e/abc123",
    "https://player.example/embed/abc123",
    "http://127.0.0.1:6800/api/enqueue",
    "blob:https://player.example/1",
    "no es una url"
  ]) assert.equal(shouldIgnoreMediaUrl(url), true, url);
});

test("path rules never match the domain or the query string", () => {
  for (const url of [
    "https://cdn.tsvideo.example/hls/master.m3u8",
    "https://v.keycdn.example/ep1.mp4",
    "https://cdn.example/ep1.mp4?ref=https://p.example/embed/1",
    "https://cdn.example/e/abc/master.m3u8",
    "https://cdn.example/pingu/ep1.mp4"
  ]) assert.equal(shouldIgnoreMediaUrl(url), false, url);
  assert.equal(shouldIgnoreMediaUrl("https://player.example/e/9f8a", "video/mp4"), false);
});

test("separate audio tracks are not videos, but an audio MIME can be an HLS list", () => {
  assert.equal(classifyStreamUrl("https://cdn.example/hls/index-a1.m3u8?t=1").isAudioOnly, true);
  for (const name of ["index-v1-a1.m3u8", "index-v1.m3u8", "index.m3u8", "master.m3u8"]) {
    assert.equal(classifyStreamUrl("https://cdn.example/hls/" + name).isAudioOnly, false, name);
  }
  const list = classifyStreamUrl("https://cdn.example/play/1", "audio/x-mpegurl");
  assert.deepEqual([list.protocol, list.isAudioOnly], ["hls", false]);
});

test("ignores loose MP4 pieces but not real file names", () => {
  for (const name of ["init.mp4", "init-v1.mp4", "seg-1-v1.mp4", "chunk-stream0-00001.mp4", "fragment_12.mp4"]) {
    assert.equal(shouldIgnoreMediaUrl("https://cdn.example/hls/" + name), true, name);
  }
  for (const name of ["video.mp4", "segunda-temporada-1.mp4", "initial-d-01.mp4", "chunky-ep.mp4"]) {
    assert.equal(shouldIgnoreMediaUrl("https://cdn.example/v/" + name), false, name);
  }
});
