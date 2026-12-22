'use strict';

window.RummiAudio = (() => {
  let audioCtx = null;
  let soundEnabled = true;
  const countdownBuffers = {};
  let countdownPreloadStarted = false;

  function isEnabled() { return soundEnabled; }
  function setEnabled(val) { soundEnabled = Boolean(val); if (soundEnabled) ensureAudio(); }
  function toggle() { soundEnabled = !soundEnabled; if (soundEnabled) ensureAudio(); return soundEnabled; }

  function preloadCountdownVoices(ctx) {
    if (countdownPreloadStarted || !ctx) return;
    countdownPreloadStarted = true;
    [5, 4, 3, 2, 1].forEach((sec) => {
      fetch(`/audio/${sec}.mp3`)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((buf) => (buf ? ctx.decodeAudioData(buf) : null))
        .then((decoded) => { if (decoded) countdownBuffers[sec] = decoded; })
        .catch(() => {});
    });
  }

  function ensureAudio() {
    if (!soundEnabled) return null;
    if (!audioCtx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) audioCtx = new AC(); }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    if (audioCtx) preloadCountdownVoices(audioCtx);
    return audioCtx;
  }
  function playClack(isMagnet = false) {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime, bufferSize = Math.floor(ctx.sampleRate * 0.032);
    const buf = ctx.createBuffer(1, bufferSize, ctx.sampleRate), data = buf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.25));
    const noise = ctx.createBufferSource(); noise.buffer = buf;
    const filter = ctx.createBiquadFilter(); filter.type = 'bandpass'; filter.frequency.value = isMagnet ? 1850 : 1400; filter.Q.value = 1.8;
    const gain = ctx.createGain(); gain.gain.setValueAtTime(0.3, now); gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    noise.connect(filter); filter.connect(gain); gain.connect(ctx.destination); noise.start(now);
    const osc = ctx.createOscillator(), oscGain = ctx.createGain();
    osc.type = 'triangle'; osc.frequency.setValueAtTime(isMagnet ? 520 : 380, now); osc.frequency.exponentialRampToValueAtTime(160, now + 0.045);
    oscGain.gain.setValueAtTime(0.16, now); oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(oscGain); oscGain.connect(ctx.destination); osc.start(now); osc.stop(now + 0.055);
  }
  function playHoldStage(stage) {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    (stage === 1 ? [523.25] : stage === 2 ? [659.25] : [783.99, 1046.5]).forEach((f, idx) => {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = 'sine'; osc.frequency.setValueAtTime(f, now + idx * 0.04);
      g.gain.setValueAtTime(0.14, now + idx * 0.04); g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.04 + 0.16);
      osc.connect(g); g.connect(ctx.destination); osc.start(now + idx * 0.04); osc.stop(now + idx * 0.04 + 0.18);
    });
  }
  function playTick(urgent = false) {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime, osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = 'sine'; osc.frequency.setValueAtTime(urgent ? 880 : 620, now);
    g.gain.setValueAtTime(urgent ? 0.09 : 0.04, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(g); g.connect(ctx.destination); osc.start(now); osc.stop(now + 0.05);
  }
  function playMyTurnAlert() {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    [783.99, 1046.5, 1318.51].forEach((freq, idx) => {
      const osc = ctx.createOscillator(), g = ctx.createGain(), t0 = now + idx * 0.09;
      osc.type = 'triangle'; osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.22, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
      osc.connect(g); g.connect(ctx.destination); osc.start(t0); osc.stop(t0 + 0.25);
    });
  }
  function playSuccessChord() {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = 'triangle'; osc.frequency.setValueAtTime(f, now + i * 0.055);
      g.gain.setValueAtTime(0.12, now + i * 0.055); g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 0.25);
      osc.connect(g); g.connect(ctx.destination); osc.start(now + i * 0.055); osc.stop(now + i * 0.055 + 0.26);
    });
  }
  function playVictoryFanfare() {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    [{ f: 523.25, t: 0, d: 0.14 }, { f: 659.25, t: 0.11, d: 0.14 }, { f: 783.99, t: 0.22, d: 0.16 }, { f: 1046.5, t: 0.36, d: 0.48 }, { f: 783.99, t: 0.56, d: 0.14 }, { f: 1046.5, t: 0.70, d: 0.65 }].forEach(({ f, t, d }) => {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = 'triangle'; osc.frequency.setValueAtTime(f, now + t);
      g.gain.setValueAtTime(0.18, now + t); g.gain.exponentialRampToValueAtTime(0.001, now + t + d);
      osc.connect(g); g.connect(ctx.destination); osc.start(now + t); osc.stop(now + t + d + 0.02);
    });
  }
  function playErrorBuzz() {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime, osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = 'sawtooth'; osc.frequency.setValueAtTime(190, now); osc.frequency.linearRampToValueAtTime(140, now + 0.16);
    g.gain.setValueAtTime(0.1, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g); g.connect(ctx.destination); osc.start(now); osc.stop(now + 0.19);
  }

  function playDealTile(index = 0, soft = false) {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    const pitchJitter = 0.94 + ((index * 37) % 13) * 0.01;
    const vol = soft ? 0.52 : 1.0;

    // 1) Crisp melamine-on-wood impact transient
    const bufferSize = Math.floor(ctx.sampleRate * 0.022);
    const buf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.22));
    }
    const noise = ctx.createBufferSource(); noise.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = Math.round(1920 * pitchJitter);
    filter.Q.value = 2.1;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.26 * vol, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.026);
    noise.connect(filter); filter.connect(nGain); nGain.connect(ctx.destination);
    noise.start(now);

    // 2) Short wooden-rack body resonance
    const osc = ctx.createOscillator(), oscGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(Math.round(520 * pitchJitter), now);
    osc.frequency.exponentialRampToValueAtTime(195, now + 0.032);
    oscGain.gain.setValueAtTime(0.11 * vol, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.036);
    osc.connect(oscGain); oscGain.connect(ctx.destination);
    osc.start(now); osc.stop(now + 0.04);
  }

  function playTileSlide(soft = false) {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    const vol = soft ? 0.45 : 1.0;
    const bufferSize = Math.floor(ctx.sampleRate * 0.055);
    const buf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      const env = Math.sin((i / bufferSize) * Math.PI);
      data[i] = (Math.random() * 2 - 1) * env * 0.65;
    }
    const noise = ctx.createBufferSource(); noise.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(980, now);
    filter.frequency.exponentialRampToValueAtTime(1650, now + 0.05);
    filter.Q.value = 1.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.08 * vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.058);
    noise.connect(filter); filter.connect(g); g.connect(ctx.destination);
    noise.start(now);
  }

  function playTileDraw(soft = false) {
    playTileSlide(soft);
    setTimeout(() => playDealTile(Math.floor(Math.random() * 10), soft), 220);
  }

  function playTimerTenSecAlert() {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    [880, 659.25, 554.37].forEach((freq, i) => {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      const t0 = now + i * 0.12;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.22, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.01, t0 + 0.35);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(t0); osc.stop(t0 + 0.4);
    });
  }

  function playCountdownVoice(seconds) {
    const ctx = ensureAudio(); if (!ctx) return false;
    const buffer = countdownBuffers[seconds];
    if (buffer) {
      try {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start(0);
        return true;
      } catch (_e) {}
    }
    // Fallback two-tone chime if voice buffer is still decoding
    const now = ctx.currentTime;
    [880, 659.25].forEach((freq, i) => {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      const t0 = now + i * 0.15;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.2, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.01, t0 + 0.3);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(t0); osc.stop(t0 + 0.4);
    });
    return false;
  }

  return {
    isEnabled, setEnabled, toggle, ensureAudio,
    playClack, playDealTile, playTileSlide, playTileDraw,
    playTimerTenSecAlert, playCountdownVoice,
    playHoldStage, playTick, playMyTurnAlert,
    playSuccessChord, playVictoryFanfare, playErrorBuzz,
  };
})();
