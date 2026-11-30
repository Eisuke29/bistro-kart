// W5: recorded effects (public/assets/audio/sfx/<name>.mp3) with oscillator fallbacks.
export const SFX_NAMES = ['click', 'select', 'countdown', 'go', 'jump', 'trick', 'land', 'nice', 'tumble', 'bump', 'wall', 'pickup', 'boost', 'finish', 'happy'];
export const BGM_TRACKS = ['menu', 'race'];
export const MAX_VOICES = 8;
export const BGM_RATIO = 0.55;
export const CROSSFADE_SECONDS = 0.6;
const LEGACY_NAMES = { count: 'countdown' };

// Fallback synth: [wave, startHz, endHz, seconds, level, delaySeconds]
const SFX = {
  click: [['square', 900, 700, 0.05, 0.035]],
  select: [['sine', 600, 900, 0.09, 0.05]],
  countdown: [['sine', 640, 640, 0.12, 0.06]],
  go: [['sine', 880, 1320, 0.24, 0.06]],
  jump: [['sine', 380, 760, 0.14, 0.07]],
  trick: [['triangle', 520, 700, 0.09, 0.06], ['triangle', 700, 940, 0.09, 0.06, 0.08], ['triangle', 940, 1250, 0.12, 0.06, 0.16]],
  land: [['triangle', 240, 90, 0.13, 0.09]],
  nice: [['sine', 660, 880, 0.1, 0.06], ['sine', 880, 1320, 0.16, 0.06, 0.09]],
  tumble: [['sawtooth', 330, 90, 0.4, 0.05], ['square', 180, 70, 0.3, 0.025, 0.06]],
  bump: [['square', 200, 110, 0.1, 0.05]],
  wall: [['square', 150, 60, 0.16, 0.07]],
  pickup: [['sine', 780, 1170, 0.1, 0.055], ['sine', 1170, 1560, 0.12, 0.055, 0.08]],
  boost: [['triangle', 400, 900, 0.3, 0.06]],
  finish: [['sine', 740, 740, 0.12, 0.06], ['sine', 880, 880, 0.12, 0.06, 0.12], ['sine', 1110, 1110, 0.3, 0.06, 0.24]],
  happy: [['sine', 700, 900, 0.08, 0.045], ['sine', 900, 1100, 0.1, 0.045, 0.07]],
};

function audioUrl(path) {
  try {
    const base = typeof document !== 'undefined' ? new URL(import.meta.env?.BASE_URL ?? './', document.baseURI) : null;
    return base ? new URL('assets/audio/' + path, base).href : 'assets/audio/' + path;
  } catch { return 'assets/audio/' + path; }
}

