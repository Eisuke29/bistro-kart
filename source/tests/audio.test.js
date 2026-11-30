import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';

const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
const node = () => ({ gain: param(), frequency: param(), connect(n) { return n ?? this; }, disconnect() {}, start() { this.started = true; }, stop() { this.stopped = true; } });

function installFakes({ failFetch = false } = {}) {
  const created = { contexts: 0, sources: [] };
  class FakeContext {
    constructor() { created.contexts++; this.state = 'suspended'; this.currentTime = 0; this.destination = node(); }
    createGain() { return node(); }
    createOscillator() { return node(); }
    createBiquadFilter() { return node(); }
    createBufferSource() { const n = node(); created.sources.push(n); return n; }
    async resume() { this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    async decodeAudioData() { return { duration: 1 }; }
  }
  globalThis.window = { AudioContext: FakeContext, addEventListener() {} };
  globalThis.fetch = async () => (failFetch ? { ok: false, status: 404 } : { ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
  return created;
}

test('asset files exist and respect size limits', () => {
  const names = ['click', 'select', 'countdown', 'go', 'jump', 'trick', 'land', 'nice', 'tumble', 'bump', 'wall', 'pickup', 'boost', 'finish', 'happy'];
  for (const n of names) {
    const url = new URL(`../public/assets/audio/sfx/${n}.mp3`, import.meta.url);
    assert.ok(existsSync(url), n);
    assert.ok(statSync(url).size <= 300 * 1024, n);
  }
  for (const n of ['menu', 'race']) {
    const url = new URL(`../public/assets/audio/bgm/${n}.mp3`, import.meta.url);
    assert.ok(statSync(url).size <= 5 * 1024 * 1024, n);
  }
});

test('no AudioContext is created before a user gesture', async () => {
  const created = installFakes();
  const { AudioManager } = await import('../src/audio.js');
  const audio = new AudioManager();
  await audio.setMuted(false);
  audio.music('menu');
  await audio.play('click');
  assert.equal(created.contexts, 0);
});

test('plays decoded buffers, limits voices to 8 and crossfades music', async () => {
  const created = installFakes();
  const { AudioManager, MAX_VOICES } = await import('../src/audio.js');
  const audio = new AudioManager();
  audio.activated = true;
  await audio.setMuted(false);
  await audio.loading;
  for (let i = 0; i < 20; i++) { audio.context.currentTime += 1; await audio.play(['click', 'jump', 'land', 'nice'][i % 4]); }
  assert.ok(audio.voices.length <= MAX_VOICES);
  assert.ok(created.sources.length >= 20);
  audio.music('menu');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(audio.currentMusic.track, 'menu');
  const menu = audio.currentMusic;
  audio.music('race');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(audio.currentMusic.track, 'race');
  assert.ok(menu.source.stopped);
  audio.music(null);
  assert.equal(audio.currentMusic, null);
});

test('missing files fall back silently with a single warning', async () => {
  installFakes({ failFetch: true });
  const warnings = [], errors = [];
  const w = console.warn, e = console.error;
  console.warn = (...a) => warnings.push(a); console.error = (...a) => errors.push(a);
  try {
    const { AudioManager } = await import('../src/audio.js');
    const audio = new AudioManager();
    audio.activated = true;
    await audio.setMuted(false);
    await audio.loading;
    await audio.play('click');
    await audio.cue('count');
    audio.music('race');
    await new Promise((r) => setTimeout(r, 5));
  } finally { console.warn = w; console.error = e; }
  assert.equal(warnings.length, 1);
  assert.equal(errors.length, 0);
});
