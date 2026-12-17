'use strict';

window.RummiAudio = (() => {
  let audioCtx = null;
  let soundEnabled = true;

  function isEnabled() { return soundEnabled; }
  function setEnabled(val) { soundEnabled = Boolean(val); if (soundEnabled) ensureAudio(); }
  function toggle() { soundEnabled = !soundEnabled; if (soundEnabled) ensureAudio(); return soundEnabled; }

  function ensureAudio() {
    if (!soundEnabled) return null;
    if (!audioCtx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) audioCtx = new AC(); }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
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
  function playDealFlick(stepIdx = 0) {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    const bufferSize = Math.floor(ctx.sampleRate * 0.042);
    const buf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.32));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1600 + (stepIdx % 4) * 140, now);
    filter.Q.value = 1.4;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    noise.connect(filter); filter.connect(gain); gain.connect(ctx.destination);
    noise.start(now);

    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'triangle';
    const baseFreq = 460 + (stepIdx % 4) * 35;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(210, now + 0.036);
    oscGain.gain.setValueAtTime(0.075, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(oscGain); oscGain.connect(ctx.destination);
    osc.start(now); osc.stop(now + 0.044);
  }
  function playTilePickup(isMine = true) {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    // 1. 카드/타일 뽑는 스윽(whoosh) 소리
    const swSize = Math.floor(ctx.sampleRate * 0.075);
    const swBuf = ctx.createBuffer(1, swSize, ctx.sampleRate);
    const swData = swBuf.getChannelData(0);
    for (let i = 0; i < swSize; i++) {
      const env = Math.sin((i / swSize) * Math.PI);
      swData[i] = (Math.random() * 2 - 1) * env;
    }
    const swNoise = ctx.createBufferSource();
    swNoise.buffer = swBuf;
    const swFilter = ctx.createBiquadFilter();
    swFilter.type = 'bandpass';
    swFilter.frequency.setValueAtTime(900, now);
    swFilter.frequency.exponentialRampToValueAtTime(isMine ? 2400 : 1850, now + 0.07);
    swFilter.Q.value = 1.6;
    const swGain = ctx.createGain();
    swGain.gain.setValueAtTime(isMine ? 0.22 : 0.14, now);
    swGain.gain.exponentialRampToValueAtTime(0.001, now + 0.078);
    swNoise.connect(swFilter); swFilter.connect(swGain); swGain.connect(ctx.destination);
    swNoise.start(now);

    // 2. 타일 픽업 상승 톤
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isMine ? 420 : 350, now);
    osc.frequency.exponentialRampToValueAtTime(isMine ? 740 : 540, now + 0.085);
    oscGain.gain.setValueAtTime(isMine ? 0.14 : 0.08, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(oscGain); oscGain.connect(ctx.destination);
    osc.start(now); osc.stop(now + 0.1);

    // 3. 플레이어에게 도착 시 가벼운 착지 탁 소리
    const landAt = now + 0.22;
    const clackOsc = ctx.createOscillator();
    const clackGain = ctx.createGain();
    clackOsc.type = 'triangle';
    clackOsc.frequency.setValueAtTime(isMine ? 560 : 440, landAt);
    clackOsc.frequency.exponentialRampToValueAtTime(200, landAt + 0.04);
    clackGain.gain.setValueAtTime(isMine ? 0.12 : 0.065, landAt);
    clackGain.gain.exponentialRampToValueAtTime(0.001, landAt + 0.045);
    clackOsc.connect(clackGain); clackGain.connect(ctx.destination);
    clackOsc.start(landAt); clackOsc.stop(landAt + 0.05);
  }

  return {
    isEnabled, setEnabled, toggle, ensureAudio,
    playClack, playHoldStage, playTick, playMyTurnAlert,
    playSuccessChord, playVictoryFanfare, playErrorBuzz,
    playDealFlick, playTilePickup,
  };
})();