export class AudioManager {
  constructor() {
    this.muted = true;
    this.context = null;
    this.engineOscillator = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.paused = true;
    this.volume = .6;
    this.masterGain = null;
    this.nextNote = 0;
    this.noteIndex = 0;
    this.activated = false; // browsers block audio until a user gesture; never create/resume the context before it
    this.buffers = new Map();
    this.loading = null;
    this.warned = false;
    this.voices = [];
    this.sfxGain = null;
    this.bgmGain = null;
    this.musicTrack = undefined; // undefined = never requested (legacy synth tune), null = off
    this.currentMusic = null;
    this.available = typeof window !== 'undefined' && Boolean(window.AudioContext || window.webkitAudioContext);
    if (this.available && typeof window.addEventListener === 'function') {
      const mark = () => { this.activated = true; };
      for (const type of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(type, mark, { capture: true, passive: true });
    }
  }

  async #ensureContext() {
    if (!this.available) return false;
    if (!this.context && !this.activated) return false;
    if (!this.context) {
      const Context = window.AudioContext || window.webkitAudioContext;
      this.context = new Context();
      this.masterGain = this.context.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.context.destination);
      this.sfxGain = this.context.createGain();
      this.sfxGain.gain.value = 1;
      this.sfxGain.connect(this.masterGain);
      this.bgmGain = this.context.createGain();
      this.bgmGain.gain.value = BGM_RATIO;
      this.bgmGain.connect(this.masterGain);
      this.engineOscillator = this.context.createOscillator();
      this.engineFilter = this.context.createBiquadFilter();
      this.engineGain = this.context.createGain();
      this.engineOscillator.type = 'sawtooth';
      this.engineFilter.type = 'lowpass';
      this.engineFilter.frequency.value = 520;
      this.engineGain.gain.value = 0;
      this.engineOscillator.connect(this.engineFilter).connect(this.engineGain).connect(this.masterGain);
      this.engineOscillator.start();
    }
    if (this.context.state === 'suspended') await this.context.resume();
    void this.#loadSfx();
    this.#syncMusic();
    return true;
  }

  #warnOnce(detail) {
    if (this.warned) return;
    this.warned = true;
    console.warn('[audio] some audio files could not be loaded; using built-in sounds' + (detail ? ' (' + detail + ')' : ''));
  }

  async #loadBuffer(key, path) {
    if (this.buffers.has(key)) return this.buffers.get(key);
    try {
      const response = await fetch(audioUrl(path));
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const buffer = await this.context.decodeAudioData(await response.arrayBuffer());
      this.buffers.set(key, buffer);
      return buffer;
    } catch (error) {
      this.#warnOnce(path);
      this.buffers.set(key, null);
      return null;
    }
  }

  #loadSfx() {
    this.loading ??= Promise.all(SFX_NAMES.map((name) => this.#loadBuffer(name, 'sfx/' + name + '.mp3')));
    return this.loading;
  }

  // music('menu' | 'race' | null): looped BGM with a 0.6 s crossfade. Starts after the first user gesture.
  music(track) {
    this.musicTrack = BGM_TRACKS.includes(track) ? track : null;
    this.#syncMusic();
  }

  #syncMusic() {
    if (!this.context || !this.bgmGain || this.musicTrack === undefined) return;
    const track = this.musicTrack;
    if ((this.currentMusic?.track ?? null) === track) return;
    if (track === null) { this.#fadeOutMusic(); return; }
    const buffer = this.buffers.get('bgm:' + track);
    if (buffer) { this.#startMusic(track, buffer); return; }
    if (buffer === null) { this.#fadeOutMusic(); return; } // load failed: legacy synth tune takes over
    void this.#loadBuffer('bgm:' + track, 'bgm/' + track + '.mp3').then(() => { if (this.musicTrack === track) this.#syncMusic(); });
  }

  #fadeOutMusic() {
    const old = this.currentMusic;
    this.currentMusic = null;
    if (!old) return;
    const now = this.context.currentTime;
    old.gain.gain.cancelScheduledValues(now);
    old.gain.gain.setValueAtTime(old.gain.gain.value, now);
    old.gain.gain.linearRampToValueAtTime(0, now + CROSSFADE_SECONDS);
    try { old.source.stop(now + CROSSFADE_SECONDS + 0.05); } catch { /* already stopped */ }
  }

  #startMusic(track, buffer) {
    this.#fadeOutMusic();
    const now = this.context.currentTime;
    const source = this.context.createBufferSource(), gain = this.context.createGain();
    source.buffer = buffer;
    source.loop = true;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + CROSSFADE_SECONDS);
    source.connect(gain).connect(this.bgmGain);
    source.onended = () => { try { source.disconnect(); gain.disconnect(); } catch { /* ignore */ } };
    source.start(now);
    this.currentMusic = { track, source, gain };
  }

  // play(name): recorded effect when decoded, otherwise the oscillator version. At most MAX_VOICES at once.
  async play(name) {
    const key = LEGACY_NAMES[name] ?? name;
    if (this.muted || !this.available || !SFX_NAMES.includes(key)) return;
    if (!await this.#ensureContext()) return;
    const buffer = this.buffers.get(key);
    if (!buffer) { this.#sfx(key); return; }
    const ctx = this.context, now = ctx.currentTime;
    this.sfxLast ??= {};
    if (now - (this.sfxLast[key] ?? -1) < 0.05) return;
    this.sfxLast[key] = now;
    while (this.voices.length >= MAX_VOICES) {
      const oldest = this.voices.shift();
      try { oldest.stop(); } catch { /* already stopped */ }
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.sfxGain);
    source.onended = () => {
      const i = this.voices.indexOf(source);
      if (i >= 0) this.voices.splice(i, 1);
      try { source.disconnect(); } catch { /* ignore */ }
    };
    this.voices.push(source);
    source.start(now);
  }

  async setMuted(muted) {
    this.muted = Boolean(muted);
    if (!this.muted) await this.#ensureContext();
    this.#masterLevel();
    this.#updateEngineGain();
  }

  async toggle() { await this.setMuted(!this.muted); }

  setVolume(value) {
    this.volume = Math.max(0, Math.min(1, Number(value) || 0));
    this.#masterLevel();
  }

  #masterLevel() {
    if(!this.masterGain)return;
    const now=this.context.currentTime,target=this.muted?0:this.volume;
    this.masterGain.gain.cancelScheduledValues(now);
    if(this.context.state==='running')this.masterGain.gain.setTargetAtTime(target,now,.025);
    else this.masterGain.gain.setValueAtTime(target,now);
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    this.#updateEngineGain();
    if (!this.paused && !this.muted && this.context?.state === 'suspended') void this.context.resume();
  }

  setEngine(speedMps = 0, boost = false) {
    if (!this.context || !this.engineOscillator) return;
    const now = this.context.currentTime;
    this.engineOscillator.frequency.setTargetAtTime(72 + Math.max(0, speedMps) * 14 + (boost ? 65 : 0), now, 0.06);
    if (this.engineFilter) this.engineFilter.frequency.setTargetAtTime(260 + Math.max(0, speedMps) * 38, now, 0.08);
    if(!this.muted && !this.paused && this.#useSynthMusic())this.#music(now);
  }

  #useSynthMusic() {
    if (this.musicTrack === undefined) return true;
    return this.musicTrack !== null && this.buffers.get('bgm:' + this.musicTrack) === null;
  }

  #music(now) {
    // Original 112 BPM café melody: synthesized locally, no third-party stream.
    const tune=[76,79,83,79,74,79,81,79,72,76,79,76,71,74,79,74,69,72,76,72,72,76,81,76,71,74,79,74,74,77,83,79];
    const bass=[48,48,45,45,41,41,43,43];
    if(this.nextNote<now-.1)this.nextNote=now+.02;
    while(this.nextNote<now+.18){
      const i=this.noteIndex++;
      this.#note(tune[i%tune.length],this.nextNote,.17,.018,'triangle');
      if(i%4===0)this.#note(bass[Math.floor(i/4)%bass.length],this.nextNote,.7,.012,'sine');
      this.nextNote+=60/112/2;
    }
  }

  #note(midi,start,duration,level,type) {
    const osc=this.context.createOscillator(),gain=this.context.createGain();
    osc.type=type;osc.frequency.value=440*2**((midi-69)/12);
    gain.gain.setValueAtTime(.0001,start);gain.gain.exponentialRampToValueAtTime(level,start+.012);
    gain.gain.exponentialRampToValueAtTime(.0001,start+duration);
    osc.connect(gain).connect(this.masterGain);osc.start(start);osc.stop(start+duration+.02);
    osc.onended=()=>{osc.disconnect();gain.disconnect();};
  }

  #updateEngineGain() {
    if (!this.context || !this.engineGain) return;
    const target = this.muted || this.paused ? 0 : 0.025;
    this.engineGain.gain.setTargetAtTime(target, this.context.currentTime, 0.08);
  }

  async cue(kind) { await this.play(kind); }

  // D37: short oscillator-only effects, used as the fallback when a recorded file is missing. Each kind is throttled so events never stack up.
  #sfx(kind) {
    const ctx = this.context, now = ctx.currentTime;
    this.sfxLast ??= {};
    if (now - (this.sfxLast[kind] ?? -1) < 0.08) return;
    this.sfxLast[kind] = now;
    let t = now;
    for (const [type, f0, f1, dur, level, delay = 0] of SFX[kind]) {
      const start = t + delay, osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f0, start);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), start + dur);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(level, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(gain).connect(this.masterGain);
      osc.start(start); osc.stop(start + dur + 0.02);
      osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    }
  }

  async stop() {
    if (this.context?.state === 'running') await this.context.suspend();
  }
}
