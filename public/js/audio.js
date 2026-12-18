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
  function triggerBakeliteClick(ctx, time, freq = 2250, vol = 0.22, bodyFreq = 420) {
    const len = Math.floor(ctx.sampleRate * 0.018);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.18));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(freq, time);
    bp.Q.value = 3.2;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(vol, time);
    ng.gain.exponentialRampToValueAtTime(0.001, time + 0.022);
    noise.connect(bp); bp.connect(ng); ng.connect(ctx.destination);
    noise.start(time);

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(bodyFreq, time);
    osc.frequency.exponentialRampToValueAtTime(bodyFreq * 0.42, time + 0.028);
    og.gain.setValueAtTime(vol * 0.48, time);
    og.gain.exponentialRampToValueAtTime(0.001, time + 0.032);
    osc.connect(og); og.connect(ctx.destination);
    osc.start(time); osc.stop(time + 0.036);
  }
  function playTileDrawSound(isMine = true) {
    const ctx = ensureAudio(); if (!ctx) return;
    const now = ctx.currentTime;
    if (isMine) {
      // 더미에서 타일 집는 경쾌한 아크릴 "딸깍" + 받침대 착지 "탁"
      triggerBakeliteClick(ctx, now, 2550, 0.2, 520);
      triggerBakeliteClick(ctx, now + 0.21, 1450, 0.26, 330);
    } else {
      // 상대/AI 뽑기: 부드럽고 간결한 타일 "톡"
      triggerBakeliteClick(ctx, now + 0.04, 1950, 0.13, 390);
    }
  }

  return {
    isEnabled, setEnabled, toggle, ensureAudio,
    playClack, playHoldStage, playTick, playMyTurnAlert,
    playSuccessChord, playVictoryFanfare, playErrorBuzz,
    playTileDrawSound,
  };
})();
