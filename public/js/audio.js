'use strict';

window.RummiAudio = (() => {
  let audioCtx = null;
  let soundEnabled = true;
  let keepAliveStarted = false;
  let cachedNoiseBuf = null;

  function isEnabled() { return soundEnabled; }
  function setEnabled(val) { soundEnabled = Boolean(val); if (soundEnabled) ensureAudio(); }
  function toggle() { soundEnabled = !soundEnabled; if (soundEnabled) ensureAudio(); return soundEnabled; }

  function buildNoiseBuffer(ctx) {
    const bufferSize = Math.floor(ctx.sampleRate * 0.032);
    const buf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.25));
    }
    return buf;
  }

  function startKeepAlive(ctx) {
    if (keepAliveStarted || !ctx) return;
    try {
      // 무음 루프 버퍼로 모바일/OS/블루투스 오디오 절전(슬립) 방지 -> 재생 딜레이 제거
      const silentBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.5), ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silentBuf;
      src.loop = true;
      const g = ctx.createGain();
      g.gain.value = 0.00001;
      src.connect(g);
      g.connect(ctx.destination);
      src.start(0);
      keepAliveStarted = true;
    } catch (_e) {}
  }

  function ensureAudio() {
    if (!soundEnabled) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        try {
          audioCtx = new AC({ latencyHint: 'interactive' });
        } catch (_e) {
          audioCtx = new AC();
        }
      }
    }
    if (!audioCtx) return null;
    if (!cachedNoiseBuf) cachedNoiseBuf = buildNoiseBuffer(audioCtx);
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().then(() => startKeepAlive(audioCtx)).catch(() => {});
    } else if (audioCtx.state === 'running') {
      startKeepAlive(audioCtx);
    }
    return audioCtx;
  }

  // 첫 터치/클릭 시 오디오 컨텍스트 즉시 예열
  function unlockOnGesture() {
    if (soundEnabled) ensureAudio();
  }
  window.addEventListener('pointerdown', unlockOnGesture, { passive: true });
  window.addEventListener('touchstart', unlockOnGesture, { passive: true });
  window.addEventListener('keydown', unlockOnGesture, { passive: true });

  function playClack(isMagnet = false) {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    const noise = ctx.createBufferSource();
    noise.buffer = cachedNoiseBuf || buildNoiseBuffer(ctx);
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
    [880, 1174.66, 1318.51].forEach((freq, idx) => {
      const osc = ctx.createOscillator(), g = ctx.createGain(), t0 = now + idx * 0.048;
      osc.type = 'triangle'; osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.24, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.15);
      osc.connect(g); g.connect(ctx.destination); osc.start(t0); osc.stop(t0 + 0.16);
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

  return {
    isEnabled, setEnabled, toggle, ensureAudio,
    playClack, playHoldStage, playTick, playMyTurnAlert,
    playSuccessChord, playVictoryFanfare, playErrorBuzz,
  };
})();
