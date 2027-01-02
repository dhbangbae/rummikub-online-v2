  (() => {
    'use strict';

    const COLORS = ['black', 'red', 'blue', 'orange'];
    const COLOR_ORDER = { black: 0, red: 1, blue: 2, orange: 3 };
    const GROUP_COLORS = ['black', 'blue', 'orange', 'red'];
    const GROUP_COLOR_ORDER = { black: 0, blue: 1, orange: 2, red: 3 };
    const COLOR_LABEL_KO = { black: '검정', red: '빨강', blue: '파랑', orange: '노랑' };
    const COLOR_CHIP_CLS = {
      black: 'bg-slate-900 border-slate-400 text-white',
      red: 'bg-red-950/90 border-red-400 text-red-200',
      blue: 'bg-blue-950/90 border-sky-400 text-sky-200',
      orange: 'bg-amber-950/90 border-amber-400 text-amber-200',
    };
    const GRID_COLS = 22;
    const GRID_ROWS = 8;
    const TURN_SECONDS = 40;
    const HOLD_STEP_SEC = 0.25;
    const MAGNET_COL_THRESHOLD = 1.42;
    const MAGNET_ROW_THRESHOLD = 0.8;
    const AVATAR_STYLES = [
      { bg: 'from-sky-400 to-blue-700', emoji: '😎' },
      { bg: 'from-emerald-400 to-teal-700', emoji: '🧔' },
      { bg: 'from-amber-400 to-orange-700', emoji: '👩' },
      { bg: 'from-fuchsia-400 to-purple-700', emoji: '🕶️' },
    ];

    const STORAGE_NAME_KEY = 'rummikub_player_name';
    const STORAGE_SID_KEY = 'rummikub_session_id';
    const STORAGE_GUEST_KEY = 'rummikub_guest_name';
    let sessionId = sessionStorage.getItem(STORAGE_SID_KEY);
    if (!sessionId) { sessionId = 'sid-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); sessionStorage.setItem(STORAGE_SID_KEY, sessionId); }
    const socket = typeof io !== 'undefined' ? io() : null;


    const {
      ensureAudio,
      playClack,
      playDealTile,
      playTileSlide,
      playTimerTenSecAlert,
      playCountdownVoice,
      playHoldStage,
      playTick,
      playMyTurnAlert,
      playSuccessChord,
      playVictoryFanfare,
      playErrorBuzz,
    } = window.RummiAudio;

    // ==================== TILE DEAL & DRAW ANIMATIONS ====================
    let activeTileAnimTimers = [];
    let activeTileAnimFlyers = [];
    const hiddenAnimatingTileIds = new Set();
    let isDealAnimActive = false;
    let isSelfDrawAnimActive = false;
    let opponentDrawAnimCount = 0;
    let pendingMyTurnAlertAfterDeal = false;

    function maybeFlushPendingMyTurnAlert(delayMs = 150) {
      if (!isDealAnimActive && opponentDrawAnimCount === 0 && pendingMyTurnAlertAfterDeal) {
        pendingMyTurnAlertAfterDeal = false;
        if (isMyTurn()) {
          const t = setTimeout(() => { if (isMyTurn()) showMyTurnBanner(); }, delayMs);
          activeTileAnimTimers.push(t);
        }
      }
    }

    function finishInitialDealAnim() {
      isDealAnimActive = false;
      maybeFlushPendingMyTurnAlert(180);
    }

    function clearTileAnimations(flushMyTurnAlert = false) {
      for (const tid of activeTileAnimTimers) clearTimeout(tid);
      activeTileAnimTimers = [];
      for (const el of activeTileAnimFlyers) {
        if (el && el.parentNode) el.parentNode.removeChild(el);
      }
      activeTileAnimFlyers = [];
      hiddenAnimatingTileIds.clear();
      isDealAnimActive = false;
      isSelfDrawAnimActive = false;
      opponentDrawAnimCount = 0;
      const shouldFlush = flushMyTurnAlert && pendingMyTurnAlertAfterDeal && isMyTurn();
      pendingMyTurnAlertAfterDeal = false;
      document.querySelectorAll('#woodRack .rk-tile.deal-waiting').forEach((el) => {
        el.classList.remove('deal-waiting');
      });
      if (shouldFlush) showMyTurnBanner();
    }

    function getDrawOriginPoint() {
      if (btnEndTurn && !btnEndTurn.closest('.hidden') && btnEndTurn.offsetWidth > 0) {
        const r = btnEndTurn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      if (boardViewport && boardViewport.offsetWidth > 0) {
        const r = boardViewport.getBoundingClientRect();
        return { x: r.right - 28, y: r.bottom - 36 };
      }
      return { x: window.innerWidth - 44, y: window.innerHeight - 90 };
    }

    function playInitialDealAnimation(tileIds) {
      const ids = Array.isArray(tileIds) && tileIds.length > 0
        ? tileIds
        : Array.from(woodRack.querySelectorAll('.rk-tile')).map((el) => Number(el.dataset.tileId));
      if (ids.length === 0) { isDealAnimActive = false; return; }

      isDealAnimActive = true;
      const dropDist = layoutMode === 'compact-portrait' ? 120 : 165;
      const staggerMs = 152;
      const dropMs = 470;
      let remaining = ids.length;

      ids.forEach((tileId, i) => {
        const startTimer = setTimeout(() => {
          const tileEl = woodRack.querySelector(`.rk-tile[data-tile-id="${tileId}"]`);
          if (!tileEl) {
            hiddenAnimatingTileIds.delete(tileId);
            if (--remaining <= 0) finishInitialDealAnim();
            return;
          }
          const rect = tileEl.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) {
            hiddenAnimatingTileIds.delete(tileId);
            tileEl.classList.remove('deal-waiting');
            if (--remaining <= 0) finishInitialDealAnim();
            return;
          }

          const flyer = document.createElement('div');
          flyer.className = 'rk-deal-flyer';
          flyer.style.left = `${rect.left}px`;
          flyer.style.top = `${rect.top}px`;
          flyer.style.width = `${rect.width}px`;
          flyer.style.height = `${rect.height}px`;
          flyer.style.opacity = '0.32';
          flyer.style.transform = `translate3d(0, ${-dropDist}px, 0) scale(0.94)`;
          document.body.appendChild(flyer);
          activeTileAnimFlyers.push(flyer);

          flyer.getBoundingClientRect();
          flyer.style.transition = `transform ${dropMs}ms cubic-bezier(0.22, 0.72, 0.32, 1), opacity ${Math.round(dropMs * 0.72)}ms ease-out`;
          flyer.style.opacity = '0.96';
          flyer.style.transform = 'translate3d(0, 0, 0) scale(1)';

          // 시각적 착지 직전(약 76% 지점)에 타일 착지음을 맞춰 애니메이션 종료 후 여분 소리 방지
          const soundTimer = setTimeout(() => {
            playDealTile(i, false);
          }, Math.round(dropMs * 0.76));
          activeTileAnimTimers.push(soundTimer);

          const landTimer = setTimeout(() => {
            if (flyer.parentNode) flyer.parentNode.removeChild(flyer);
            const idx = activeTileAnimFlyers.indexOf(flyer);
            if (idx !== -1) activeTileAnimFlyers.splice(idx, 1);
            hiddenAnimatingTileIds.delete(tileId);
            const curEl = woodRack.querySelector(`.rk-tile[data-tile-id="${tileId}"]`);
            if (curEl) {
              curEl.classList.remove('deal-waiting');
              curEl.classList.add('deal-landed');
              const cleanLand = setTimeout(() => curEl.classList.remove('deal-landed'), 360);
              activeTileAnimTimers.push(cleanLand);
            }
            if (--remaining <= 0) finishInitialDealAnim();
          }, dropMs);
          activeTileAnimTimers.push(landTimer);
        }, i * staggerMs);
        activeTileAnimTimers.push(startTimer);
      });
    }

    function animateSelfTileDraw(addedIds) {
      if (!Array.isArray(addedIds) || addedIds.length === 0) return;
      isSelfDrawAnimActive = true;
      const isCompact = layoutMode === 'compact-portrait';
      const flyMs = 190;
      let remaining = addedIds.length;

      addedIds.forEach((tileId, i) => {
        const launchTimer = setTimeout(() => {
          const tileEl = woodRack.querySelector(`.rk-tile[data-tile-id="${tileId}"]`);
          if (!tileEl) {
            hiddenAnimatingTileIds.delete(tileId);
            if (--remaining <= 0) isSelfDrawAnimActive = false;
            return;
          }
          const rect = tileEl.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) {
            hiddenAnimatingTileIds.delete(tileId);
            tileEl.classList.remove('deal-waiting');
            if (--remaining <= 0) isSelfDrawAnimActive = false;
            return;
          }
          playTileSlide(false);

          const offsetX = isCompact ? 34 : 48;
          const offsetY = isCompact ? -42 : -54;
          const startX = rect.left + offsetX;
          const startY = rect.top + offsetY;
          const dx = rect.left - startX;
          const dy = rect.top - startY;

          const flyer = tileEl.cloneNode(true);
          flyer.classList.remove('deal-waiting', 'deal-landed', 'newly-drawn');
          flyer.style.position = 'fixed';
          flyer.style.pointerEvents = 'none';
          flyer.style.zIndex = '9990';
          flyer.style.left = `${startX}px`;
          flyer.style.top = `${startY}px`;
          flyer.style.width = `${rect.width}px`;
          flyer.style.height = `${rect.height}px`;
          flyer.style.opacity = '0.6';
          flyer.style.willChange = 'transform, opacity';
          flyer.style.boxShadow = '0 2px 0 #b8b09d, 0 8px 18px rgba(4, 14, 38, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.95)';
          flyer.style.transform = 'translate3d(0, 0, 0) scale(0.9) rotate(5deg)';
          document.body.appendChild(flyer);
          activeTileAnimFlyers.push(flyer);

          const anim = flyer.animate([
            { transform: 'translate3d(0, 0, 0) scale(0.9) rotate(5deg)', opacity: 0.6 },
            { transform: `translate3d(${dx * 0.45}px, ${dy * 0.45 - 14}px, 0) scale(1.05) rotate(1deg)`, opacity: 1, offset: 0.45 },
            { transform: `translate3d(${dx}px, ${dy}px, 0) scale(1) rotate(0deg)`, opacity: 1 },
          ], { duration: flyMs, easing: 'cubic-bezier(0.22, 0.9, 0.32, 1)', fill: 'forwards' });

          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            if (flyer.parentNode) flyer.parentNode.removeChild(flyer);
            const fIdx = activeTileAnimFlyers.indexOf(flyer);
            if (fIdx !== -1) activeTileAnimFlyers.splice(fIdx, 1);
            hiddenAnimatingTileIds.delete(tileId);
            const curEl = woodRack.querySelector(`.rk-tile[data-tile-id="${tileId}"]`);
            if (curEl) {
              curEl.classList.remove('deal-waiting');
              curEl.classList.add('newly-drawn');
              const clean = setTimeout(() => curEl.classList.remove('newly-drawn'), 1300);
              activeTileAnimTimers.push(clean);
            }
            playDealTile(i + 3, false);
            if (--remaining <= 0) isSelfDrawAnimActive = false;
          };
          anim.onfinish = finish;
          anim.oncancel = finish;
        }, i * 85);
        activeTileAnimTimers.push(launchTimer);
      });
    }

    function animateOpponentTileDraw(playerIdx, count = 1) {
      const seatEl = playersBar && playersBar.children[playerIdx];
      if (!seatEl) return;
      const targetRect = seatEl.getBoundingClientRect();
      if (targetRect.width <= 0 || targetRect.height <= 0) return;

      const isTopStrip = layoutMode === 'compact-portrait';
      const tileW = isTopStrip ? 33 : 42;
      const tileH = Math.round(tileW * 1.38);
      const endX = targetRect.left + targetRect.width / 2 - tileW / 2;
      const endY = targetRect.top + targetRect.height / 2 - tileH / 2;
      const offsetX = isTopStrip ? 26 : 56;
      const offsetY = isTopStrip ? 42 : -10;
      const startX = endX + offsetX;
      const startY = endY + offsetY;
      const dx = endX - startX;
      const dy = endY - startY;
      const flyMs = 210;
      const clamped = Math.min(3, Math.max(1, count));
      opponentDrawAnimCount += clamped;

      for (let i = 0; i < clamped; i++) {
        const launchTimer = setTimeout(() => {
          playTileSlide(true);
          const flyer = document.createElement('div');
          flyer.className = 'rk-draw-flyer';
          flyer.style.left = `${startX}px`;
          flyer.style.top = `${startY}px`;
          flyer.style.width = `${tileW}px`;
          flyer.style.height = `${tileH}px`;
          document.body.appendChild(flyer);
          activeTileAnimFlyers.push(flyer);

          const anim = flyer.animate([
            { transform: 'translate3d(0, 0, 0) scale(0.88) rotate(6deg)', opacity: 0.25 },
            { transform: `translate3d(${dx * 0.45}px, ${dy * 0.45 - 12}px, 0) scale(1.02) rotate(2deg)`, opacity: 1, offset: 0.45 },
            { transform: `translate3d(${dx}px, ${dy}px, 0) scale(0.62) rotate(-4deg)`, opacity: 0.15 },
          ], { duration: flyMs, easing: 'cubic-bezier(0.22, 0.88, 0.32, 1)', fill: 'forwards' });

          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            if (flyer.parentNode) flyer.parentNode.removeChild(flyer);
            const fIdx = activeTileAnimFlyers.indexOf(flyer);
            if (fIdx !== -1) activeTileAnimFlyers.splice(fIdx, 1);
            const curSeat = playersBar && playersBar.children[playerIdx];
            if (curSeat) {
              curSeat.classList.remove('seat-draw-pulse');
              void curSeat.offsetWidth;
              curSeat.classList.add('seat-draw-pulse');
              const clean = setTimeout(() => curSeat.classList.remove('seat-draw-pulse'), 480);
              activeTileAnimTimers.push(clean);
            }
            playDealTile(i, true);
            opponentDrawAnimCount = Math.max(0, opponentDrawAnimCount - 1);
            maybeFlushPendingMyTurnAlert(120);
          };
          anim.onfinish = finish;
          anim.oncancel = finish;
        }, i * 90);
        activeTileAnimTimers.push(launchTimer);
      }
    }

    // ==================== VICTORY CONFETTI ====================
    const victoryFxCanvas = document.getElementById('victoryFxCanvas');
    const victoryBannerWrap = document.getElementById('victoryBannerWrap');
    let victoryFxRaf = null, victoryParticles = [];
    function stopVictoryEffects() {
      if (victoryFxRaf) { cancelAnimationFrame(victoryFxRaf); victoryFxRaf = null; }
      victoryParticles = [];
      if (victoryFxCanvas) { const ctx = victoryFxCanvas.getContext('2d'); if (ctx) ctx.clearRect(0, 0, victoryFxCanvas.width, victoryFxCanvas.height); }
    }
    function startVictoryEffects(isMyWin) {
      stopVictoryEffects();
      if (!victoryFxCanvas) return;
      const ctx = victoryFxCanvas.getContext('2d'); if (!ctx) return;
      victoryFxCanvas.width = window.innerWidth; victoryFxCanvas.height = window.innerHeight;
      const palette = ['#fde047', '#fb923c', '#38bdf8', '#4ade80', '#f472b6', '#ffffff', '#facc15'];
      function spawnBurst(cx, cy, count, speedScale = 1) {
        for (let i = 0; i < count; i++) {
          const a = Math.random() * Math.PI * 2, s = (2.5 + Math.random() * 6.5) * speedScale;
          victoryParticles.push({ x: cx, y: cy, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 1.8 * speedScale, size: 5 + Math.random() * 6, color: palette[Math.floor(Math.random() * palette.length)], rot: Math.random() * Math.PI * 2, vRot: (Math.random() - 0.5) * 0.25, life: 1, decay: 0.008 + Math.random() * 0.008, shape: Math.random() < 0.35 ? 'circle' : 'rect' });
        }
      }
      const w = victoryFxCanvas.width, h = victoryFxCanvas.height;
      spawnBurst(w * 0.5, h * 0.36, isMyWin ? 90 : 45, 1.1);
      if (isMyWin) {
        setTimeout(() => { if (state.phase === 'gameover') spawnBurst(w * 0.25, h * 0.3, 60, 1.0); }, 280);
        setTimeout(() => { if (state.phase === 'gameover') spawnBurst(w * 0.75, h * 0.3, 60, 1.0); }, 520);
        setTimeout(() => { if (state.phase === 'gameover') spawnBurst(w * 0.5, h * 0.24, 70, 1.15); }, 900);
      }
      function animate() {
        if (state.phase !== 'gameover') { stopVictoryEffects(); return; }
        ctx.clearRect(0, 0, victoryFxCanvas.width, victoryFxCanvas.height);
        if (isMyWin && victoryParticles.length < 140 && Math.random() < 0.35) {
          victoryParticles.push({ x: Math.random() * victoryFxCanvas.width, y: -10, vx: (Math.random() - 0.5) * 1.4, vy: 1.8 + Math.random() * 2.4, size: 5 + Math.random() * 5, color: palette[Math.floor(Math.random() * palette.length)], rot: Math.random() * Math.PI * 2, vRot: (Math.random() - 0.5) * 0.18, life: 1, decay: 0.0045, shape: 'rect' });
        }
        for (let i = victoryParticles.length - 1; i >= 0; i--) {
          const p = victoryParticles[i];
          p.x += p.vx; p.y += p.vy; p.vy += 0.11; p.vx *= 0.99; p.rot += p.vRot; p.life -= p.decay;
          if (p.life <= 0 || p.y > victoryFxCanvas.height + 24) { victoryParticles.splice(i, 1); continue; }
          ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, p.life)); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.fillStyle = p.color;
          if (p.shape === 'circle') { ctx.beginPath(); ctx.arc(0, 0, p.size * 0.45, 0, Math.PI * 2); ctx.fill(); }
          else ctx.fillRect(-p.size / 2, -p.size * 0.3, p.size, p.size * 0.6);
          ctx.restore();
        }
        if (victoryParticles.length > 0 || isMyWin) victoryFxRaf = requestAnimationFrame(animate); else victoryFxRaf = null;
      }
      victoryFxRaf = requestAnimationFrame(animate);
    }

    // ==================== STATE ====================
    let selectedMaxPlayers = 4, hasEnteredLobby = false, myPlayerName = localStorage.getItem(STORAGE_NAME_KEY) || '';
    let lobbyUsersData = [], lobbyRoomsData = [], lobbyChatHistory = [], roomChatHistory = [];
    let pendingServerState = null, lastPreviewEmitAt = 0, lastTimerTickAt = Date.now(), resyncInFlight = false, endTurnInFlight = false, redealDecisionInFlight = false;
    let layoutMode = 'desktop';
    let inGameChatOpen = false, inGameChatUserMinimized = false, chatDisplayMode = 'floating', activeChatTab = 'room';
    let roomUnreadCount = 0, globalUnreadCount = 0, inGameChatLoadedCode = null, inGamePeekTimer = null, pendingConfirmHandler = null;

    const state = {
      code: null, phase: 'lobby', maxPlayers: 4, gameMode: 'practice', currentSetNumber: 1, rotationInfo: null, hostSessionId: null, players: [], myPlayerIndex: -1,
      isSpectator: false, spectatorViewingIdx: 0, spectatorCount: 0, spectators: [],
      isReplayMode: false,
      currentPlayerIndex: 0, poolCount: 106, timeLeft: TURN_SECONDS, finalRoundTurnsLeft: null, finalRoundTriggerName: null,
      redealInfo: null,
      board: Array.from({ length: GRID_ROWS }, () => Array(GRID_COLS).fill(null)),
      myRack: Array(20).fill(null), playedFromRackIds: new Set(), recentAITileIds: new Set(),
      prevRecentAITileIds: new Set(), newlyHighlightedAIIds: new Set(), hasBoardChanged: false, evalState: null, gameOverData: null,
      viewColStart: 0, viewRowStart: 0, viewCols: 22, viewRows: 8, cellW: 48, cellH: 66, rowGap: 16, rowStep: 82,
      peakViewCols: 0, peakViewRows: 0, lockedMaxCellW: Infinity, lastLayoutAvailW: 0, lastLayoutAvailH: 0,
    };

    const interact = {
      active: false, pointerId: null, pointerType: 'mouse', captureEl: null, originType: null,
      anchorTile: null, anchorPos: null, fullGroupTiles: [], selectedTiles: [], draggingExistingLifted: false,
      startX: 0, startY: 0, dragOriginX: 0, dragOriginY: 0, currX: 0, currY: 0, dragLiftY: 12,
      holdStart: 0, holdStage: 0, holdRaf: null, isDragging: false, snapTarget: null,
    };
    const lifted = { active: false, originType: null, tiles: [] };

    // ==================== DOM REFS ====================
    const tableRoot = document.getElementById('tableRoot');
    const boardViewport = document.getElementById('boardViewport');
    const boardGrid = document.getElementById('boardGrid');
    const magnetGhost = document.getElementById('magnetGhost');
    const remoteDragGhost = document.getElementById('remoteDragGhost');
    const rackWrap = document.getElementById('rackWrap');
    const woodRack = document.getElementById('woodRack');
    const rackRow0 = document.getElementById('rackRow0');
    const rackRow1 = document.getElementById('rackRow1');
    const spectatorBottomBar = document.getElementById('spectatorBottomBar');
    const spectatorStatusInfo = document.getElementById('spectatorStatusInfo');
    const spectatorPlayerTabs = document.getElementById('spectatorPlayerTabs');
    const spectatorPoolCount = document.getElementById('spectatorPoolCount');
    const rightControlsAside = document.getElementById('rightControlsAside');
    const playersBar = document.getElementById('playersBar');
    const roomCodeBadgeWrap = document.getElementById('roomCodeBadgeWrap');
    const hudRoomCode = document.getElementById('hudRoomCode');
    const rotationBadge = document.getElementById('rotationBadge');
    const poolCountBadge = document.getElementById('poolCountBadge');
    const turnStatusText = document.getElementById('turnStatusText');
    const meldStatusBadge = document.getElementById('meldStatusBadge');
    const spectatorModeBadge = document.getElementById('spectatorModeBadge');
    const spectatorCountBadge = document.getElementById('spectatorCountBadge');
    const finalRoundBadge = document.getElementById('finalRoundBadge');
    const btnSortRun = document.getElementById('btnSortRun');
    const btnSortGroup = document.getElementById('btnSortGroup');
    const btnEndTurn = document.getElementById('btnEndTurn');
    const btnEndTurnSymbol = document.getElementById('btnEndTurnSymbol');
    const btnEndTurnLabel = document.getElementById('btnEndTurnLabel');
    const holdRingContainer = document.getElementById('holdRingContainer');
    const holdRingArc = document.getElementById('holdRingArc');
    const holdRingCount = document.getElementById('holdRingCount');
    const holdRingLabel = document.getElementById('holdRingLabel');
    const dragLayer = document.getElementById('dragLayer');
    const liftedBanner = document.getElementById('liftedBanner');
    const liftedBannerText = document.getElementById('liftedBannerText');
    const btnCancelLifted = document.getElementById('btnCancelLifted');
    const redealOverlay = document.getElementById('redealOverlay');
    const redealPromptCard = document.getElementById('redealPromptCard');
    const redealCountdownBadge = document.getElementById('redealCountdownBadge');
    const redealPairsChips = document.getElementById('redealPairsChips');
    const btnRequestRedeal = document.getElementById('btnRequestRedeal');
    const btnKeepInitialHand = document.getElementById('btnKeepInitialHand');
    const redealWaitPill = document.getElementById('redealWaitPill');
    const redealWaitText = document.getElementById('redealWaitText');
    const myTurnAlertEl = document.getElementById('myTurnAlert');
    const toastBox = document.getElementById('toastBox');
    const toastInner = document.getElementById('toastInner');

    const btnLeaveRoom = document.getElementById('btnLeaveRoom');
    const btnCloseRoom = document.getElementById('btnCloseRoom');
    const btnCloseRoomWaiting = document.getElementById('btnCloseRoomWaiting');
    const btnCloseRoomGameOver = document.getElementById('btnCloseRoomGameOver');
    const confirmActionModal = document.getElementById('confirmActionModal');
    const confirmActionTitle = document.getElementById('confirmActionTitle');
    const confirmActionDesc = document.getElementById('confirmActionDesc');
    const btnConfirmActionOk = document.getElementById('btnConfirmActionOk');
    const btnConfirmActionCancel = document.getElementById('btnConfirmActionCancel');

    const nicknameModal = document.getElementById('nicknameModal');
    const nicknameError = document.getElementById('nicknameError');
    const chatLobbyModal = document.getElementById('chatLobbyModal');
    const gameMenuModal = document.getElementById('gameMenuModal');
    const lobbyOnlineBadge = document.getElementById('lobbyOnlineBadge');
    const lobbyMyName = document.getElementById('lobbyMyName');
    const lobbyUsersList = document.getElementById('lobbyUsersList');
    const lobbyChatMessages = document.getElementById('lobbyChatMessages');
    const lobbyChatForm = document.getElementById('lobbyChatForm');
    const inputChatMessage = document.getElementById('inputChatMessage');
    const openRoomsCountBadge = document.getElementById('openRoomsCountBadge');
    const openRoomsList = document.getElementById('openRoomsList');
    const mobileOpenRoomsList = document.getElementById('mobileOpenRoomsList');
    const mobileLobbyUsersList = document.getElementById('mobileLobbyUsersList');
    const mobileRoomsCountBadge = document.getElementById('mobileRoomsCountBadge');
    const mobileUsersCountBadge = document.getElementById('mobileUsersCountBadge');
    const inputPlayerName = document.getElementById('inputPlayerName');
    const inputRoomCode = document.getElementById('inputRoomCode');
    const lobbyError = document.getElementById('lobbyError');
    const waitingModal = document.getElementById('waitingModal');
    const waitingRoomCode = document.getElementById('waitingRoomCode');
    const waitingPlayerCount = document.getElementById('waitingPlayerCount');
    const waitingPlayersList = document.getElementById('waitingPlayersList');
    const hostStartControls = document.getElementById('hostStartControls');
    const guestWaitMsg = document.getElementById('guestWaitMsg');
    const gameOverModal = document.getElementById('gameOverModal');

    const btnInGameChat = document.getElementById('btnInGameChat');
    const inGameChatBadge = document.getElementById('inGameChatBadge');
    const inGameChatPanel = document.getElementById('inGameChatPanel');
    const inGameChatHeader = document.getElementById('inGameChatHeader');
    const btnToggleChatMode = document.getElementById('btnToggleChatMode');
    const btnFullscreen = document.getElementById('btnFullscreen');
    const fullscreenIcon = document.getElementById('fullscreenIcon');
    const fullscreenLabel = document.getElementById('fullscreenLabel');
    const inGameChatRoomTag = document.getElementById('inGameChatRoomTag');
    const tabRoomChat = document.getElementById('tabRoomChat');
    const tabGlobalChat = document.getElementById('tabGlobalChat');
    const tabRoomUnread = document.getElementById('tabRoomUnread');
    const tabGlobalUnread = document.getElementById('tabGlobalUnread');
    const inGameChatMessages = document.getElementById('inGameChatMessages');
    const inGameChatForm = document.getElementById('inGameChatForm');
    const inputInGameChat = document.getElementById('inputInGameChat');
    const inGameChatPeek = document.getElementById('inGameChatPeek');
    const inGameChatPeekSender = document.getElementById('inGameChatPeekSender');
    const inGameChatPeekText = document.getElementById('inGameChatPeekText');

    if (myPlayerName && inputPlayerName) inputPlayerName.value = myPlayerName;

    // ==================== MANUAL FULLSCREEN TOGGLE ====================
    function getFullscreenElement() {
      return document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement || null;
    }

    function updateFullscreenButtonUI() {
      const active = Boolean(getFullscreenElement());
      if (fullscreenIcon) fullscreenIcon.textContent = active ? '🗗' : '⛶';
      if (fullscreenLabel) fullscreenLabel.textContent = active ? '창모드' : '전체화면';
    }

    async function lockLandscapeOrientation() {
      try {
        if (screen.orientation && typeof screen.orientation.lock === 'function') {
          await screen.orientation.lock('landscape');
        }
      } catch (_e) {}
    }

    async function enterFullscreenMode(silent = false) {
      const el = document.documentElement;
      if (getFullscreenElement()) {
        await lockLandscapeOrientation();
        updateFullscreenButtonUI();
        return true;
      }

      const reqFn = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
      if (!reqFn) {
        if (!silent) {
          const ua = navigator.userAgent || '';
          const isIOS = /iPhone|iPad|iPod/i.test(ua);
          if (isIOS) {
            showToast('아이폰은 우측 상단 나침반(🧭)으로 Safari 열기 또는 [공유 ⬆️ → 홈 화면에 추가]로 전체화면 실행됩니다!', 'info');
          } else {
            showToast('브라우저 메뉴에서 [홈 화면에 추가] 또는 [전체화면]을 선택해 주세요.', 'info');
          }
        }
        return false;
      }

      try {
        await reqFn.call(el);
        await lockLandscapeOrientation();
        updateFullscreenButtonUI();
        setTimeout(handleViewportReflow, 80);
        return true;
      } catch (_err) {
        if (!silent) {
          showToast('화면 터치 후 상단 [⛶ 전체화면] 버튼을 눌러주세요.', 'info');
        }
        return false;
      }
    }

    async function exitFullscreenMode() {
      const exitFn = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen || document.msExitFullscreen;
      if (exitFn && getFullscreenElement()) {
        try {
          await exitFn.call(document);
        } catch (_e) {}
      }
      updateFullscreenButtonUI();
      setTimeout(handleViewportReflow, 80);
    }

    function toggleFullscreenMode() {
      if (getFullscreenElement()) exitFullscreenMode();
      else enterFullscreenMode(false);
    }

    document.addEventListener('fullscreenchange', () => { updateFullscreenButtonUI(); handleViewportReflow(); });
    document.addEventListener('webkitfullscreenchange', () => { updateFullscreenButtonUI(); handleViewportReflow(); });
    if (btnFullscreen) btnFullscreen.addEventListener('click', toggleFullscreenMode);

    // ==================== RESPONSIVE LAYOUT & TOAST ====================
    function updateLayoutMode() {
      const splitOffset = (inGameChatOpen && chatDisplayMode === 'split' && window.innerWidth >= 768) ? 320 : 0;
      const w = Math.max(240, window.innerWidth - splitOffset), h = window.innerHeight;
      const isLandscape = w > h;
      const isCoarsePointer = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

      let nextMode = 'desktop';
      if (isLandscape) {
        if (h < 560 || (isCoarsePointer && h < 660)) nextMode = 'compact-landscape';
      } else {
        if (w < 960) nextMode = 'compact-portrait';
      }

      if (nextMode !== layoutMode) {
        state.peakViewCols = 0;
        state.peakViewRows = 0;
        state.lockedMaxCellW = Infinity;
      }

      layoutMode = nextMode;
      document.body.classList.toggle('layout-compact-portrait', nextMode === 'compact-portrait');
      document.body.classList.toggle('layout-compact-landscape', nextMode === 'compact-landscape');
    }

    let toastTimer = null;
    function showToast(msg, tone = 'info') {
      toastInner.textContent = msg;
      toastInner.className = 'px-3.5 py-1.5 rounded-xl text-xs font-bold shadow-2xl border ' + (
        tone === 'error' ? 'bg-red-950/95 border-red-400/70 text-red-100'
          : tone === 'success' ? 'bg-emerald-950/95 border-emerald-400/70 text-emerald-100'
            : 'bg-slate-950/90 border-blue-400/60 text-white'
      );
      toastBox.classList.remove('opacity-0', 'translate-y-2'); toastBox.classList.add('opacity-100', 'translate-y-0');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastBox.classList.add('opacity-0', 'translate-y-2'); toastBox.classList.remove('opacity-100', 'translate-y-0'); }, 2500);
    }

    let myTurnAlertTimer = null;
    function showMyTurnBanner(sec = null) {
      const alertTextEl = document.getElementById('myTurnAlertText');
      if (alertTextEl) {
        const s = Number(sec || state.turnSeconds || state.timeLeft || 40);
        alertTextEl.textContent = `내 차례입니다! (${s}초)`;
      }
      playMyTurnAlert(); myTurnAlertEl.classList.remove('hidden');
      if (myTurnAlertTimer) clearTimeout(myTurnAlertTimer);
      myTurnAlertTimer = setTimeout(() => myTurnAlertEl.classList.add('hidden'), 1000);
    }
    function showLobbyError(msg) { lobbyError.textContent = msg || ''; lobbyError.classList.toggle('hidden', !msg); }
    function showNicknameError(msg) { nicknameError.textContent = msg || ''; nicknameError.classList.toggle('hidden', !msg); }
    function openConfirmModal({ title, desc, okText = '확인', okClass = 'bg-rose-500 hover:bg-rose-400 text-white', onConfirm }) {
      confirmActionTitle.textContent = title; confirmActionDesc.textContent = desc;
      btnConfirmActionOk.textContent = okText; btnConfirmActionOk.className = `flex-1 py-2.5 rounded-xl font-black text-xs sm:text-sm shadow-lg transition ${okClass}`;
      pendingConfirmHandler = onConfirm; confirmActionModal.classList.remove('hidden');
    }
    function closeConfirmModal() { pendingConfirmHandler = null; confirmActionModal.classList.add('hidden'); }
    btnConfirmActionCancel.addEventListener('click', closeConfirmModal);
    btnConfirmActionOk.addEventListener('click', () => { const fn = pendingConfirmHandler; closeConfirmModal(); if (typeof fn === 'function') fn(); });

    function escapeHtml(str) { return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
    function formatChatTime(ts) { try { return new Date(ts || Date.now()).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false }); } catch (_e) { return ''; } }

    // ==================== LOBBY & CHAT UI ====================
    const whisperThreads = new Map();
    const whisperUnread = new Map();
    const whisperPartnerNames = new Map();
    let activeWhisperPartnerSid = null;

    function getTotalWhisperUnread() {
      let sum = 0;
      for (const v of whisperUnread.values()) sum += v;
      return sum;
    }

    function renderLobbyUsers(users) {
      lobbyUsersData = Array.isArray(users) ? users : [];
      lobbyOnlineBadge.textContent = `접속 ${lobbyUsersData.length}명`;
      const totalDmUnread = getTotalWhisperUnread();
      if (mobileUsersCountBadge) {
        mobileUsersCountBadge.textContent = totalDmUnread > 0 ? `${lobbyUsersData.length}명 · 📩${totalDmUnread}` : `${lobbyUsersData.length}명`;
      }

      [lobbyUsersList, mobileLobbyUsersList].forEach((container) => {
        if (!container) return;
        container.innerHTML = '';
        lobbyUsersData.forEach((u) => {
          const isMe = u.sessionId === sessionId;
          const unreadCnt = !isMe ? (whisperUnread.get(u.sessionId) || 0) : 0;
          const row = document.createElement(isMe ? 'div' : 'button');
          if (!isMe) row.type = 'button';
          row.className = `w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-medium shrink-0 border flex items-center justify-between gap-1.5 transition ${
            isMe
              ? 'bg-amber-400/15 border-amber-300/60 text-amber-200'
              : 'bg-blue-900/55 hover:bg-blue-800/80 border-blue-500/30 hover:border-sky-400/65 text-blue-100 cursor-pointer active:scale-[0.99]'
          }`;
          row.innerHTML = `
            <div class="flex items-center gap-2 min-w-0">
              <span class="w-1.5 h-1.5 rounded-full shrink-0 ${isMe ? 'bg-amber-300' : 'bg-emerald-400'}"></span>
              <span class="truncate">${escapeHtml(u.name)}</span>
              ${u.isMember && u.level ? `<span class="text-[10px] font-bold text-emerald-300 shrink-0">Lv.${u.level}</span>` : ''}
            </div>
            ${!isMe ? (unreadCnt > 0
              ? `<span class="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-black shrink-0 animate-pulse">📩 ${unreadCnt}</span>`
              : '<span class="text-[10px] text-sky-300/75 font-bold shrink-0">💬 귓속말</span>') : ''}
          `;
          if (!isMe) {
            row.title = `${u.name}님에게 귓속말 보내기`;
            row.addEventListener('click', () => openWhisperModal(u.sessionId, u.name));
          }
          container.appendChild(row);
        });
      });
    }

    function openWhisperModal(partnerSid, partnerName = null) {
      if (!partnerSid || partnerSid === sessionId) return;
      activeWhisperPartnerSid = partnerSid;
      if (partnerName) whisperPartnerNames.set(partnerSid, partnerName);
      whisperUnread.delete(partnerSid);
      renderLobbyUsers(lobbyUsersData);
      closeAllLobbyRightPanels();
      document.getElementById('whisperModal')?.classList.remove('hidden');
      renderWhisperModal();
      setTimeout(() => document.getElementById('inputWhisperMessage')?.focus(), 50);
    }

    function renderWhisperModal() {
      const modal = document.getElementById('whisperModal');
      if (!modal || modal.classList.contains('hidden')) return;
      const titleEl = document.getElementById('whisperModalTitle');
      const tabsEl = document.getElementById('whisperThreadTabs');
      const msgsEl = document.getElementById('whisperMessages');

      const partnerObj = lobbyUsersData.find((u) => u.sessionId === activeWhisperPartnerSid);
      const partnerName = (partnerObj && partnerObj.name) || whisperPartnerNames.get(activeWhisperPartnerSid) || '상대방';
      const isOnline = Boolean(partnerObj);
      if (titleEl) {
        titleEl.textContent = `💬 ${partnerName}님과의 귓속말${isOnline ? '' : ' (오프라인)'}`;
      }

      const threadSids = Array.from(whisperThreads.keys());
      if (activeWhisperPartnerSid && !threadSids.includes(activeWhisperPartnerSid)) {
        threadSids.unshift(activeWhisperPartnerSid);
      }
      if (tabsEl) {
        if (threadSids.length <= 1) {
          tabsEl.classList.add('hidden');
        } else {
          tabsEl.classList.remove('hidden');
          tabsEl.innerHTML = threadSids.map((sid) => {
            const p = lobbyUsersData.find((u) => u.sessionId === sid);
            const pName = (p && p.name) || whisperPartnerNames.get(sid) || '대화';
            const unread = whisperUnread.get(sid) || 0;
            const isSel = sid === activeWhisperPartnerSid;
            return `<button type="button" data-whisper-tab="${escapeHtml(sid)}" class="px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition ${isSel ? 'bg-amber-400 text-slate-950 font-black' : 'bg-blue-950/75 text-blue-200 hover:bg-blue-900 border border-blue-500/30'}">${escapeHtml(pName)}${unread > 0 ? ` <span class="text-rose-400 font-black">(${unread})</span>` : ''}</button>`;
          }).join('');
          tabsEl.querySelectorAll('[data-whisper-tab]').forEach((btn) => {
            btn.addEventListener('click', () => openWhisperModal(btn.getAttribute('data-whisper-tab')));
          });
        }
      }

      if (msgsEl) {
        const list = whisperThreads.get(activeWhisperPartnerSid) || [];
        if (list.length === 0) {
          msgsEl.innerHTML = `<div class="py-12 text-center text-xs text-blue-200/65">${escapeHtml(partnerName)}님에게 첫 귓속말을 보내보세요!</div>`;
        } else {
          msgsEl.innerHTML = list.map((m) => {
            const isMine = m.fromSessionId === sessionId;
            return `
              <div class="flex flex-col ${isMine ? 'items-end' : 'items-start'}">
                <div class="text-[10px] font-bold text-blue-200/75 mb-0.5 px-1">${isMine ? '나' : escapeHtml(m.fromName)} · ${formatChatTime(m.timestamp)}</div>
                <div class="max-w-[82%] px-3 py-1.5 rounded-2xl text-xs sm:text-sm font-medium break-words shadow ${isMine ? 'bg-amber-400 text-slate-950 rounded-tr-sm font-bold' : 'bg-blue-900/95 border border-blue-400/40 text-white rounded-tl-sm'}">${escapeHtml(m.text)}</div>
              </div>
            `;
          }).join('');
          msgsEl.scrollTop = msgsEl.scrollHeight;
        }
      }
    }

    document.getElementById('btnCloseWhisperModal')?.addEventListener('click', () => {
      document.getElementById('whisperModal')?.classList.add('hidden');
    });
    document.getElementById('whisperForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('inputWhisperMessage');
      const text = (inp?.value || '').trim();
      if (!text || !activeWhisperPartnerSid || !socket) return;
      socket.emit('lobby:whisper', { targetSessionId: activeWhisperPartnerSid, text }, (res) => {
        if (res && res.error) { showToast(res.error, 'error'); return; }
        if (inp) inp.value = '';
        if (res && res.entry) {
          const list = whisperThreads.get(activeWhisperPartnerSid) || [];
          list.push(res.entry);
          if (list.length > 80) list.shift();
          whisperThreads.set(activeWhisperPartnerSid, list);
          renderWhisperModal();
        }
      });
    });

    function renderOpenRooms(roomsList) {
      lobbyRoomsData = Array.isArray(roomsList) ? roomsList : [];
      const waitingRooms = lobbyRoomsData.filter((r) => r.phase === 'waiting');
      openRoomsCountBadge.textContent = String(waitingRooms.length);
      openRoomsCountBadge.classList.toggle('hidden', waitingRooms.length === 0);
      if (mobileRoomsCountBadge) mobileRoomsCountBadge.textContent = String(lobbyRoomsData.length);

      [openRoomsList, mobileOpenRoomsList].forEach((container) => {
        if (!container) return;
        container.innerHTML = '';
        if (lobbyRoomsData.length === 0) {
          container.innerHTML = '<div class="text-center text-[11px] text-blue-200/65 py-3">열린 게임방이 없습니다.</div>';
          return;
        }

        const myMember = window.RummiAuth ? window.RummiAuth.getMember() : null;
        const myMemberId = myMember ? myMember.id : null;
        const myLowerName = String((myMember && myMember.nickname) || myPlayerName || '').trim().toLowerCase();

        const isMyAssignedTournamentRoom = (r) => {
          if (!r || !r.isTournamentRoom || !Array.isArray(r.tournamentAssignedPlayers)) return false;
          return r.tournamentAssignedPlayers.some((ap) => {
            if (myMemberId && ap.memberId && ap.memberId === myMemberId) return true;
            return myLowerName && (
              String(ap.name || '').trim().toLowerCase() === myLowerName ||
              String(ap.nickname || '').trim().toLowerCase() === myLowerName
            );
          });
        };

        const sortedRooms = [...lobbyRoomsData].sort((a, b) => {
          const aMine = isMyAssignedTournamentRoom(a) ? 1 : 0;
          const bMine = isMyAssignedTournamentRoom(b) ? 1 : 0;
          return bMine - aMine;
        });

        sortedRooms.forEach((r) => {
          const isWaiting = r.phase === 'waiting', isFull = r.playerCount >= r.maxPlayers;
          const isChallenge = Boolean(r.isChallengeRoom);
          const isMyTournament = isMyAssignedTournamentRoom(r);
          const canRejoin = !isWaiting && ((r.rejoinablePlayers || []).some((p) => p.sessionId === sessionId || p.name === myPlayerName) || (r.activePlayerSessionIds || []).includes(sessionId));
          const canJoin = isWaiting && !isChallenge && (r.isTournamentRoom ? isMyTournament : !isFull);
          const canSpectate = (!isWaiting && !canRejoin) || (r.isTournamentRoom && isWaiting && !isMyTournament);
          const canEnter = canRejoin || canJoin || canSpectate;
          const specNote = r.spectatorCount > 0 ? ` · 👀${r.spectatorCount}` : '';
          const modeTag = isChallenge
            ? `☕챌린지(${r.challengeStreak || 0}/4연승) · `
            : (r.isTournamentRoom ? '🏆토너먼트 · ' : '');
          const setNum = Number(r.currentSetNumber || 1);
          const targetSets = r.targetSets ? Number(r.targetSets) : null;
          let phaseStatusText = '대기중';
          if (!isWaiting) {
            if (r.isTournamentCompleted && targetSets) {
              phaseStatusText = `${targetSets}/${targetSets}세트 완료`;
            } else if (r.phase === 'gameover') {
              phaseStatusText = targetSets ? `${setNum}/${targetSets}세트 종료` : `${setNum}세트 종료`;
            } else {
              phaseStatusText = targetSets ? `${setNum}/${targetSets}세트 진행중` : `${setNum}세트 진행중`;
            }
          }
          const roomTitleText = r.isTournamentRoom ? escapeHtml(r.hostName) : `${escapeHtml(r.hostName)}님의 방`;
          const myTournamentTag = isMyTournament
            ? '<span class="px-1.5 py-0.5 rounded-full bg-amber-300 text-slate-950 font-black text-[9px] leading-none shrink-0 animate-pulse">⭐ 내 토너먼트방</span>'
            : '';
          const row = document.createElement('button');
          row.type = 'button';
          row.disabled = !canEnter;
          row.className = `w-full text-left flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border transition ${
            canEnter
              ? (isMyTournament
                ? 'bg-gradient-to-r from-amber-500/25 via-yellow-500/20 to-emerald-500/20 hover:from-amber-500/35 hover:to-emerald-500/30 border-2 border-amber-300 shadow-[0_0_16px_rgba(251,191,36,0.45)] cursor-pointer active:scale-[0.99]'
                : isChallenge
                  ? 'bg-emerald-950/65 hover:bg-emerald-900/70 border-emerald-400/45 hover:border-amber-300/70 cursor-pointer active:scale-[0.99]'
                  : 'bg-slate-950/60 hover:bg-blue-900/65 border-blue-500/35 hover:border-amber-400/65 cursor-pointer active:scale-[0.99]')
              : 'bg-slate-950/40 border-slate-700/40 opacity-65 cursor-not-allowed'
          }`;
          const actionBadgeCls = isMyTournament
            ? 'bg-gradient-to-b from-amber-300 to-amber-500 text-slate-950 font-black shadow'
            : canRejoin
              ? 'bg-amber-400 text-slate-950'
              : canJoin
                ? 'bg-emerald-400 text-slate-950'
                : canSpectate
                  ? 'bg-sky-400 text-slate-950'
                  : 'bg-slate-800 text-slate-400';
          const actionLabel = isMyTournament
            ? (canRejoin ? '🎮 재입장' : '🎮 입장하기')
            : (canRejoin ? '이어하기' : canJoin ? '참여' : canSpectate ? '👀 관전' : '만원');
          const stakeTag = r.goldStake > 0
            ? `<span class="px-1.5 py-0.5 rounded bg-yellow-500/20 border border-yellow-400/45 text-yellow-200 text-[9px] font-bold shrink-0">💰${Number(r.goldStake).toLocaleString('ko-KR')}G</span>`
            : '';
          const timeTag = (r.turnSeconds && r.turnSeconds !== 40)
            ? `<span class="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/45 text-sky-200 text-[9px] font-bold shrink-0">⏱️${r.turnSeconds}초</span>`
            : '';
          row.innerHTML = `
            <div class="min-w-0">
              <div class="flex items-center gap-1.5"><span class="px-1.5 py-0.5 rounded ${isMyTournament ? 'bg-amber-300 text-slate-950 border-amber-200 font-black' : (isChallenge ? 'bg-emerald-400/20 border-emerald-400/55 text-emerald-200' : 'bg-amber-400/20 border-amber-400/50 text-amber-300')} border font-medium text-[10px] tracking-wider shrink-0">${escapeHtml(r.code)}</span>${myTournamentTag}${stakeTag}${timeTag}<span class="font-medium text-xs ${isMyTournament ? 'text-amber-100' : 'text-white'} truncate">${roomTitleText}</span></div>
              <div class="text-[10px] ${isMyTournament ? 'text-amber-200/90' : (isChallenge ? 'text-emerald-200/85' : 'text-blue-200/75')} mt-0.5 truncate">${modeTag}${phaseStatusText} · ${r.playerCount}/${r.maxPlayers}명${specNote}</div>
            </div>
            <span class="px-2 py-1 rounded-lg text-[11px] font-medium shrink-0 ${actionBadgeCls}">${actionLabel}</span>
          `;
          if (canEnter) {
            row.addEventListener('click', () => {
              closeAllLobbyRightPanels();
              joinRoomByCode(r.code);
            });
          }
          container.appendChild(row);
        });
      });

      if (lobbyChatMessages) {
        const openRoomCodes = new Set(lobbyRoomsData.map((r) => String(r.code)));
        lobbyChatMessages.querySelectorAll('[data-room-join-code]').forEach((btn) => {
          if (!openRoomCodes.has(String(btn.dataset.roomJoinCode || ''))) {
            btn.remove();
          }
        });
      }
    }

    function createChatBubbleNode(msg, allowRoomJoinBtn = false) {
      const wrap = document.createElement('div');
      if (msg.type === 'system') {
        wrap.className = 'flex flex-col items-center my-1';
        const inner = document.createElement('div');
        inner.className = 'px-3 py-1 rounded-2xl bg-blue-950/80 border border-blue-400/30 text-[11px] font-bold text-blue-200/90 flex items-center gap-1.5 flex-wrap justify-center text-center leading-snug';
        const timeStr = msg.timestamp ? formatChatTime(msg.timestamp) : '';
        inner.innerHTML = `<span>${escapeHtml(msg.text)}</span>${timeStr ? `<span class="text-[10px] font-normal text-blue-300/65 tabular-nums">(${escapeHtml(timeStr)})</span>` : ''}`;
        if (allowRoomJoinBtn && msg.roomCode) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.roomJoinCode = String(msg.roomCode);
          btn.className = 'px-2 py-0.5 rounded-full bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-[10px] shadow transition shrink-0';
          btn.textContent = `방 ${msg.roomCode} 입장`; btn.addEventListener('click', () => joinRoomByCode(msg.roomCode));
          inner.appendChild(btn);
        }
        wrap.appendChild(inner);
      } else {
        const isMe = msg.sessionId === sessionId;
        const specBadge = !isMe && msg.isSpectator ? ' <span class="px-1 py-0.2 rounded bg-sky-500/30 border border-sky-400/50 text-sky-200 text-[9px]">관전</span>' : '';
        wrap.className = `flex flex-col ${isMe ? 'items-end' : 'items-start'}`;
        wrap.innerHTML = `<div class="text-[10px] font-bold text-blue-200/75 mb-0.5 px-1">${isMe ? '나' : escapeHtml(msg.senderName)}${specBadge} · ${formatChatTime(msg.timestamp)}</div><div class="max-w-[86%] px-3 py-1.5 rounded-2xl text-xs sm:text-sm font-medium break-words shadow ${isMe ? 'bg-amber-400 text-slate-950 rounded-tr-sm font-bold' : 'bg-blue-900/95 border border-blue-400/35 text-white rounded-tl-sm'}">${escapeHtml(msg.text)}</div>`;
      }
      return wrap;
    }

    function appendLobbyChatMessage(msg, shouldScroll = true) {
      if (!msg) return;
      lobbyChatHistory.push(msg); if (lobbyChatHistory.length > 80) lobbyChatHistory.shift();
      lobbyChatMessages.appendChild(createChatBubbleNode(msg, true));
      if (shouldScroll) lobbyChatMessages.scrollTop = lobbyChatMessages.scrollHeight;
      if (state.phase !== 'lobby') {
        if (inGameChatOpen && activeChatTab === 'global') {
          if (inGameChatMessages.firstElementChild?.dataset?.emptyPlaceholder === '1') inGameChatMessages.innerHTML = '';
          inGameChatMessages.appendChild(createChatBubbleNode(msg, false));
          inGameChatMessages.scrollTop = inGameChatMessages.scrollHeight;
        } else if (msg.type !== 'system' && msg.sessionId !== sessionId) { globalUnreadCount++; updateInGameChatBadges(); }
      }
    }

    function renderAllLobbyMessages(messages) {
      lobbyChatHistory = Array.isArray(messages) ? [...messages] : [];
      lobbyChatMessages.innerHTML = '';
      const openRoomCodes = new Set(lobbyRoomsData.map((r) => String(r.code)));
      if (lobbyChatHistory.length === 0) lobbyChatMessages.appendChild(createChatBubbleNode({ type: 'system', text: '루미큐브 클럽에 오신 것을 환영합니다! 자유롭게 채팅하고 우측 상단 [🎮 게임 메뉴]에서 방을 만들거나 참여해 보세요.' }, false));
      else lobbyChatHistory.forEach((m) => lobbyChatMessages.appendChild(createChatBubbleNode(m, Boolean(m && m.roomCode && openRoomCodes.has(String(m.roomCode))))));
      lobbyChatMessages.scrollTop = lobbyChatMessages.scrollHeight;
    }

    function showChatLobbyView() {
      closePersistentChat(false);
      btnInGameChat.classList.add('hidden'); btnInGameChat.classList.remove('flex');
      document.getElementById('btnInGameTournamentStatus')?.classList.add('hidden');
      document.getElementById('btnInGameTournamentStatus')?.classList.remove('flex');
      btnLeaveRoom.classList.add('hidden'); btnLeaveRoom.classList.remove('flex');
      btnCloseRoom.classList.add('hidden'); btnCloseRoom.classList.remove('flex');
      spectatorModeBadge.classList.add('hidden'); spectatorCountBadge.classList.add('hidden'); meldStatusBadge.classList.remove('hidden');
      woodRack.classList.remove('hidden'); spectatorBottomBar.classList.add('hidden'); spectatorBottomBar.classList.remove('flex');
      rightControlsAside.classList.remove('hidden'); tableRoot.classList.remove('spectator-active');
      roomCodeBadgeWrap.classList.add('hidden'); roomCodeBadgeWrap.classList.remove('flex');
      rotationBadge.classList.add('hidden');
      finalRoundBadge.classList.add('hidden');
      renderRedealOverlay();
      hideInGameChatPeek(); closeAllLobbyRightPanels(); gameOverModal.classList.add('hidden');
      if (hasEnteredLobby) {
        nicknameModal.classList.add('hidden'); chatLobbyModal.classList.remove('hidden');
        requestAnimationFrame(() => { lobbyChatMessages.scrollTop = lobbyChatMessages.scrollHeight; });
        if (socket && socket.connected) socket.emit('lobby:getRooms', {}, (res) => { if (res && res.ok) { renderLobbyUsers(res.users); renderOpenRooms(res.rooms); } });
      } else { chatLobbyModal.classList.add('hidden'); nicknameModal.classList.remove('hidden'); }
    }

    function updateInGameChatBadges() {
      const totalUnread = roomUnreadCount + globalUnreadCount;
      if (totalUnread > 0 && !inGameChatOpen) { inGameChatBadge.textContent = totalUnread > 99 ? '99+' : String(totalUnread); inGameChatBadge.classList.remove('hidden'); inGameChatBadge.classList.add('flex'); }
      else { inGameChatBadge.classList.add('hidden'); inGameChatBadge.classList.remove('flex'); }
      if (roomUnreadCount > 0 && !(inGameChatOpen && activeChatTab === 'room')) { tabRoomUnread.textContent = String(roomUnreadCount); tabRoomUnread.classList.remove('hidden'); } else tabRoomUnread.classList.add('hidden');
      if (globalUnreadCount > 0 && !(inGameChatOpen && activeChatTab === 'global')) { tabGlobalUnread.textContent = String(globalUnreadCount); tabGlobalUnread.classList.remove('hidden'); } else tabGlobalUnread.classList.add('hidden');
    }
    function hideInGameChatPeek() { inGameChatPeek.classList.add('hidden'); if (inGamePeekTimer) { clearTimeout(inGamePeekTimer); inGamePeekTimer = null; } }
    function showInGameChatPeek(msg) {
      if (!msg || inGameChatOpen || state.phase === 'lobby') return;
      inGameChatPeekSender.textContent = `💬 ${msg.senderName}`; inGameChatPeekText.textContent = msg.text;
      inGameChatPeek.classList.remove('hidden');
      if (inGamePeekTimer) clearTimeout(inGamePeekTimer);
      inGamePeekTimer = setTimeout(() => inGameChatPeek.classList.add('hidden'), 3600);
    }
    function renderActiveChatTabMessages() {
      inGameChatMessages.innerHTML = '';
      const list = activeChatTab === 'room' ? roomChatHistory : lobbyChatHistory;
      if (list.length === 0) {
        const empty = document.createElement('div'); empty.dataset.emptyPlaceholder = '1';
        empty.className = 'text-center text-[11px] text-blue-200/65 py-6';
        empty.textContent = activeChatTab === 'room' ? '대기실과 게임 중에도 방 친구들과 실시간으로 대화해 보세요!' : '루미큐브 클럽 메시지가 여기에 표시됩니다.';
        inGameChatMessages.appendChild(empty);
      } else list.forEach((m) => inGameChatMessages.appendChild(createChatBubbleNode(m, false)));
      inGameChatMessages.scrollTop = inGameChatMessages.scrollHeight;
    }
    function setActiveChatTab(tab) {
      activeChatTab = tab === 'global' ? 'global' : 'room';
      if (activeChatTab === 'room') {
        roomUnreadCount = 0;
        tabRoomChat.className = 'px-2.5 py-1 rounded-lg text-[11px] font-black bg-amber-400 text-slate-950 transition flex items-center gap-1';
        tabGlobalChat.className = 'px-2.5 py-1 rounded-lg text-[11px] font-bold bg-blue-950/80 text-blue-200 hover:bg-blue-900 border border-blue-500/30 transition flex items-center gap-1';
        inputInGameChat.placeholder = '방 채팅 입력...';
      } else {
        globalUnreadCount = 0;
        tabGlobalChat.className = 'px-2.5 py-1 rounded-lg text-[11px] font-black bg-amber-400 text-slate-950 transition flex items-center gap-1';
        tabRoomChat.className = 'px-2.5 py-1 rounded-lg text-[11px] font-bold bg-blue-950/80 text-blue-200 hover:bg-blue-900 border border-blue-500/30 transition flex items-center gap-1';
        inputInGameChat.placeholder = '루미큐브 클럽 입력...';
      }
      updateInGameChatBadges(); renderActiveChatTabMessages();
    }
    function applyChatDisplayMode(mode) {
      chatDisplayMode = mode === 'split' ? 'split' : 'floating';
      if (chatDisplayMode === 'split') {
        inGameChatPanel.classList.remove('chat-mode-floating'); inGameChatPanel.classList.add('chat-mode-split');
        inGameChatPanel.style.left = ''; inGameChatPanel.style.top = ''; inGameChatPanel.style.right = ''; inGameChatPanel.style.bottom = '';
        inGameChatHeader.classList.remove('draggable-chat-header'); btnToggleChatMode.textContent = '❐ 플로팅';
        if (inGameChatOpen) document.body.classList.add('chat-split-open');
      } else {
        inGameChatPanel.classList.remove('chat-mode-split'); inGameChatPanel.classList.add('chat-mode-floating');
        inGameChatHeader.classList.add('draggable-chat-header'); btnToggleChatMode.textContent = '◫ 분할';
        document.body.classList.remove('chat-split-open');
      }
      if (state.phase === 'playing' || state.phase === 'gameover') requestAnimationFrame(() => renderAll());
    }
    let lastClosedRoomCode = null, lastClosedAt = 0;
    function openPersistentChat(focusInput = false) {
      if (state.phase === 'lobby' || state.phase === 'waiting' || !state.code) return;
      inGameChatOpen = true; inGameChatUserMinimized = false;
      if (activeChatTab === 'room') roomUnreadCount = 0; else globalUnreadCount = 0;
      updateInGameChatBadges(); hideInGameChatPeek();
      inGameChatRoomTag.textContent = state.code || '----';
      inGameChatPanel.classList.remove('hidden'); inGameChatPanel.classList.add('flex');
      if (chatDisplayMode === 'split') document.body.classList.add('chat-split-open');
      renderActiveChatTabMessages();
      if (state.phase === 'playing' || state.phase === 'gameover') requestAnimationFrame(() => renderAll());
      if (focusInput) setTimeout(() => inputInGameChat.focus(), 40);
    }
    function closePersistentChat(byUser = true) {
      inGameChatOpen = false; if (byUser) inGameChatUserMinimized = true;
      inGameChatPanel.classList.add('hidden'); inGameChatPanel.classList.remove('flex');
      document.body.classList.remove('chat-split-open'); updateInGameChatBadges();
      if (state.phase === 'playing' || state.phase === 'gameover') requestAnimationFrame(() => renderAll());
    }
    function togglePersistentChat() { if (inGameChatOpen) closePersistentChat(true); else openPersistentChat(true); }
    function sendActivePersistentChat(text) {
      if (!socket) return;
      const clean = String(text || '').trim(); if (!clean) return;
      if (activeChatTab === 'room') { if (state.code) socket.emit('room:chat', { text: clean }, (res) => { if (res && res.error) showToast(res.error, 'error'); }); }
      else socket.emit('lobby:chat', { text: clean }, (res) => { if (res && res.error) showToast(res.error, 'error'); });
    }

    const chatDrag = { active: false, pointerId: null, offsetX: 0, offsetY: 0 };
    inGameChatHeader.addEventListener('pointerdown', (e) => {
      if (chatDisplayMode !== 'floating' || e.target.closest('button')) return;
      e.preventDefault();
      const rect = inGameChatPanel.getBoundingClientRect();
      chatDrag.active = true; chatDrag.pointerId = e.pointerId; chatDrag.offsetX = e.clientX - rect.left; chatDrag.offsetY = e.clientY - rect.top;
      inGameChatPanel.style.left = `${rect.left}px`; inGameChatPanel.style.top = `${rect.top}px`; inGameChatPanel.style.right = 'auto'; inGameChatPanel.style.bottom = 'auto';
      window.addEventListener('pointermove', onChatDragMove, { passive: false }); window.addEventListener('pointerup', onChatDragUp); window.addEventListener('pointercancel', onChatDragUp);
    });
    function onChatDragMove(e) {
      if (!chatDrag.active || e.pointerId !== chatDrag.pointerId) return;
      e.preventDefault();
      const rect = inGameChatPanel.getBoundingClientRect();
      inGameChatPanel.style.left = `${Math.max(8, Math.min(Math.max(8, window.innerWidth - rect.width - 8), e.clientX - chatDrag.offsetX))}px`;
      inGameChatPanel.style.top = `${Math.max(8, Math.min(Math.max(8, window.innerHeight - rect.height - 8), e.clientY - chatDrag.offsetY))}px`;
    }
    function onChatDragUp(e) {
      if (!chatDrag.active || e.pointerId !== chatDrag.pointerId) return;
      chatDrag.active = false; chatDrag.pointerId = null;
      window.removeEventListener('pointermove', onChatDragMove); window.removeEventListener('pointerup', onChatDragUp); window.removeEventListener('pointercancel', onChatDragUp);
    }

    // ==================== INITIAL REDEAL OVERLAY ====================
    function updateRedealTimerText() {
      const info = state.redealInfo;
      if (!info || !info.active) return;
      const t = Math.max(0, info.timeLeft || 0);
      if (redealCountdownBadge) redealCountdownBadge.textContent = `${t}초`;
      if (redealWaitText && !info.aiRedealPending) {
        redealWaitText.textContent = `초기 패 중복 확인 중... (${t}초)`;
      }
    }

    function renderRedealOverlay() {
      const info = state.redealInfo;
      if (state.phase !== 'playing' || !info || !info.active) {
        redealOverlay.classList.add('hidden');
        redealPromptCard.classList.add('hidden');
        redealWaitPill.classList.add('hidden');
        return;
      }

      redealOverlay.classList.remove('hidden');
      if (info.canRequest && !state.isSpectator) {
        redealWaitPill.classList.add('hidden');
        redealPromptCard.classList.remove('hidden');
        redealCountdownBadge.textContent = `${Math.max(0, info.timeLeft || 0)}초`;
        redealPairsChips.innerHTML = '';
        (info.myDuplicatePairs || []).forEach((pair) => {
          const chip = document.createElement('span');
          chip.className = `px-2 py-0.5 rounded-lg border text-xs font-black ${COLOR_CHIP_CLS[pair.color] || 'bg-slate-800 border-slate-500 text-white'}`;
          chip.textContent = `${COLOR_LABEL_KO[pair.color] || pair.color} ${pair.num} ×2`;
          redealPairsChips.appendChild(chip);
        });
      } else {
        redealPromptCard.classList.add('hidden');
        redealWaitPill.classList.remove('hidden');
        redealWaitText.textContent = info.aiRedealPending
          ? `🔄 ${info.aiRedealName || 'AI'}님이 동일 색상·숫자 3쌍 이상을 받아 다시 배분 중...`
          : `초기 패 중복 확인 중... (${Math.max(0, info.timeLeft || 0)}초)`;
      }
    }

    function sendRedealDecision(decision) {
      if (!socket || redealDecisionInFlight) return;
      ensureAudio();
      redealDecisionInFlight = true;
      const unlock = setTimeout(() => { redealDecisionInFlight = false; }, 2500);
      socket.emit('game:redealDecision', { decision }, (res) => {
        clearTimeout(unlock);
        redealDecisionInFlight = false;
        if (res && res.error) {
          playErrorBuzz();
          showToast(res.error, 'error');
        } else {
          playClack(true);
        }
      });
    }

    btnRequestRedeal.addEventListener('click', () => sendRedealDecision('redeal'));
    btnKeepInitialHand.addEventListener('click', () => sendRedealDecision('keep'));

    // ==================== CORE TURN, RACK & SET HELPERS ====================
    function isMyTurn() {
      if (state.redealInfo && state.redealInfo.active) return false;
      return !state.isSpectator && state.phase === 'playing' && state.myPlayerIndex >= 0 && state.currentPlayerIndex === state.myPlayerIndex;
    }
    function getMyRackTiles() { return state.myRack.filter(Boolean); }
    function ensureMyRackCapacity() {
      const targetLen = Math.max(20, Math.max(10, Math.ceil(getMyRackTiles().length / 2) + 2) * 2);
      while (state.myRack.length < targetLen) state.myRack.push(null);
      if (state.myRack.length % 2 !== 0) state.myRack.push(null);
    }
    function addTileToMyRack(tile) { ensureMyRackCapacity(); const idx = state.myRack.indexOf(null); if (idx !== -1) state.myRack[idx] = tile; else state.myRack.push(tile); }

    function validateSet(tiles) {
      if (!tiles || tiles.length < 3) return { valid: false, type: null, points: 0 };
      const nonJokers = tiles.filter((t) => !t.isJoker);
      if (nonJokers.length === 0) return { valid: false, type: null, points: 0 };
      if (tiles.length <= 4) {
        const num = nonJokers[0].num;
        if (nonJokers.every((t) => t.num === num) && new Set(nonJokers.map((t) => t.color)).size === nonJokers.length) return { valid: true, type: 'group', points: num * tiles.length };
      }
      if (tiles.length <= 13) {
        const color = nonJokers[0].color;
        if (nonJokers.every((t) => t.color === color)) {
          const firstIdx = tiles.findIndex((t) => !t.isJoker), startNum = tiles[firstIdx].num - firstIdx;
          if (startNum >= 1 && startNum + tiles.length - 1 <= 13) {
            let ok = true, pts = 0;
            for (let i = 0; i < tiles.length; i++) { const exp = startNum + i; if (!tiles[i].isJoker && tiles[i].num !== exp) { ok = false; break; } pts += exp; }
            if (ok) return { valid: true, type: 'run', points: pts };
          }
        }
      }
      return { valid: false, type: null, points: 0 };
    }

    function canCombineTiles(tiles) {
      if (!tiles || tiles.length < 2) return false;
      const nonJokers = tiles.filter((t) => !t.isJoker);
      if (nonJokers.length === 0) return tiles.length <= 4;
      if (tiles.length <= 4) {
        const num = nonJokers[0].num;
        if (nonJokers.every((t) => t.num === num) && new Set(nonJokers.map((t) => t.color)).size === nonJokers.length) return true;
      }
      if (tiles.length <= 13) {
        const color = nonJokers[0].color;
        if (nonJokers.every((t) => t.color === color)) {
          const firstIdx = tiles.findIndex((t) => !t.isJoker), startNum = tiles[firstIdx].num - firstIdx;
          if (startNum >= 1 && startNum + tiles.length - 1 <= 13) {
            for (let i = 0; i < tiles.length; i++) if (!tiles[i].isJoker && tiles[i].num !== startNum + i) return false;
            return true;
          }
        }
      }
      return false;
    }

    function getBoardGroups(board = state.board) {
      const groups = [];
      for (let r = 0; r < GRID_ROWS; r++) {
        const rowArr = board[r]; if (!rowArr) continue;
        let c = 0;
        while (c < GRID_COLS) {
          if (rowArr[c]) {
            const startCol = c, tiles = [];
            while (c < GRID_COLS && rowArr[c]) { tiles.push(rowArr[c]); c++; }
            groups.push({ row: r, startCol, endCol: c - 1, tiles, ...validateSet(tiles) });
          } else c++;
        }
      }
      return groups;
    }

    function extractMadeRuns(tiles) {
      const used = new Set(), runs = [];
      for (const color of COLORS) {
        let found = true;
        while (found) {
          found = false; const byNum = new Map();
          for (const t of tiles) if (!t.isJoker && !used.has(t.id) && t.color === color && !byNum.has(t.num)) byNum.set(t.num, t);
          let n = 1;
          while (n <= 13) {
            if (byNum.has(n)) {
              const seq = []; while (n <= 13 && byNum.has(n)) { seq.push(byNum.get(n)); n++; }
              if (seq.length >= 3) { seq.forEach((t) => used.add(t.id)); runs.push(seq); found = true; break; }
            } else n++;
          }
        }
      }
      runs.sort((a, b) => (a[0].color !== b[0].color ? COLOR_ORDER[a[0].color] - COLOR_ORDER[b[0].color] : a[0].num - b[0].num));
      return { made: runs, remaining: tiles.filter((t) => !used.has(t.id)) };
    }

    function extractMadeGroups(tiles) {
      const used = new Set(), groups = [];
      for (let num = 1; num <= 13; num++) {
        let found = true;
        while (found) {
          found = false; const picked = [], seen = new Set();
          for (const color of GROUP_COLORS) {
            const m = tiles.find((t) => !t.isJoker && !used.has(t.id) && t.num === num && t.color === color && !seen.has(color));
            if (m) { seen.add(color); picked.push(m); }
          }
          if (picked.length >= 3) { picked.forEach((t) => used.add(t.id)); groups.push(picked); found = true; }
        }
      }
      return { made: groups, remaining: tiles.filter((t) => !used.has(t.id)) };
    }

    function compareByRun(a, b) { return a.isJoker !== b.isJoker ? (a.isJoker ? 1 : -1) : a.color !== b.color ? COLOR_ORDER[a.color] - COLOR_ORDER[b.color] : a.num !== b.num ? a.num - b.num : a.id - b.id; }
    function compareByGroup(a, b) { return a.isJoker !== b.isJoker ? (a.isJoker ? 1 : -1) : a.num !== b.num ? a.num - b.num : a.color !== b.color ? GROUP_COLOR_ORDER[a.color] - GROUP_COLOR_ORDER[b.color] : a.id - b.id; }

    function placeSortedGroupsOnMyRack(madeSets, remainingTiles) {
      const totalTiles = madeSets.reduce((sum, s) => sum + s.length, 0) + remainingTiles.length;
      const slotsPerRow = Math.max(10, Math.ceil((totalTiles + madeSets.length + 1) / 2) + 1);
      const rack = Array(slotsPerRow * 2).fill(null);
      let row = 0, col = 0;
      for (const set of madeSets) {
        if (col > 0 && col + set.length > slotsPerRow && row === 0) { row = 1; col = 0; }
        for (const t of set) {
          if (col >= slotsPerRow && row === 0) { row = 1; col = 0; }
          const idx = row * slotsPerRow + col; if (idx < rack.length) rack[idx] = t; else rack.push(t); col++;
        }
        col++; if (col >= slotsPerRow && row === 0) { row = 1; col = 0; }
      }
      for (const t of remainingTiles) {
        if (col >= slotsPerRow && row === 0) { row = 1; col = 0; }
        const idx = row * slotsPerRow + col; if (idx < rack.length) rack[idx] = t; else rack.push(t); col++;
      }
      if (rack.length % 2 !== 0) rack.push(null);
      state.myRack = rack;
    }

    function syncRackOrderToServer() { if (socket && state.phase === 'playing' && !state.isSpectator) socket.emit('game:syncRack', { rack: state.myRack }); }
    function syncBoardMoveToServer() {
      if (socket && state.phase === 'playing' && isMyTurn()) {
        socket.emit('game:syncMove', { board: state.board, rack: state.myRack }, (res) => { if (res && res.error) { showToast(res.error, 'error'); requestRoomResync(); } });
      }
    }
    function sortRackByRun() {
      if (state.phase !== 'playing' || state.isSpectator) return;
      clearTileAnimations(true);
      clearLifted(); const runPass = extractMadeRuns(getMyRackTiles());
      placeSortedGroupsOnMyRack(runPass.made, [...runPass.remaining].sort(compareByRun));
      playClack(true); renderRack(); syncRackOrderToServer();
      showToast(runPass.made.length > 0 ? `789 연속 정렬 (연속 메이드 ${runPass.made.length}세트 앞쪽 배치)` : '789 연속 정렬 완료');
    }
    function sortRackByGroup() {
      if (state.phase !== 'playing' || state.isSpectator) return;
      clearTileAnimations(true);
      clearLifted(); const grpPass = extractMadeGroups(getMyRackTiles());
      placeSortedGroupsOnMyRack(grpPass.made, [...grpPass.remaining].sort(compareByGroup));
      playClack(true); renderRack(); syncRackOrderToServer();
      showToast(grpPass.made.length > 0 ? `777 숫자 정렬 (숫자 메이드 ${grpPass.made.length}세트 앞쪽 배치)` : '777 숫자 정렬 완료');
    }

    function getBoardContiguousGroup(row, col, board = state.board) {
      if (!board[row] || !board[row][col]) return [];
      let cStart = col; while (cStart > 0 && board[row][cStart - 1]) cStart--;
      let cEnd = col; while (cEnd < GRID_COLS - 1 && board[row][cEnd + 1]) cEnd++;
      const res = []; for (let c = cStart; c <= cEnd; c++) res.push({ tile: board[row][c], row, col: c });
      return res;
    }

    // 윗줄 끝 ↔ 아랫줄 시작으로 두 줄에 걸쳐 이어진 세트도 자연스럽게 연결하여 반환
    function getRackRowContiguousItems(rackIdx) {
      if (!state.myRack[rackIdx]) return [];
      const rowSize = Math.floor(state.myRack.length / 2);
      const isTopRow = rackIdx < rowSize;
      const rowStart = isTopRow ? 0 : rowSize;
      const rowEnd = isTopRow ? rowSize - 1 : state.myRack.length - 1;

      let cStart = rackIdx; while (cStart > rowStart && state.myRack[cStart - 1]) cStart--;
      let cEnd = rackIdx; while (cEnd < rowEnd && state.myRack[cEnd + 1]) cEnd++;

      const curBlock = [];
      for (let i = cStart; i <= cEnd; i++) curBlock.push({ tile: state.myRack[i], idx: i });

      if (isTopRow) {
        let hasMoreInTop = false;
        for (let i = cEnd + 1; i < rowSize; i++) {
          if (state.myRack[i]) { hasMoreInTop = true; break; }
        }
        if (!hasMoreInTop) {
          let r1First = -1;
          for (let i = rowSize; i < state.myRack.length; i++) {
            if (state.myRack[i]) { r1First = i; break; }
          }
          if (r1First !== -1) {
            let r1End = r1First;
            while (r1End + 1 < state.myRack.length && state.myRack[r1End + 1]) r1End++;
            const nextBlock = [];
            for (let i = r1First; i <= r1End; i++) nextBlock.push({ tile: state.myRack[i], idx: i });

            const gapCount = (rowSize - 1 - cEnd) + (r1First - rowSize);
            const curIsValid = validateSet(curBlock.map((x) => x.tile)).valid;
            const nextIsValid = validateSet(nextBlock.map((x) => x.tile)).valid;
            if (gapCount <= 2 || !curIsValid || !nextIsValid) {
              return [...curBlock, ...nextBlock];
            }
          }
        }
      } else {
        let hasPrevInBottom = false;
        for (let i = rowSize; i < cStart; i++) {
          if (state.myRack[i]) { hasPrevInBottom = true; break; }
        }
        if (!hasPrevInBottom) {
          let r0Last = -1;
          for (let i = rowSize - 1; i >= 0; i--) {
            if (state.myRack[i]) { r0Last = i; break; }
          }
          if (r0Last !== -1) {
            let r0Start = r0Last;
            while (r0Start - 1 >= 0 && state.myRack[r0Start - 1]) r0Start--;
            const prevBlock = [];
            for (let i = r0Start; i <= r0Last; i++) prevBlock.push({ tile: state.myRack[i], idx: i });

            const gapCount = (rowSize - 1 - r0Last) + (cStart - rowSize);
            const prevIsValid = validateSet(prevBlock.map((x) => x.tile)).valid;
            const curIsValid = validateSet(curBlock.map((x) => x.tile)).valid;
            if (gapCount <= 2 || !prevIsValid || !curIsValid) {
              return [...prevBlock, ...curBlock];
            }
          }
        }
      }

      return curBlock;
    }

    function getCompatibleForwardChain(items, startIdx) {
      if (!items || startIdx < 0 || startIdx >= items.length) return [];
      const first = items[startIdx]; if (!first || !first.tile) return [];
      if (first.tile.isJoker) {
        if (startIdx + 1 >= items.length) return [first];
        const nextChain = getCompatibleForwardChain(items, startIdx + 1);
        if (nextChain.length >= 2 && validateSet([first.tile, ...nextChain.map((x) => x.tile)]).valid) return [first, ...nextChain];
        return [first];
      }
      const runChain = [first]; let expectedNum = first.tile.num + 1;
      for (let i = startIdx + 1; i < items.length; i++) {
        const cur = items[i]; if (!cur || !cur.tile) break;
        if (!cur.tile.isJoker && cur.tile.color === first.tile.color && cur.tile.num === expectedNum) { runChain.push(cur); expectedNum++; }
        else if (cur.tile.isJoker && expectedNum <= 13 && (runChain.length >= 2 || (i + 1 < items.length && items[i + 1]?.tile && !items[i + 1].tile.isJoker && items[i + 1].tile.color === first.tile.color && items[i + 1].tile.num === expectedNum + 1))) { runChain.push(cur); expectedNum++; }
        else break;
      }
      const groupChain = [first], usedColors = new Set([first.tile.color]);
      for (let i = startIdx + 1; i < items.length && groupChain.length < 4; i++) {
        const cur = items[i]; if (!cur || !cur.tile) break;
        if (!cur.tile.isJoker && cur.tile.num === first.tile.num && !usedColors.has(cur.tile.color)) { usedColors.add(cur.tile.color); groupChain.push(cur); }
        else if (cur.tile.isJoker && (groupChain.length >= 2 || (i + 1 < items.length && items[i + 1]?.tile && !items[i + 1].tile.isJoker && items[i + 1].tile.num === first.tile.num && !usedColors.has(items[i + 1].tile.color)))) { groupChain.push(cur); }
        else break;
      }
      return groupChain.length > runChain.length ? groupChain : runChain;
    }

    function findMadeSetForRackTile(rackIdx) {
      const contig = getRackRowContiguousItems(rackIdx); if (contig.length < 3) return null;
      const anchorPos = contig.findIndex((x) => x.idx === rackIdx); if (anchorPos === -1) return null;
      let best = null;
      for (let s = 0; s <= anchorPos; s++) {
        for (let e = contig.length - 1; e >= anchorPos; e--) {
          if (e - s + 1 < 3) continue;
          const slice = contig.slice(s, e + 1).map((x) => x.tile), check = validateSet(slice);
          if (check.valid && (!best || slice.length > best.tiles.length || (slice.length === best.tiles.length && check.points > best.points))) best = { tiles: slice, points: check.points };
        }
      }
      return best ? best.tiles : null;
    }

    // ==================== MOBILE MAX-CARD BOARD REPACKER ====================
    function calcFitTileWidth(availW, availH, cols, rows, gapRatio) {
      const aspect = 1.38;
      const maxCellW = Math.floor(availW / cols);
      const totalRowFactor = rows + Math.max(0, rows - 1) * gapRatio;
      const maxCellH = Math.floor(availH / totalRowFactor);
      return Math.max(12, Math.min(58, maxCellW, Math.floor(maxCellH / aspect)));
    }

    function tryPackGroupsIntoCols(groups, maxCols, preferCentered = false) {
      function packInOrder(list) {
        const rows = [];
        let curRow = [];
        let curLen = 0;
        for (const g of list) {
          const len = g.tiles.length;
          if (len > maxCols) return null;
          const need = curLen === 0 ? len : len + 1;
          if (curLen + need > maxCols) {
            rows.push(curRow);
            curRow = [g];
            curLen = len;
            if (rows.length >= GRID_ROWS) return null;
          } else {
            curRow.push(g);
            curLen += need;
          }
        }
        if (curRow.length > 0) rows.push(curRow);
        return rows.length <= GRID_ROWS ? rows : null;
      }

      function packBestFit(list) {
        const byLen = [...list].sort((a, b) => b.tiles.length - a.tiles.length);
        const rowLens = Array(GRID_ROWS).fill(0);
        const rowLists = Array.from({ length: GRID_ROWS }, () => []);
        for (const g of byLen) {
          const len = g.tiles.length;
          if (len > maxCols) return null;
          let put = false;
          for (let r = 0; r < GRID_ROWS; r++) {
            const need = rowLens[r] === 0 ? len : len + 1;
            if (rowLens[r] + need <= maxCols) {
              rowLists[r].push(g);
              rowLens[r] += need;
              put = true;
              break;
            }
          }
          if (!put) return null;
        }
        return rowLists.filter((arr) => arr.length > 0);
      }

      const ordRows = packInOrder(groups);
      const bfdRows = packBestFit(groups);
      if (!ordRows && !bfdRows) return null;

      const chosenRows = (ordRows && (!bfdRows || ordRows.length <= bfdRows.length)) ? ordRows : bfdRows;

      const placed = [];
      let minUsedCol = maxCols;
      let maxUsedCol = -1;

      chosenRows.forEach((rowGroups, rIdx) => {
        const sumTiles = rowGroups.reduce((acc, g) => acc + g.tiles.length, 0);
        const gapCount = Math.max(0, rowGroups.length - 1);
        const gap = (preferCentered && gapCount > 0 && gapCount <= 2 && sumTiles + gapCount * 2 <= maxCols) ? 2 : 1;
        const rowW = sumTiles + gapCount * gap;
        let cursor = preferCentered ? Math.floor((maxCols - rowW) / 2) : 0;

        for (const g of rowGroups) {
          placed.push({ row: rIdx, col: cursor, tiles: g.tiles });
          if (cursor < minUsedCol) minUsedCol = cursor;
          if (cursor + g.tiles.length - 1 > maxUsedCol) maxUsedCol = cursor + g.tiles.length - 1;
          cursor += g.tiles.length + gap;
        }
      });

      const actualSpanCols = maxUsedCol >= minUsedCol ? (maxUsedCol - minUsedCol + 1) : maxCols;
      if (minUsedCol > 0) {
        for (const p of placed) p.col -= minUsedCol;
      }

      return { usedRows: chosenRows.length, actualSpanCols, placed };
    }

    function optimizeBoardForMobile() {
      if (layoutMode === 'desktop' || interact.active) return false;
      const groups = getBoardGroups(state.board);
      if (groups.length === 0) return false;
      if (isMyTurn() && groups.some((g) => !g.valid)) return false;

      const isLand = layoutMode === 'compact-landscape';
      const rect = boardViewport.getBoundingClientRect();
      const availW = Math.max(200, rect.width - 4);
      const availH = Math.max(110, rect.height - 4);
      const gapRatio = isLand ? 0.09 : 0.14;
      const minCols = isLand ? Math.min(GRID_COLS, Math.max(10, Math.floor(availW / 44))) : 8;
      const minRows = isLand ? (availH < 195 ? 3 : 4) : 4;

      let minC = GRID_COLS, maxC = -1, minR = GRID_ROWS, maxR = -1;
      const occupiedRows = new Set();
      for (const g of groups) {
        if (g.startCol < minC) minC = g.startCol;
        if (g.endCol > maxC) maxC = g.endCol;
        if (g.row < minR) minR = g.row;
        if (g.row > maxR) maxR = g.row;
        occupiedRows.add(g.row);
      }

      const curSpanCols = maxC - minC + 1;
      const curSpanRows = maxR - minR + 1;
      const curTileW = calcFitTileWidth(availW, availH, Math.max(curSpanCols, minCols), Math.max(curSpanRows, minRows), gapRatio);

      const maxGroupLen = Math.max(...groups.map((g) => g.tiles.length));
      let bestPlan = null;
      let bestTileW = -1;

      for (let targetCols = maxGroupLen; targetCols <= GRID_COLS; targetCols++) {
        const packed = tryPackGroupsIntoCols(groups, targetCols, isLand);
        if (!packed) continue;
        const effCols = Math.max(packed.actualSpanCols, minCols);
        const effRows = Math.max(packed.usedRows, minRows);
        const candTileW = calcFitTileWidth(availW, availH, effCols, effRows, gapRatio);

        const isBetter =
          candTileW > bestTileW ||
          (candTileW === bestTileW && bestPlan && (
            isLand
              ? (packed.usedRows < bestPlan.usedRows || (packed.usedRows === bestPlan.usedRows && packed.actualSpanCols < bestPlan.actualSpanCols))
              : (packed.actualSpanCols < bestPlan.actualSpanCols || (packed.actualSpanCols === bestPlan.actualSpanCols && packed.usedRows < bestPlan.usedRows))
          ));

        if (isBetter) {
          bestTileW = candTileW;
          bestPlan = { targetCols: packed.actualSpanCols, ...packed };
        }
      }

      if (!bestPlan) return false;

      const meaningfulSizeGain = bestTileW >= curTileW + 2;
      const collapsesVerticalSprawl = isLand && bestTileW >= curTileW && (
        (curSpanRows >= 5 && bestPlan.usedRows < curSpanRows) ||
        (curSpanRows > occupiedRows.size + 1)
      );

      if (!meaningfulSizeGain && !collapsesVerticalSprawl) return false;

      const colOffset = Math.max(0, Math.floor((GRID_COLS - bestPlan.targetCols) / 2));
      const rowOffset = Math.max(0, Math.floor((GRID_ROWS - bestPlan.usedRows) / 2));
      const nextBoard = Array.from({ length: GRID_ROWS }, () => Array(GRID_COLS).fill(null));

      for (const item of bestPlan.placed) {
        for (let i = 0; i < item.tiles.length; i++) {
          nextBoard[rowOffset + item.row][colOffset + item.col + i] = item.tiles[i];
        }
      }

      state.board = nextBoard;
      state.peakViewCols = 0;
      state.peakViewRows = 0;
      state.lockedMaxCellW = Infinity;
      return true;
    }

    // ==================== BOARD PLACEMENT & HORIZONTAL/VERTICAL AUTO-SHIFT ====================
    function isAreaFreeOn(board, row, col, len, ignoreIds = new Set()) {
      if (row < 0 || row >= GRID_ROWS || col < 0 || col + len > GRID_COLS) return false;
      for (let i = 0; i < len; i++) { const occ = board[row][col + i]; if (occ && !ignoreIds.has(occ.id)) return false; }
      return true;
    }
    function isAreaFreeOnBoard(row, col, len, ignoreIds = new Set()) { return isAreaFreeOn(state.board, row, col, len, ignoreIds); }

    function findAutoSplitForGroup(groupTiles, insertedTiles) {
      if (!groupTiles || groupTiles.length < 4 || !insertedTiles || insertedTiles.length === 0) return null;
      for (let k = 1; k < groupTiles.length; k++) {
        const leftPart = groupTiles.slice(0, k), rightPart = groupTiles.slice(k);
        if (validateSet([...leftPart, ...insertedTiles]).valid && validateSet(rightPart).valid) return { setA: [...leftPart, ...insertedTiles], setB: rightPart };
        if (validateSet(leftPart).valid && validateSet([...insertedTiles, ...rightPart]).valid) return { setA: leftPart, setB: [...insertedTiles, ...rightPart] };
      }
      return null;
    }

    function findGroupInsertForGroup(groupTiles, insertedTiles, insertOffset) {
      if (!groupTiles || groupTiles.length !== 3 || !insertedTiles || insertedTiles.length !== 1) return null;
      const baseCheck = validateSet(groupTiles); if (!baseCheck.valid || baseCheck.type !== 'group') return null;
      const idx = Math.max(0, Math.min(groupTiles.length, insertOffset));
      const newTiles = [...groupTiles.slice(0, idx), insertedTiles[0], ...groupTiles.slice(idx)];
      const nextCheck = validateSet(newTiles);
      return (nextCheck.valid && nextCheck.type === 'group') ? { newTiles } : null;
    }

    function isSameNumberGroupTiles(tiles) {
      if (!tiles || tiles.length < 2 || tiles.length > 4) return false;
      const nonJokers = tiles.filter((t) => !t.isJoker);
      if (nonJokers.length === 0) return false;
      const num = nonJokers[0].num;
      if (!nonJokers.every((t) => t.num === num)) return false;
      return new Set(nonJokers.map((t) => t.color)).size === nonJokers.length;
    }

    function findNearestEmptySpotOn(board, prefRow, prefCol, len, ignoreIds = new Set(), colMin = 0, colMax = GRID_COLS - 1, rowMin = 0, rowMax = GRID_ROWS - 1) {
      let bestWithGap = null, bestGapDist = Infinity, bestAny = null, bestAnyDist = Infinity;
      const maxStart = Math.min(GRID_COLS - len, colMax - len + 1);
      const rStart = Math.max(0, rowMin), rEnd = Math.min(GRID_ROWS - 1, rowMax);
      for (let r = rStart; r <= rEnd; r++) {
        for (let c = Math.max(0, colMin); c <= maxStart; c++) {
          if (!isAreaFreeOn(board, r, c, len, ignoreIds)) continue;
          const dist = Math.hypot(c - prefCol, (r - prefRow) * 2.2);
          const leftTile = c > 0 ? board[r][c - 1] : null, rightTile = c + len < GRID_COLS ? board[r][c + len] : null;
          if ((!leftTile || ignoreIds.has(leftTile.id)) && (!rightTile || ignoreIds.has(rightTile.id)) && dist < bestGapDist) { bestGapDist = dist; bestWithGap = { row: r, col: c }; }
          if (dist < bestAnyDist) { bestAnyDist = dist; bestAny = { row: r, col: c }; }
        }
      }
      return bestWithGap || bestAny;
    }

    function findNearestEmptySpot(prefRow, prefCol, len, ignoreIds = new Set()) {
      if (state.viewCols < GRID_COLS || state.viewRows < GRID_ROWS) {
        const localSpot = findNearestEmptySpotOn(
          state.board, prefRow, prefCol, len, ignoreIds,
          state.viewColStart, state.viewColStart + state.viewCols - 1,
          state.viewRowStart, state.viewRowStart + state.viewRows - 1
        );
        if (localSpot) return localSpot;
      }
      return findNearestEmptySpotOn(state.board, prefRow, prefCol, len, ignoreIds);
    }

    function compactBoardToMakeSpace(board, neededLen, ignoreIds = new Set()) {
      const groups = [];
      for (let r = 0; r < GRID_ROWS; r++) {
        let c = 0;
        while (c < GRID_COLS) {
          const t = board[r][c];
          if (t && !ignoreIds.has(t.id)) {
            const tiles = []; while (c < GRID_COLS && board[r][c] && !ignoreIds.has(board[r][c].id)) { tiles.push({ ...board[r][c] }); c++; }
            groups.push(tiles);
          } else c++;
        }
      }

      const attempts = [];
      if (state.viewCols < GRID_COLS || state.viewRows < GRID_ROWS) {
        const colLimit = Math.max(neededLen, state.viewCols);
        attempts.push({
          colLimit,
          rowLimit: state.viewRows,
          colOffset: Math.min(Math.max(0, state.viewColStart), Math.max(0, GRID_COLS - colLimit)),
          rowOffset: Math.min(Math.max(0, state.viewRowStart), Math.max(0, GRID_ROWS - state.viewRows)),
        });
      }
      attempts.push({ colLimit: GRID_COLS, rowLimit: GRID_ROWS, colOffset: 0, rowOffset: 0 });

      for (const cfg of attempts) {
        const nextBoard = Array.from({ length: GRID_ROWS }, () => Array(GRID_COLS).fill(null));
        let curR = 0, curC = 0, fit = true;
        for (const g of groups) {
          if (curC > 0 && curC + g.length > cfg.colLimit) { curR++; curC = 0; }
          if (curR >= cfg.rowLimit || curC + g.length > cfg.colLimit) { fit = false; break; }
          for (let i = 0; i < g.length; i++) nextBoard[cfg.rowOffset + curR][cfg.colOffset + curC + i] = g[i];
          curC += g.length + 1;
          if (curC >= cfg.colLimit) { curR++; curC = 0; }
        }
        if (!fit) continue;
        const spot = findNearestEmptySpotOn(
          nextBoard, cfg.rowOffset + curR, cfg.colOffset + curC, neededLen, new Set(),
          cfg.colOffset, cfg.colOffset + cfg.colLimit - 1,
          cfg.rowOffset, cfg.rowOffset + cfg.rowLimit - 1
        );
        if (spot) return { board: nextBoard, spot };
      }
      return null;
    }

    function getGroupsOnRow(board, row, ignoreIds = new Set()) {
      const groups = []; let c = 0;
      while (c < GRID_COLS) {
        const t = board[row][c];
        if (t && !ignoreIds.has(t.id)) {
          const startCol = c, tiles = [];
          while (c < GRID_COLS && board[row][c] && !ignoreIds.has(board[row][c].id)) { tiles.push(board[row][c]); c++; }
          groups.push({ startCol, endCol: c - 1, len: tiles.length, tiles });
        } else c++;
      }
      return groups;
    }

    function planHorizontalPackOnRow(baseBoard, row, targetCol, blockTiles, ignoreIds = new Set(), preferFixedAnchor = false, colMin = 0, colMax = GRID_COLS - 1) {
      if (row < 0 || row >= GRID_ROWS) return null;
      const len = blockTiles.length;
      if (len <= 0 || len > (colMax - colMin + 1)) return null;
      const groups = getGroupsOnRow(baseBoard, row, ignoreIds);
      const k = groups.length;
      const minAllowed = groups.some((g) => g.startCol < colMin) ? 0 : colMin;
      const maxAllowed = groups.some((g) => g.endCol > colMax) ? GRID_COLS - 1 : colMax;
      if (groups.reduce((acc, g) => acc + g.len, 0) + len + k > (maxAllowed - minAllowed + 1)) return null;

      let best = null, bestCost = Infinity;
      for (let idx = 0; idx <= k; idx++) {
        let leftMin = minAllowed, rightWidth = 0;
        for (let i = 0; i < idx; i++) leftMin += groups[i].len + 1;
        for (let i = idx; i < k; i++) rightWidth += groups[i].len + 1;
        const maxStart = (maxAllowed + 1) - len - rightWidth;
        if (leftMin > maxStart) continue;

        const placeCol = Math.max(leftMin, Math.min(maxStart, targetCol));
        const newStarts = new Array(k);
        let limitLeft = placeCol - 2;
        for (let i = idx - 1; i >= 0; i--) { const ns = Math.min(groups[i].startCol, limitLeft - groups[i].len + 1); newStarts[i] = ns; limitLeft = ns - 2; }
        let limitRight = placeCol + len + 1;
        for (let i = idx; i < k; i++) { const ns = Math.max(groups[i].startCol, limitRight); newStarts[i] = ns; limitRight = ns + groups[i].len + 1; }

        const blockMove = Math.abs(placeCol - targetCol);
        let othersMove = 0, movedCount = 0;
        for (let i = 0; i < k; i++) { const diff = Math.abs(newStarts[i] - groups[i].startCol); if (diff > 0) { othersMove += diff; movedCount++; } }
        const cost = (preferFixedAnchor ? blockMove * 10 : blockMove * 2) + othersMove + movedCount * 0.5;
        if (cost < bestCost) { bestCost = cost; best = { idx, placeCol, newStarts, movedCount }; }
      }
      if (!best) return null;

      const nextBoard = baseBoard.map((rowArr) => rowArr.map((t) => (t ? { ...t } : null)));
      const removedOtherSpots = [];
      for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c < GRID_COLS; c++) if (nextBoard[r][c] && ignoreIds.has(nextBoard[r][c].id)) { nextBoard[r][c] = null; if (r !== row) removedOtherSpots.push({ row: r, col: c }); }
      if (removedOtherSpots.length === 1) closeGroupGapsOn(nextBoard, removedOtherSpots);

      nextBoard[row] = Array(GRID_COLS).fill(null);
      for (let i = 0; i < best.idx; i++) for (let j = 0; j < groups[i].len; j++) nextBoard[row][best.newStarts[i] + j] = groups[i].tiles[j];
      for (let j = 0; j < len; j++) nextBoard[row][best.placeCol + j] = blockTiles[j];
      for (let i = best.idx; i < k; i++) for (let j = 0; j < groups[i].len; j++) nextBoard[row][best.newStarts[i] + j] = groups[i].tiles[j];
      return { row, col: best.placeCol, nextBoard, movedCount: best.movedCount };
    }

    function planLocalHorizontalOrAdjacentRowPlace(targetRow, targetCol, tilesToPlace, ignoreIds = new Set(), fRow = targetRow, preferFixedAnchor = false) {
      const hasSubWindow = state.viewCols < GRID_COLS || state.viewRows < GRID_ROWS;
      const winColMin = state.viewColStart;
      const winColMax = Math.min(GRID_COLS - 1, state.viewColStart + state.viewCols - 1);
      const winRowMin = state.viewRowStart;
      const winRowMax = Math.min(GRID_ROWS - 1, state.viewRowStart + state.viewRows - 1);
      const passes = hasSubWindow
        ? [
            { cMin: winColMin, cMax: winColMax, rMin: winRowMin, rMax: winRowMax },
            { cMin: 0, cMax: GRID_COLS - 1, rMin: 0, rMax: GRID_ROWS - 1 },
          ]
        : [{ cMin: 0, cMax: GRID_COLS - 1, rMin: 0, rMax: GRID_ROWS - 1 }];

      for (const { cMin, cMax, rMin, rMax } of passes) {
        const clampedCol = Math.max(cMin, Math.min(cMax - tilesToPlace.length + 1, targetCol));
        if (clampedCol < cMin) continue;

        if (targetRow >= rMin && targetRow <= rMax) {
          const sameRow = planHorizontalPackOnRow(state.board, targetRow, clampedCol, tilesToPlace, ignoreIds, preferFixedAnchor, cMin, cMax);
          if (sameRow) return { row: sameRow.row, col: sameRow.col, nextBoard: sameRow.nextBoard, pushedHorizontally: sameRow.movedCount > 0, movedAdjRow: false, adjDir: null };
        }

        const preferUpFirst = fRow < targetRow;
        for (let dist = 1; dist < GRID_ROWS; dist++) {
          const pair = preferUpFirst ? [targetRow - dist, targetRow + dist] : [targetRow + dist, targetRow - dist];
          for (const altRow of pair) {
            if (altRow < rMin || altRow > rMax) continue;
            const res = planHorizontalPackOnRow(state.board, altRow, clampedCol, tilesToPlace, ignoreIds, false, cMin, cMax);
            if (res) return { row: res.row, col: res.col, nextBoard: res.nextBoard, pushedHorizontally: res.movedCount > 0, movedAdjRow: true, adjDir: altRow < targetRow ? 'up' : 'down' };
          }
        }
      }
      return null;
    }

    function planGroupInsertPlacement(row, gStart, gEnd, newTiles, ignoreIds) {
      const groupIgnore = new Set(ignoreIds);
      for (let c = gStart; c <= gEnd; c++) if (state.board[row][c]) groupIgnore.add(state.board[row][c].id);
      const localPlan = planLocalHorizontalOrAdjacentRowPlace(row, gStart, newTiles, groupIgnore, row, true);
      if (localPlan) return { mode: localPlan.movedAdjRow ? 'adjrow' : (localPlan.pushedHorizontally ? 'push' : 'inplace'), row: localPlan.row, col: localPlan.col, nextBoard: localPlan.nextBoard, adjDir: localPlan.adjDir };
      const compacted = compactBoardToMakeSpace(state.board, newTiles.length, groupIgnore);
      return compacted ? { mode: 'compact', row: compacted.spot.row, col: compacted.spot.col, compactedBoard: compacted.board } : null;
    }

    function findMagneticBoardTarget(clientX, clientY, draggingTiles) {
      const vpRect = boardViewport.getBoundingClientRect(), rackRect = woodRack.getBoundingClientRect();
      if (clientX < vpRect.left - 24 || clientX > vpRect.right + 24 || clientY < vpRect.top - 24 || clientY > Math.max(vpRect.bottom + 24, rackRect.top + 8)) return null;

      const rect = boardGrid.getBoundingClientRect(), len = draggingTiles.length;
      const isDraggingMade = validateSet(draggingTiles).valid, ignoreIds = new Set(draggingTiles.map((t) => t.id));
      const fCol = state.viewColStart + (clientX - (len * state.cellW) / 2 - rect.left) / state.cellW;
      const fRow = state.viewRowStart + (clientY - rect.top - state.cellH / 2) / state.rowStep;
      const visMinCol = state.viewColStart, visMaxCol = Math.max(visMinCol, Math.min(GRID_COLS - len, state.viewColStart + state.viewCols - len));
      const visMinRow = state.viewRowStart, visMaxRow = Math.min(GRID_ROWS - 1, state.viewRowStart + state.viewRows - 1);

      function checkAdjacencyCompatible(r, col) {
        const testRow = state.board[r].map((t) => (t && !ignoreIds.has(t.id) ? t : null));
        for (let i = 0; i < len; i++) testRow[col + i] = draggingTiles[i];
        let s = col; while (s > 0 && testRow[s - 1]) s--;
        let e = col + len - 1; while (e < GRID_COLS - 1 && testRow[e + 1]) e++;
        if (!(s < col || e > col + len - 1)) return { touchesNeighbor: false, compatible: true, validMerge: false };
        const combined = testRow.slice(s, e + 1);
        return { touchesNeighbor: true, compatible: canCombineTiles(combined), validMerge: validateSet(combined).valid };
      }

      // 같은 숫자·다른 색깔 그룹(3~4장) 안에서 타일 1장의 위치(순서)를 변경하는 경우 최우선 처리
      if (len === 1) {
        const dragTile = draggingTiles[0];
        let origRow = -1, origCol = -1;
        for (let r = 0; r < GRID_ROWS && origRow === -1; r++) {
          for (let c = 0; c < GRID_COLS; c++) {
            if (state.board[r][c] && state.board[r][c].id === dragTile.id) {
              origRow = r;
              origCol = c;
              break;
            }
          }
        }

        if (origRow !== -1 && Math.abs(fRow - origRow) <= 0.65) {
          let fullStart = origCol;
          while (fullStart > 0 && state.board[origRow][fullStart - 1]) fullStart--;
          let fullEnd = origCol;
          while (fullEnd < GRID_COLS - 1 && state.board[origRow][fullEnd + 1]) fullEnd++;
          const fullTiles = [];
          for (let c = fullStart; c <= fullEnd; c++) fullTiles.push(state.board[origRow][c]);

          if (fullTiles.length >= 3 && fullTiles.length <= 4 && isSameNumberGroupTiles(fullTiles)) {
            let leftMargin = 0.85;
            if (fullStart - 2 >= 0 && state.board[origRow][fullStart - 2]) {
              const leftNeighbor = getBoardContiguousGroup(origRow, fullStart - 2).map((x) => x.tile);
              if (canCombineTiles([...leftNeighbor, dragTile])) leftMargin = 0.25;
            }
            let rightMargin = 0.85;
            if (fullEnd + 2 < GRID_COLS && state.board[origRow][fullEnd + 2]) {
              const rightNeighbor = getBoardContiguousGroup(origRow, fullEnd + 2).map((x) => x.tile);
              if (canCombineTiles([dragTile, ...rightNeighbor])) rightMargin = 0.25;
            }

            const pointerColFloat = state.viewColStart + (clientX - rect.left) / state.cellW;
            const relX = pointerColFloat - fullStart;
            if (relX >= -leftMargin && relX <= fullTiles.length + rightMargin) {
              const origIdx = origCol - fullStart;
              const targetIdx = Math.max(0, Math.min(fullTiles.length - 1, Math.floor(relX)));
              const others = fullTiles.filter((t) => t.id !== dragTile.id);
              const newTiles = [...others.slice(0, targetIdx), dragTile, ...others.slice(targetIdx)];
              return {
                type: 'board-group-reorder',
                row: origRow,
                col: fullStart + targetIdx,
                groupStart: fullStart,
                groupEnd: fullEnd,
                origIdx,
                targetIdx,
                newTiles,
                isNoOp: targetIdx === origIdx,
                isMagnet: true,
                isValidMerge: true,
              };
            }
          }
        }
      }

      const hoverRowOffset = clientY - rect.top, hoverRowIdx = Math.floor(hoverRowOffset / state.rowStep);
      const inTileVerticalBand = hoverRowOffset >= 0 && (hoverRowOffset - hoverRowIdx * state.rowStep) <= state.cellH;
      const hoverRow = state.viewRowStart + hoverRowIdx, hoverCol = state.viewColStart + Math.floor((clientX - rect.left) / state.cellW);
      let hoveringOccupied = false;

      if (inTileVerticalBand && hoverRow >= 0 && hoverRow < GRID_ROWS && hoverCol >= 0 && hoverCol < GRID_COLS) {
        const under = state.board[hoverRow][hoverCol];
        if (under && !ignoreIds.has(under.id)) {
          hoveringOccupied = true;
          let gStart = hoverCol; while (gStart > 0 && state.board[hoverRow][gStart - 1] && !ignoreIds.has(state.board[hoverRow][gStart - 1].id)) gStart--;
          let gEnd = hoverCol; while (gEnd < GRID_COLS - 1 && state.board[hoverRow][gEnd + 1] && !ignoreIds.has(state.board[hoverRow][gEnd + 1].id)) gEnd++;
          const gTiles = []; for (let c = gStart; c <= gEnd; c++) gTiles.push(state.board[hoverRow][c]);
          const insertOffset = Math.max(0, Math.min(gTiles.length, Math.round((clientX - rect.left) / state.cellW + state.viewColStart - gStart)));
          const groupInsert = findGroupInsertForGroup(gTiles, draggingTiles, insertOffset);
          if (groupInsert) {
            const plan = planGroupInsertPlacement(hoverRow, gStart, gEnd, groupInsert.newTiles, ignoreIds);
            if (plan) return { type: 'board-group-insert', row: hoverRow, col: gStart, groupStart: gStart, groupEnd: gEnd, newTiles: groupInsert.newTiles, plan, isMagnet: true, isValidMerge: true };
          }
          const splitResult = findAutoSplitForGroup(gTiles, draggingTiles);
          if (splitResult) return { type: 'board-split', row: hoverRow, col: gStart, groupStart: gStart, groupEnd: gEnd, splitResult, isMagnet: true, isValidMerge: true };
        }
      }

      let bestMagnet = null, bestDist = Infinity;
      for (let r = 0; r < GRID_ROWS; r++) {
        if (Math.abs(fRow - r) > MAGNET_ROW_THRESHOLD) continue;
        let c = 0;
        while (c < GRID_COLS) {
          const t = state.board[r][c];
          if (t && !ignoreIds.has(t.id)) {
            const gStart = c, gTiles = [];
            while (c < GRID_COLS && state.board[r][c] && !ignoreIds.has(state.board[r][c].id)) { gTiles.push(state.board[r][c]); c++; }
            const gEnd = c - 1, combinedIgnore = new Set([...ignoreIds, ...gTiles.map((x) => x.id)]);

            const rightCombined = [...gTiles, ...draggingTiles];
            if (canCombineTiles(rightCombined)) {
              const rightCol = gEnd + 1, rightValidMerge = validateSet(rightCombined).valid;
              if (Math.abs(fCol - rightCol) <= MAGNET_COL_THRESHOLD) {
                const dist = Math.hypot(Math.abs(fCol - rightCol), Math.abs(fRow - r) * 1.4);
                if (rightCol + len <= GRID_COLS && isAreaFreeOnBoard(r, rightCol, len, ignoreIds) && checkAdjacencyCompatible(r, rightCol).compatible) {
                  if (dist < bestDist) { bestDist = dist; bestMagnet = { row: r, col: rightCol, isValidMerge: rightValidMerge }; }
                } else if (dist < bestDist) {
                  const packed = planLocalHorizontalOrAdjacentRowPlace(r, gStart, rightCombined, combinedIgnore, fRow, true);
                  if (packed) { bestDist = dist; bestMagnet = { row: packed.row, col: packed.col + gTiles.length, isValidMerge: rightValidMerge, nextBoard: packed.nextBoard, pushedHorizontally: packed.pushedHorizontally, movedAdjRow: packed.movedAdjRow, adjDir: packed.adjDir }; }
                }
              }
            }

            const leftCombined = [...draggingTiles, ...gTiles];
            if (canCombineTiles(leftCombined)) {
              const leftCol = gStart - len, leftValidMerge = validateSet(leftCombined).valid;
              if (Math.abs(fCol - Math.max(0, leftCol)) <= MAGNET_COL_THRESHOLD) {
                const dist = Math.hypot(Math.abs(fCol - Math.max(0, leftCol)), Math.abs(fRow - r) * 1.4);
                if (leftCol >= 0 && isAreaFreeOnBoard(r, leftCol, len, ignoreIds) && checkAdjacencyCompatible(r, leftCol).compatible) {
                  if (dist < bestDist) { bestDist = dist; bestMagnet = { row: r, col: leftCol, isValidMerge: leftValidMerge }; }
                } else if (dist < bestDist) {
                  const packed = planLocalHorizontalOrAdjacentRowPlace(r, Math.max(0, leftCol), leftCombined, combinedIgnore, fRow, true);
                  if (packed) { bestDist = dist; bestMagnet = { row: packed.row, col: packed.col, isValidMerge: leftValidMerge, nextBoard: packed.nextBoard, pushedHorizontally: packed.pushedHorizontally, movedAdjRow: packed.movedAdjRow, adjDir: packed.adjDir }; }
                }
              }
            }
          } else c++;
        }
      }

      if (bestMagnet) return { type: 'board', row: bestMagnet.row, col: bestMagnet.col, isMagnet: true, isValidMerge: bestMagnet.isValidMerge, nextBoard: bestMagnet.nextBoard || null, pushedHorizontally: Boolean(bestMagnet.pushedHorizontally), movedAdjRow: Boolean(bestMagnet.movedAdjRow), adjDir: bestMagnet.adjDir || null };

      const baseCol = Math.max(visMinCol, Math.min(visMaxCol, Math.round(fCol)));
      const baseRow = Math.max(visMinRow, Math.min(visMaxRow, Math.round(fRow)));

      if (!hoveringOccupied && isAreaFreeOnBoard(baseRow, baseCol, len, ignoreIds)) {
        const adj = checkAdjacencyCompatible(baseRow, baseCol);
        if (adj.compatible) return { type: 'board', row: baseRow, col: baseCol, isMagnet: adj.touchesNeighbor, isValidMerge: adj.validMerge };
      }

      const localPlan = planLocalHorizontalOrAdjacentRowPlace(hoveringOccupied ? hoverRow : baseRow, baseCol, draggingTiles, ignoreIds, fRow, false);
      if (localPlan) return { type: 'board', row: localPlan.row, col: localPlan.col, nextBoard: localPlan.nextBoard, pushedHorizontally: localPlan.pushedHorizontally, movedAdjRow: localPlan.movedAdjRow, adjDir: localPlan.adjDir, isMagnet: false, isValidMerge: isDraggingMade };

      const compacted = compactBoardToMakeSpace(state.board, len, ignoreIds);
      return compacted ? { type: 'board-compact', row: compacted.spot.row, col: compacted.spot.col, compactedBoard: compacted.board, isMagnet: false, isValidMerge: false } : null;
    }

    function findRackDropTarget(clientX, clientY) {
      if (state.isSpectator) return null;
      const rackRect = woodRack.getBoundingClientRect();
      if (clientX < rackRect.left - 18 || clientX > rackRect.right + 18 || clientY < rackRect.top + 4 || clientY > rackRect.bottom + 28) return null;
      const slots = woodRack.querySelectorAll('.rack-slot');
      let bestIdx = -1, bestDist = Infinity;
      for (const slot of slots) {
        const r = slot.getBoundingClientRect();
        const d = Math.hypot(clientX - (r.left + r.width / 2), clientY - (r.top + r.height / 2));
        if (d < bestDist) { bestDist = d; bestIdx = parseInt(slot.dataset.rackIdx, 10); }
      }
      return { type: 'rack', idx: bestIdx };
    }

    // ==================== TILE ELEMENT & AUTO-FIT BOARD DIMENSIONS ====================
    function createClassicJokerSVG(color, sizePx) {
      const src = color === 'red' ? '/images/joker-red.png' : '/images/joker-black.png';
      return `<img src="${src}" alt="Joker" draggable="false" width="${sizePx}" height="${sizePx}" class="relative z-10 object-contain select-none" style="width:${sizePx}px; height:${sizePx}px; margin-top:-4%; pointer-events:none;" />`;
    }

    function buildTileElement(tile, width, height, extraClasses = '') {
      const el = document.createElement('div');
      el.className = `rk-tile ${extraClasses}`.trim();
      el.style.width = `${width}px`; el.style.height = `${height}px`;
      el.dataset.tileId = String(tile.id); el.draggable = false;
      if (tile.isJoker) el.innerHTML = createClassicJokerSVG(tile.color, Math.round(Math.min(width, height) * 0.78));
      else {
        const numSpan = document.createElement('span');
        numSpan.className = `rk-tile-num rk-color-${tile.color}`;
        numSpan.style.fontSize = `${Math.max(10, Math.round(width * (tile.num >= 10 ? 0.60 : 0.74)))}px`;
        if (tile.num >= 10) numSpan.style.letterSpacing = '-0.08em';
        numSpan.textContent = String(tile.num); el.appendChild(numSpan);
      }
      if (width >= 26) {
        const brand = document.createElement('span'); brand.className = 'rk-tile-brand';
        brand.style.fontSize = `${Math.max(5.5, Math.min(8, Math.round(width * 0.165)))}px`;
        brand.textContent = 'Rummikub'; el.appendChild(brand);
      }
      return el;
    }

    function computeBoardDimensions(lockScale = false) {
      const rect = boardViewport.getBoundingClientRect();
      const isCompact = layoutMode !== 'desktop';
      const isLand = layoutMode === 'compact-landscape';
      const availW = Math.max(200, rect.width - (isCompact ? 4 : 14));
      const availH = Math.max(110, rect.height - (isCompact ? 4 : 10));
      const aspect = 1.38;
      const gapRatio = isLand ? 0.09 : isCompact ? 0.14 : 0.22;

      if (
        (state.lastLayoutAvailW && Math.abs(availW - state.lastLayoutAvailW) > 24) ||
        (state.lastLayoutAvailH && Math.abs(availH - state.lastLayoutAvailH) > 24)
      ) {
        state.peakViewCols = 0;
        state.peakViewRows = 0;
        state.lockedMaxCellW = Infinity;
      }
      state.lastLayoutAvailW = availW;
      state.lastLayoutAvailH = availH;

      if (!lockScale) {
        let minC = GRID_COLS, maxC = -1, minR = GRID_ROWS, maxR = -1, tileCount = 0;
        for (let r = 0; r < GRID_ROWS; r++) {
          const rowArr = state.board[r]; if (!rowArr) continue;
          for (let c = 0; c < GRID_COLS; c++) {
            if (rowArr[c]) {
              tileCount++;
              if (c < minC) minC = c; if (c > maxC) maxC = c;
              if (r < minR) minR = r; if (r > maxR) maxR = r;
            }
          }
        }

        const targetTileW = isLand ? 34 : isCompact ? 30 : 48;
        const targetTileH = Math.round(targetTileW * aspect);
        const targetGap = Math.max(isLand ? 3 : 6, Math.round(targetTileH * gapRatio));

        const minFitCols = isLand ? 14 : isCompact ? 12 : 14;
        const minFitRows = isLand ? (availH < 195 ? 3 : 4) : isCompact ? 6 : 6;
        const fitCols = Math.min(GRID_COLS, Math.max(minFitCols, Math.floor(availW / targetTileW)));
        const fitRows = Math.min(GRID_ROWS, Math.max(minFitRows, Math.floor((availH + targetGap) / (targetTileH + targetGap))));
        const prevColStart = state.viewColStart;
        const prevRowStart = state.viewRowStart;

        if (tileCount === 0) {
          state.viewCols = Math.min(GRID_COLS, Math.max(fitCols, state.peakViewCols || 0));
          state.viewRows = Math.min(GRID_ROWS, Math.max(fitRows, state.peakViewRows || 0));
          state.viewColStart = Math.floor((GRID_COLS - state.viewCols) / 2);
          state.viewRowStart = Math.max(0, Math.floor((GRID_ROWS - state.viewRows) / 2));
        } else {
          const rawSpanCols = maxC - minC + 1;
          const rawSpanRows = maxR - minR + 1;
          const spanCols = isLand
            ? Math.min(GRID_COLS, Math.max(fitCols, rawSpanCols + (rawSpanCols + 1 <= GRID_COLS ? 1 : 0)))
            : Math.min(GRID_COLS, Math.max(fitCols, rawSpanCols + (isCompact ? (rawSpanCols >= fitCols ? 0 : 2) : 4)));
          const spanRows = isLand
            ? Math.min(GRID_ROWS, Math.max(fitRows, rawSpanRows))
            : Math.min(GRID_ROWS, Math.max(fitRows, rawSpanRows + (isCompact ? (rawSpanRows >= fitRows ? 0 : 2) : 2)));

          state.viewCols = Math.min(GRID_COLS, Math.max(spanCols, state.peakViewCols || 0));
          state.viewRows = Math.min(GRID_ROWS, Math.max(spanRows, state.peakViewRows || 0));

          const prevFitsCols = state.peakViewCols > 0 && prevColStart >= 0 && prevColStart + state.viewCols <= GRID_COLS && minC >= prevColStart && maxC < prevColStart + state.viewCols;
          const prevFitsRows = state.peakViewRows > 0 && prevRowStart >= 0 && prevRowStart + state.viewRows <= GRID_ROWS && minR >= prevRowStart && maxR < prevRowStart + state.viewRows;

          let colStart = prevFitsCols ? prevColStart : Math.max(0, Math.min(GRID_COLS - state.viewCols, Math.round((minC + maxC) / 2 - state.viewCols / 2)));
          let rowStart = prevFitsRows ? prevRowStart : Math.max(0, Math.min(GRID_ROWS - state.viewRows, Math.round((minR + maxR) / 2 - state.viewRows / 2)));
          if (minR < rowStart) rowStart = minR;
          if (maxR >= rowStart + state.viewRows) rowStart = Math.max(0, maxR - state.viewRows + 1);
          if (minC < colStart) colStart = minC;
          if (maxC >= colStart + state.viewCols) colStart = Math.max(0, maxC - state.viewCols + 1);

          state.viewColStart = colStart;
          state.viewRowStart = rowStart;
        }

        if (state.phase === 'playing') {
          state.peakViewCols = Math.max(state.peakViewCols || 0, state.viewCols);
          state.peakViewRows = Math.max(state.peakViewRows || 0, state.viewRows);
        }
      }

      const maxCellW = Math.floor(availW / state.viewCols);
      const totalRowFactor = state.viewRows + Math.max(0, state.viewRows - 1) * gapRatio;
      const maxCellH = Math.floor(availH / totalRowFactor);
      let cellW = Math.max(12, Math.min(58, maxCellW, Math.floor(maxCellH / aspect)));
      if (state.phase === 'playing' && Number.isFinite(state.lockedMaxCellW)) {
        cellW = Math.min(cellW, state.lockedMaxCellW);
      }
      if (state.phase === 'playing') {
        state.lockedMaxCellW = Math.min(state.lockedMaxCellW, cellW);
      }
      const cellH = Math.max(17, Math.min(maxCellH, Math.round(cellW * aspect)));
      const rowGap = Math.max(isLand ? 3 : isCompact ? 5 : 10, Math.round(cellH * gapRatio));

      state.cellW = cellW; state.cellH = cellH; state.rowGap = rowGap; state.rowStep = cellH + rowGap;
      boardGrid.style.width = `${cellW * state.viewCols}px`;
      boardGrid.style.height = `${cellH * state.viewRows + rowGap * Math.max(0, state.viewRows - 1)}px`;
    }

    // ==================== RENDERING ====================
    function renderAll(options = {}) {
      updateLayoutMode();
      applySpectatorLayoutVisibility();
      renderPlayersSidebar();
      renderPoolAndStatus();
      if (!options.skipRackRender) renderRack();
      computeBoardDimensions(interact.isDragging);
      renderBoard();
      updateControls();
      renderRedealOverlay();
      renderSniperHint();
    }

    let sniperHintCollapsed = false;
    let preferredHintStyle = localStorage.getItem('rummikub_hint_style') || 'sniper';
    if (!['sniper', 'balanced', 'tempo', 'master'].includes(preferredHintStyle)) preferredHintStyle = 'sniper';
    document.getElementById('btnToggleSniperHint')?.addEventListener('click', () => {
      sniperHintCollapsed = !sniperHintCollapsed;
      renderSniperHint();
    });
    document.querySelectorAll('[data-hint-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const st = btn.dataset.hintStyle;
        if (!['sniper', 'balanced', 'tempo', 'master'].includes(st)) return;
        preferredHintStyle = st;
        localStorage.setItem('rummikub_hint_style', st);
        if (socket) socket.emit('game:setHintStyle', { style: st });
        renderSniperHint();
      });
    });

    function renderSniperHint() {
      const box = document.getElementById('sniperHintBox');
      if (!box) return;
      const hint = state.sniperHint;
      const shouldShow = Boolean(
        hint &&
        state.phase === 'playing' &&
        !state.isSpectator &&
        !state.isReplayMode &&
        isMyTurn() &&
        !(state.redealInfo && state.redealInfo.active)
      );
      if (!shouldShow) {
        box.classList.add('hidden');
        return;
      }
      if (socket && hint.style && hint.style !== preferredHintStyle) {
        socket.emit('game:setHintStyle', { style: preferredHintStyle });
      }
      box.classList.remove('hidden');

      const activeStyle = hint.style || preferredHintStyle;
      document.querySelectorAll('[data-hint-style]').forEach((btn) => {
        const isSel = btn.dataset.hintStyle === activeStyle;
        btn.className = isSel
          ? 'flex-1 py-1 rounded-lg text-[10px] font-black bg-amber-400 text-slate-950 shadow transition'
          : 'flex-1 py-1 rounded-lg text-[10px] font-bold bg-slate-900/80 text-blue-200/80 hover:bg-slate-800 border border-blue-500/25 transition';
      });

      const badgeEl = document.getElementById('sniperHintBadge');
      const bodyEl = document.getElementById('sniperHintBody');
      const btnToggle = document.getElementById('btnToggleSniperHint');
      const reasonEl = document.getElementById('sniperHintReason');
      const setsEl = document.getElementById('sniperHintSets');

      if (badgeEl) badgeEl.textContent = hint.badge || '저격형 AI HINT';
      if (btnToggle) btnToggle.textContent = sniperHintCollapsed ? '펼치기' : '접기';
      if (bodyEl) bodyEl.classList.toggle('hidden', sniperHintCollapsed);
      if (sniperHintCollapsed) return;

      if (reasonEl) reasonEl.textContent = hint.reason || '';
      if (setsEl) {
        const sets = Array.isArray(hint.sets) ? hint.sets : [];
        if (sets.length === 0) {
          setsEl.innerHTML = '';
          setsEl.classList.add('hidden');
        } else {
          setsEl.classList.remove('hidden');
          const colorClsMap = {
            black: 'text-slate-900',
            red: 'text-red-600',
            blue: 'text-blue-600',
            orange: 'text-amber-500',
          };
          setsEl.innerHTML = sets.map((s) => {
            const tag = s.isNew
              ? '<span class="px-1 py-0.5 rounded bg-emerald-500/25 border border-emerald-400/50 text-emerald-200 text-[9px] font-black shrink-0">새세트</span>'
              : '<span class="px-1 py-0.5 rounded bg-sky-500/25 border border-sky-400/50 text-sky-200 text-[9px] font-black shrink-0">바닥</span>';
            const chips = (s.tiles || []).map((t) => {
              const ring = t.fromRack ? 'ring-2 ring-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.7)]' : 'opacity-85';
              const txt = t.isJoker ? '🃏' : String(t.num || '');
              const colCls = t.isJoker ? 'text-rose-600' : (colorClsMap[t.color] || 'text-slate-900');
              return `<span class="inline-flex items-center justify-center min-w-[22px] h-[26px] px-1 rounded bg-[#fbf7ec] border border-[#cfc6b2] font-black text-xs leading-none ${colCls} ${ring}" title="${t.fromRack ? '내 손패' : '바닥 기존 패'}">${txt}</span>`;
            }).join('');
            return `<div class="flex items-center gap-1 flex-wrap bg-slate-900/75 border border-blue-500/25 rounded-xl px-2 py-1">${tag}${chips}</div>`;
          }).join('');
        }
      }
    }

    function applySpectatorLayoutVisibility() {
      const inRoomView = state.phase === 'playing' || state.phase === 'gameover';
      const isHost = state.hostSessionId === sessionId;
      const isTournamentFinalOver = Boolean(state.phase === 'gameover' && state.gameOverData && state.gameOverData.isTournamentFinalOver);
      btnLeaveRoom.classList.toggle('hidden', !inRoomView || isTournamentFinalOver); btnLeaveRoom.classList.toggle('flex', inRoomView && !isTournamentFinalOver);
      btnCloseRoom.classList.toggle('hidden', !(inRoomView && isHost && !state.isReplayMode && !isTournamentFinalOver)); btnCloseRoom.classList.toggle('flex', inRoomView && isHost && !state.isReplayMode && !isTournamentFinalOver);
      const tStatusBtn = document.getElementById('btnInGameTournamentStatus');
      if (tStatusBtn) {
        const showTStatus = Boolean(inRoomView && state.gameMode === 'tournament' && !state.isReplayMode);
        tStatusBtn.classList.toggle('hidden', !showTStatus);
        tStatusBtn.classList.toggle('flex', showTStatus);
      }
      const replayBarEl = document.getElementById('replayControlBar');
      if (replayBarEl) {
        replayBarEl.classList.toggle('hidden', !(state.isReplayMode && inRoomView));
        replayBarEl.classList.toggle('flex', Boolean(state.isReplayMode && inRoomView));
      }

      if (state.isSpectator && inRoomView) {
        meldStatusBadge.classList.add('hidden'); spectatorModeBadge.classList.remove('hidden'); woodRack.classList.remove('hidden');
        spectatorBottomBar.classList.remove('hidden'); spectatorBottomBar.classList.add('flex');
        rightControlsAside.classList.add('hidden'); tableRoot.classList.add('spectator-active');
      } else {
        meldStatusBadge.classList.remove('hidden'); spectatorModeBadge.classList.add('hidden'); woodRack.classList.remove('hidden');
        spectatorBottomBar.classList.add('hidden'); spectatorBottomBar.classList.remove('flex');
        rightControlsAside.classList.remove('hidden'); tableRoot.classList.remove('spectator-active');
      }
    }

    function renderPlayersSidebar() {
      playersBar.innerHTML = '';
      if (state.players.length === 0) return;
      const totalSec = Math.max(1, Number(state.turnSeconds || TURN_SECONDS));
      const ratio = Math.max(0, Math.min(1, state.timeLeft / totalSec));
      const pct = ratio * 100;
      const dashOffset = -(100 - pct);
      const timerArcPath = 'M 12.91 51.09 A 27 27 0 1 1 51.09 51.09';
      const ringColor = state.timeLeft <= 8 ? '#fb3b63' : state.timeLeft <= 15 ? '#facc15' : '#4ade80';
      const ringGlow = state.timeLeft <= 8 ? 'rgba(251,59,99,0.75)' : state.timeLeft <= 15 ? 'rgba(250,204,21,0.65)' : 'rgba(74,222,128,0.65)';
      const isTopStrip = layoutMode === 'compact-portrait', isShortLandscape = layoutMode === 'compact-landscape';
      const redealActive = Boolean(state.redealInfo && state.redealInfo.active);

      const miniCardsSvg = `<svg class="w-3.5 h-3.5 shrink-0 text-blue-200/90" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="4" y="4" width="10" height="15" rx="2"/><circle cx="9" cy="9.5" r="2"/><path d="M14 6.5l4.5 1.2a1.8 1.8 0 0 1 1.3 2.2l-2.6 10.2a1.8 1.8 0 0 1-2.2 1.3L12 20.6"/></svg>`;
      const starBadgeHtml = (playerObj, sizeCls = 'w-9 h-9 lg:w-11 lg:h-11', textCls = 'text-sm lg:text-base', aiTextCls = 'text-xs lg:text-sm', posCls = '-top-2 -right-2.5') => {
        const isAI = Boolean(playerObj && playerObj.isAI);
        const label = playerObj && playerObj.level ? String(playerObj.level) : (isAI ? '1' : '');
        if (!label) return '';
        const usedTextCls = isAI ? aiTextCls : textCls;
        const textColorCls = 'text-amber-300';
        return `
          <div class="absolute ${posCls} ${sizeCls} flex items-center justify-center pointer-events-none drop-shadow-[0_2px_4px_rgba(0,0,0,0.85)] z-20" title="${isAI ? `AI · 레벨 ${label}` : `레벨 ${label}`}">
            <svg class="w-full h-full" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 2.2l2.9 6.1 6.7.9-4.9 4.7 1.2 6.7L12 17.4l-5.9 3.2 1.2-6.7-4.9-4.7 6.7-.9L12 2.2z" fill="rgba(51,84,138,0.88)" stroke="rgba(219,234,254,0.92)" stroke-width="1.5" stroke-linejoin="round"/>
            </svg>
            <span class="absolute inset-0 flex items-center justify-center ${usedTextCls} font-black ${textColorCls} leading-none pt-0.5" style="text-shadow:0 1px 2px rgba(0,0,0,0.9)">${label}</span>
          </div>
        `;
      };

      state.players.forEach((p, idx) => {
        const isCurr = idx === state.currentPlayerIndex && state.phase === 'playing' && !redealActive;
        const isMe = idx === state.myPlayerIndex, isSpectatorViewing = state.isSpectator && idx === state.spectatorViewingIdx;
        const count = isMe ? getMyRackTiles().length : (typeof p.tileCount === 'number' ? p.tileCount : 0);
        const av = AVATAR_STYLES[idx % AVATAR_STYLES.length], isAITakeover = Boolean(p.hasLeft || p.aiTakeover);
        const avatarImgHtml = p.avatarId
          ? `<img src="/images/avatars/${escapeHtml(p.avatarId)}.png" alt="${escapeHtml(p.name)}" draggable="false" class="w-full h-full object-cover rounded-full ${isCurr ? 'opacity-45' : ''}" />`
          : `<span class="${isCurr ? 'opacity-35' : ''}">${p.isAI ? av.emoji : (isAITakeover ? '🤖' : '🧑')}</span>`;
        const seat = document.createElement('div');
        if (state.isSpectator) { seat.title = `${p.name}님의 패 보기`; seat.addEventListener('click', () => { state.spectatorViewingIdx = idx; renderPlayersSidebar(); renderPoolAndStatus(); renderRack(); }); }

        if (isTopStrip) {
          seat.className = `flex items-center gap-1.5 px-1.5 py-1 rounded-xl border backdrop-blur-sm transition ${isCurr ? 'bg-emerald-950/80 border-emerald-400 shadow-[0_0_12px_rgba(74,222,128,0.45)]' : isSpectatorViewing ? 'bg-sky-950/90 border-sky-400' : 'bg-slate-950/65 border-blue-400/35'} ${state.isSpectator ? 'cursor-pointer active:scale-95' : ''} min-w-0 flex-1 max-w-[140px] justify-center`;
          seat.innerHTML = `
            <div class="relative w-10 h-10 rounded-full ${p.avatarId ? 'p-[1px]' : 'p-[2px]'} avatar-ring shrink-0 ${isCurr ? 'active-turn' : ''}">
              <div class="w-full h-full rounded-full bg-gradient-to-b ${av.bg} flex items-center justify-center text-sm shadow-inner relative overflow-hidden">
                ${avatarImgHtml}
                ${isCurr ? `<span id="activeAvatarTimer" class="absolute inset-0 flex items-center justify-center text-xs font-black text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]">${Math.max(0, state.timeLeft)}</span>` : ''}
              </div>
              ${isCurr ? `<svg class="absolute -inset-1 w-[calc(100%+8px)] h-[calc(100%+8px)] pointer-events-none" viewBox="0 0 64 64"><path d="${timerArcPath}" fill="none" stroke="rgba(15,23,42,0.55)" stroke-width="6" stroke-linecap="round" /><path id="activeAvatarRing" d="${timerArcPath}" pathLength="100" fill="none" stroke="${ringColor}" stroke-width="5.5" stroke-linecap="round" stroke-dasharray="100 100" stroke-dashoffset="${dashOffset}" style="filter:drop-shadow(0 0 4px ${ringGlow})" /></svg>` : ''}
              ${starBadgeHtml(p, 'w-6 h-6', 'text-[10px]', 'text-[8px]', '-top-1.5 -right-1.5')}
              ${p.hasMelded ? '<span class="absolute -top-1 -left-1 px-1 h-3.5 rounded-full bg-amber-400 border border-white text-[7px] font-black text-slate-950 flex items-center justify-center shadow leading-none whitespace-nowrap" title="30점 첫 등록 완료">등록</span>' : ''}
            </div>
            <div class="min-w-0 leading-tight">
              <div class="flex items-center gap-0.5"><span class="text-[11px] font-extrabold text-white truncate max-w-[54px]">${escapeHtml(p.name)}</span></div>
              <div class="flex items-center gap-0.5 text-[11px] font-black text-white">${miniCardsSvg}<span>${count}</span>${!p.connected && !p.isAI && !isAITakeover ? ' ⚠' : ''}</div>
            </div>
          `;
        } else {
          const isVeryShort = isShortLandscape && window.innerHeight < 340;
          const avatarSizeCls = isVeryShort
            ? 'w-10 h-10 text-base'
            : isShortLandscape
              ? 'w-12 h-12 text-lg'
              : 'w-[68px] h-[68px] lg:w-[82px] lg:h-[82px] text-2xl lg:text-3xl';
          const timerTextCls = isShortLandscape ? 'text-base' : 'text-xl lg:text-3xl';
          const badgePadCls = isShortLandscape ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px] lg:text-xs';
          const nameTextCls = isShortLandscape ? 'truncate max-w-[48px]' : 'truncate max-w-[80px] lg:max-w-[96px] text-[16px] lg:text-[18px] leading-tight';
          const countWrapCls = isShortLandscape ? '' : 'text-[16px] lg:text-[18px] leading-tight';
          const seatCardsSvg = isShortLandscape
            ? miniCardsSvg
            : `<svg class="w-4 h-4 lg:w-[18px] lg:h-[18px] shrink-0 text-blue-200/90" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="4" y="4" width="10" height="15" rx="2"/><circle cx="9" cy="9.5" r="2"/><path d="M14 6.5l4.5 1.2a1.8 1.8 0 0 1 1.3 2.2l-2.6 10.2a1.8 1.8 0 0 1-2.2 1.3L12 20.6"/></svg>`;
          const starSize = isShortLandscape ? 'w-7 h-7' : 'w-9 h-9 lg:w-11 lg:h-11';
          const starText = isShortLandscape ? 'text-xs' : 'text-sm lg:text-base';
          const starAiText = isShortLandscape ? 'text-[9px]' : 'text-[11px] lg:text-xs';
          seat.className = `flex flex-col items-center transition-transform ${state.isSpectator ? 'cursor-pointer hover:scale-105 active:scale-95' : ''}`;
          seat.innerHTML = `
            <div class="relative ${avatarSizeCls} rounded-full ${p.avatarId ? 'p-[1.5px]' : 'p-[3px]'} avatar-ring ${isCurr ? 'active-turn' : ''} ${isSpectatorViewing ? 'ring-2 ring-sky-300 shadow-[0_0_16px_rgba(56,189,248,0.85)]' : ''}">
              <div class="w-full h-full rounded-full bg-gradient-to-b ${av.bg} flex items-center justify-center shadow-inner relative overflow-hidden">
                ${avatarImgHtml}
                ${isCurr ? `<span id="activeAvatarTimer" class="absolute inset-0 flex items-center justify-center ${timerTextCls} font-black text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]">${Math.max(0, state.timeLeft)}</span>` : ''}
              </div>
              ${isCurr ? `<svg class="absolute -inset-1.5 w-[calc(100%+12px)] h-[calc(100%+12px)] pointer-events-none" viewBox="0 0 64 64"><path d="${timerArcPath}" fill="none" stroke="rgba(15,23,42,0.55)" stroke-width="6.5" stroke-linecap="round" /><path id="activeAvatarRing" d="${timerArcPath}" pathLength="100" fill="none" stroke="${ringColor}" stroke-width="5.5" stroke-linecap="round" stroke-dasharray="100 100" stroke-dashoffset="${dashOffset}" style="filter:drop-shadow(0 0 5px ${ringGlow})" /></svg>` : ''}
              ${starBadgeHtml(p, starSize, starText, starAiText, '-top-2 -right-2.5')}
              ${p.hasMelded ? '<span class="absolute -top-1 -left-1.5 px-1 h-4 rounded-full bg-amber-400 border border-white text-[8px] font-black text-slate-950 flex items-center justify-center shadow leading-none whitespace-nowrap z-20" title="30점 첫 등록 완료">등록</span>' : ''}
              ${isSpectatorViewing ? '<span class="absolute -bottom-1 -left-1 px-1 rounded-full bg-sky-400 border border-white text-[8px] font-black text-slate-950 shadow z-20">👀 열람</span>' : ''}
              ${isAITakeover ? '<span class="absolute -bottom-1 -right-1 px-1 rounded bg-sky-600 text-[8px] font-black text-white shadow z-20">🤖 대리</span>' : (!p.connected && !p.isAI ? '<span class="absolute -bottom-1 -right-1 px-1 rounded bg-rose-600 text-[8px] font-black text-white shadow z-20">오프라인</span>' : '')}
            </div>
            <div class="-mt-1.5 relative z-10 ${badgePadCls} rounded-md ${isSpectatorViewing ? 'bg-sky-950/95 border-sky-400' : 'bg-slate-950/85 border-blue-400/35'} border font-extrabold text-blue-100 flex items-center justify-between gap-1.5 max-w-full shadow">
              <span class="${nameTextCls}">${escapeHtml(p.name)}</span>
              <span class="flex items-center gap-0.5 text-white font-black tabular-nums shrink-0 ${countWrapCls}">${seatCardsSvg}<span>${count}</span></span>
            </div>
          `;
        }
        playersBar.appendChild(seat);
      });
    }

    function updateTimerDisplay() {
      const t = Math.max(0, state.timeLeft);
      const totalSec = Math.max(1, Number(state.turnSeconds || TURN_SECONDS));
      const timerEl = document.getElementById('activeAvatarTimer'), ringEl = document.getElementById('activeAvatarRing');
      if (timerEl) timerEl.textContent = String(t);
      if (ringEl) {
        const ratio = Math.max(0, Math.min(1, t / totalSec));
        const pct = ratio * 100;
        const ringColor = t <= 8 ? '#fb3b63' : t <= 15 ? '#facc15' : '#4ade80';
        const ringGlow = t <= 8 ? 'rgba(251,59,99,0.75)' : t <= 15 ? 'rgba(250,204,21,0.65)' : 'rgba(74,222,128,0.65)';
        ringEl.style.strokeDasharray = '100 100';
        ringEl.style.strokeDashoffset = String(-(100 - pct));
        ringEl.style.stroke = ringColor;
        ringEl.style.filter = `drop-shadow(0 0 5px ${ringGlow})`;
      }
    }

    function renderPoolAndStatus() {
      poolCountBadge.textContent = String(state.poolCount); spectatorPoolCount.textContent = String(state.poolCount);
      if (state.code) { roomCodeBadgeWrap.classList.remove('hidden'); roomCodeBadgeWrap.classList.add('flex'); hudRoomCode.textContent = state.code; }
      else { roomCodeBadgeWrap.classList.add('hidden'); roomCodeBadgeWrap.classList.remove('flex'); }

      if (state.phase === 'playing' || state.phase === 'gameover') {
        if (state.gameMode === 'tournament') {
          if (state.rotationInfo) {
            rotationBadge.textContent = state.rotationInfo.cycle > 1
              ? `🏆 토너먼트 ${state.rotationInfo.cycle}회차 ${state.rotationInfo.gameInCycle}/4세트`
              : `🏆 토너먼트 ${state.rotationInfo.gameInCycle}/4세트`;
          } else {
            rotationBadge.textContent = `🏆 토너먼트 ${state.currentSetNumber || 1}세트`;
          }
        } else {
          rotationBadge.textContent = `🎲 ${state.currentSetNumber || 1}세트`;
        }
        rotationBadge.classList.remove('hidden');
      } else {
        rotationBadge.classList.add('hidden');
      }

      if (state.spectatorCount > 0 && (state.phase === 'playing' || state.phase === 'gameover')) { spectatorCountBadge.textContent = `👀 ${state.spectatorCount}`; spectatorCountBadge.classList.remove('hidden'); }
      else spectatorCountBadge.classList.add('hidden');

      const curr = state.players[state.currentPlayerIndex], me = state.players[state.myPlayerIndex], evalRes = state.evalState;
      if (state.isReplayMode) {
        const curFrame = replayPlayer.frames[replayPlayer.frameIdx];
        const viewed = state.players[state.spectatorViewingIdx] || state.players[0];
        turnStatusText.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-amber-400 ${replayPlayer.playing ? 'animate-pulse' : ''}"></span><span>🎬 리플레이 — ${escapeHtml(curFrame ? (curFrame.msg || '') : '')}</span>`;
        spectatorStatusInfo.textContent = viewed ? `${viewed.name}님의 패 (${typeof viewed.tileCount === 'number' ? viewed.tileCount : 0}장)` : '리플레이 관전 중';
      } else if (state.redealInfo && state.redealInfo.active) {
        turnStatusText.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span><span>초기 패 중복 확인 중...</span>`;
        if (state.isSpectator) spectatorStatusInfo.textContent = '초기 패 중복 재분배 여부를 확인 중입니다';
      } else if (curr) {
        if (state.isSpectator) {
          const viewed = state.players[state.spectatorViewingIdx] || state.players[0];
          turnStatusText.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-sky-400 animate-pulse"></span><span>관전 중 — ${escapeHtml(curr.name)}님의 차례</span>`;
          spectatorStatusInfo.textContent = viewed ? `${viewed.name}님의 패 (${typeof viewed.tileCount === 'number' ? viewed.tileCount : 0}장) · 차례: ${curr.name}` : `${curr.name}님의 차례 (${Math.max(0, state.timeLeft)}초)`;
        } else if (isMyTurn()) turnStatusText.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span><span>내 차례 — ${escapeHtml(evalRes ? evalRes.reason : '')}</span>`;
        else turnStatusText.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-sky-400 animate-ping"></span><span>${escapeHtml(curr.name)}님의 차례...</span>`;
      } else if (state.isSpectator) spectatorStatusInfo.textContent = '경기를 관전 중입니다';

      if (state.isSpectator && spectatorPlayerTabs) {
        spectatorPlayerTabs.innerHTML = '';
        state.players.forEach((p, idx) => {
          const active = idx === state.spectatorViewingIdx, tab = document.createElement('button');
          tab.type = 'button';
          tab.className = active ? 'px-2 py-0.5 rounded-full bg-sky-400 text-slate-950 text-[10px] font-black shadow transition' : 'px-2 py-0.5 rounded-full bg-slate-900/80 hover:bg-slate-800 border border-sky-400/35 text-sky-200 text-[10px] font-bold transition';
          tab.textContent = `${idx + 1}.${p.name}`;
          tab.addEventListener('click', () => { state.spectatorViewingIdx = idx; renderPlayersSidebar(); renderPoolAndStatus(); renderRack(); });
          spectatorPlayerTabs.appendChild(tab);
        });
      }

      if (!state.isSpectator) {
        if (me && me.hasMelded) {
          meldStatusBadge.textContent = '30점 등록 ✓';
          meldStatusBadge.className = 'px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full bg-emerald-950/70 border border-emerald-400/60 text-emerald-200 text-[10px] sm:text-[11px] font-bold backdrop-blur-sm';
        } else {
          const pts = isMyTurn() && evalRes ? evalRes.meldPoints : 0;
          meldStatusBadge.textContent = pts >= 30 ? `첫 등록 가능 (${pts}점)` : `첫 등록: ${pts} / 30점`;
          meldStatusBadge.className = pts >= 30
            ? 'px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full bg-emerald-950/75 border border-emerald-400 text-emerald-200 text-[10px] sm:text-[11px] font-bold backdrop-blur-sm'
            : 'px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full bg-slate-950/60 border border-amber-400/50 text-amber-200 text-[10px] sm:text-[11px] font-bold backdrop-blur-sm';
        }
      }

      if (state.finalRoundTurnsLeft !== null && state.phase === 'playing') {
        finalRoundBadge.classList.remove('hidden');
        finalRoundBadge.textContent = state.finalRoundTurnsLeft === 1 && state.finalRoundTriggerName ? `🔥 마지막 (${state.finalRoundTriggerName}님 종료 시 정산)` : `🔥 마지막 라운드 (${state.finalRoundTurnsLeft}턴)`;
      } else finalRoundBadge.classList.add('hidden');
    }

    function syncSelectionVisuals() {
      const draggingIds = interact.isDragging ? new Set(interact.selectedTiles.map((t) => t.id)) : new Set();
      const liftedIds = lifted.active ? new Set(lifted.tiles.map((t) => t.id)) : new Set();
      const holdPreviewIds = (!interact.isDragging && interact.active && interact.holdStage >= 1) ? new Set(interact.selectedTiles.map((t) => t.id)) : new Set();
      const isFullHold = interact.holdStage >= interact.fullGroupTiles.length && interact.fullGroupTiles.length > 1;
      document.querySelectorAll('#boardGrid .rk-tile, #woodRack .rk-tile').forEach((el) => {
        const id = Number(el.dataset.tileId);
        el.classList.toggle('dragging-source', draggingIds.has(id));
        el.classList.toggle('lifted-selected', liftedIds.has(id));
        el.classList.toggle('hold-preview-selected', holdPreviewIds.has(id) && !isFullHold);
        el.classList.toggle('hold-preview-full', holdPreviewIds.has(id) && isFullHold);
      });
    }

    function renderBoard(justSnappedIds = new Set()) {
      boardGrid.innerHTML = '';
      const groups = getBoardGroups(state.board);
      for (const g of groups) {
        if (g.row < state.viewRowStart || g.row >= state.viewRowStart + state.viewRows) continue;
        const visStart = Math.max(state.viewColStart, g.startCol), visEnd = Math.min(state.viewColStart + state.viewCols - 1, g.endCol);
        if (visEnd < visStart) continue;
        const frame = document.createElement('div');
        frame.className = `group-frame ${g.valid ? 'valid' : 'invalid'}`;
        frame.style.left = `${(visStart - state.viewColStart) * state.cellW - 2}px`;
        frame.style.top = `${(g.row - state.viewRowStart) * state.rowStep - 2}px`;
        frame.style.width = `${(visEnd - visStart + 1) * state.cellW + 4}px`;
        frame.style.height = `${state.cellH + 4}px`;
        boardGrid.appendChild(frame);
      }

      const tileW = Math.max(11, state.cellW - 2), tileH = Math.max(16, state.cellH - 2);
      for (let r = state.viewRowStart; r < state.viewRowStart + state.viewRows; r++) {
        for (let c = state.viewColStart; c < state.viewColStart + state.viewCols; c++) {
          const tile = state.board[r]?.[c]; if (!tile) continue;
          let extra = '';
          if (state.playedFromRackIds.has(tile.id)) extra += ' from-rack-this-turn';
          if (state.newlyHighlightedAIIds.has(tile.id)) extra += ' ai-highlight ai-placed-turn';
          else if (state.recentAITileIds.has(tile.id)) extra += ' ai-placed-turn';
          if (justSnappedIds.has(tile.id)) extra += ' snap-pop';

          const el = buildTileElement(tile, tileW, tileH, extra);
          el.style.position = 'absolute'; el.style.left = `${(c - state.viewColStart) * state.cellW + 1}px`; el.style.top = `${(r - state.viewRowStart) * state.rowStep + 1}px`; el.style.zIndex = '10';
          if (state.isSpectator) el.style.cursor = 'default';
          el.addEventListener('pointerdown', (e) => onTilePointerDown(e, 'board', tile, { row: r, col: c }, el));
          el.addEventListener('mousedown', (e) => { if (e.button === 0) e.preventDefault(); });
          el.addEventListener('dragstart', (e) => e.preventDefault());
          el.addEventListener('contextmenu', (e) => e.preventDefault());
          boardGrid.appendChild(el);
        }
      }
      syncSelectionVisuals();
    }

    function renderRack() {
      rackRow0.innerHTML = ''; rackRow1.innerHTML = '';
      if (state.phase === 'lobby' || state.phase === 'waiting') return;
      let displayRack;
      if (state.isSpectator) {
        const viewedPlayer = state.players[state.spectatorViewingIdx] || state.players[0];
        const rawRack = viewedPlayer && Array.isArray(viewedPlayer.rack) ? viewedPlayer.rack : [];
        const targetLen = Math.max(20, Math.max(10, Math.ceil(rawRack.filter(Boolean).length / 2) + 2) * 2);
        displayRack = [...rawRack]; while (displayRack.length < targetLen) displayRack.push(null); if (displayRack.length % 2 !== 0) displayRack.push(null);
      } else { ensureMyRackCapacity(); displayRack = state.myRack; }

      const rowSize = Math.floor(displayRack.length / 2), wrapRect = rackWrap.getBoundingClientRect();
      const fallbackReserve = layoutMode === 'compact-portrait' ? (state.isSpectator ? 12 : 66) : layoutMode === 'compact-landscape' ? (state.isSpectator ? 84 : 150) : (state.isSpectator ? 116 : 206);
      const availRackW = wrapRect.width > 80 ? wrapRect.width : Math.max(180, window.innerWidth - fallbackReserve);
      const usableW = Math.max(140, availRackW - (layoutMode === 'desktop' ? 22 : 12) - rowSize * 2);
      const hRatio = layoutMode === 'compact-portrait' ? 0.08 : layoutMode === 'compact-landscape' ? 0.13 : 0.12;
      const maxTileHCap = layoutMode === 'compact-landscape' ? 64 : layoutMode === 'compact-portrait' ? 68 : 74;
      const maxTileH = Math.max(30, Math.min(maxTileHCap, Math.floor(window.innerHeight * hRatio)));
      const tileW = Math.max(17, Math.min(56, Math.floor(usableW / rowSize), Math.floor(maxTileH / 1.38))), tileH = Math.round(tileW * 1.38);

      for (let i = 0; i < displayRack.length; i++) {
        const slot = document.createElement('div'); slot.className = 'rack-slot shrink-0';
        slot.style.width = `${tileW + 1}px`; slot.style.height = `${tileH + 1}px`; slot.dataset.rackIdx = String(i);
        const tile = displayRack[i];
        if (tile) {
          const el = buildTileElement(tile, tileW, tileH, hiddenAnimatingTileIds.has(tile.id) ? 'deal-waiting' : '');
          if (state.isSpectator) el.style.cursor = 'default';
          else {
            const handleDown = (e) => { if (state.phase === 'playing' && !state.isSpectator) onTilePointerDown(e, 'rack', tile, { idx: i }, el); };
            el.addEventListener('pointerdown', handleDown); el.addEventListener('mousedown', (e) => { if (e.button === 0) e.preventDefault(); });
            el.addEventListener('dragstart', (e) => e.preventDefault()); el.addEventListener('contextmenu', (e) => e.preventDefault());
            slot.addEventListener('pointerdown', (e) => { if (e.target === slot) handleDown(e); }); slot.addEventListener('contextmenu', (e) => e.preventDefault());
          }
          slot.appendChild(el);
        }
        if (i < rowSize) rackRow0.appendChild(slot); else rackRow1.appendChild(slot);
      }
      syncSelectionVisuals();
    }

    function updateControls() {
      const myTurn = isMyTurn(), evalRes = state.evalState;
      btnSortRun.disabled = state.phase !== 'playing' || state.isSpectator;
      btnSortGroup.disabled = state.phase !== 'playing' || state.isSpectator;
      const btnResetTurn = document.getElementById('btnResetTurn');
      const showReset = Boolean(myTurn && !state.isSpectator && state.hasBoardChanged);
      if (btnResetTurn) {
        btnResetTurn.classList.toggle('hidden', !showReset);
        btnResetTurn.disabled = !showReset;
      }
      const poolRow = document.getElementById('btnEndTurnPoolRow');
      btnEndTurn.disabled = !myTurn || state.isSpectator;
      btnEndTurn.classList.remove('ready-confirm', 'invalid-state', 'has-undo-above');
      if (showReset) btnEndTurn.classList.add('has-undo-above');
      if (!myTurn) {
        btnEndTurnSymbol.textContent = '…';
        btnEndTurnSymbol.className = 'text-4xl sm:text-5xl font-black text-blue-200/60 leading-none mt-2 sm:mt-3';
        btnEndTurnLabel.textContent = '대기';
        btnEndTurnLabel.classList.remove('hidden');
        if (poolRow) { poolRow.classList.remove('hidden'); poolRow.style.display = ''; }
      } else if (evalRes && evalRes.playedCount === 0 && evalRes.allValid) {
        btnEndTurnSymbol.textContent = '+';
        btnEndTurnSymbol.className = 'text-6xl sm:text-7xl font-normal text-amber-300 leading-none mt-1 sm:mt-1.5';
        if (poolRow) { poolRow.classList.remove('hidden'); poolRow.style.display = ''; }
        if (state.poolCount > 0) {
          btnEndTurnLabel.textContent = '';
          btnEndTurnLabel.classList.add('hidden');
        } else {
          btnEndTurnLabel.textContent = '패스';
          btnEndTurnLabel.classList.remove('hidden');
        }
      } else if (evalRes && evalRes.canConfirm) {
        btnEndTurn.classList.add('ready-confirm');
        btnEndTurnSymbol.textContent = '✓';
        btnEndTurnSymbol.className = 'text-4xl sm:text-5xl font-black text-emerald-300 leading-none';
        btnEndTurnLabel.textContent = '';
        btnEndTurnLabel.classList.add('hidden');
        if (poolRow) { poolRow.classList.remove('hidden'); poolRow.style.display = ''; }
      } else {
        btnEndTurn.classList.add('invalid-state');
        btnEndTurnSymbol.textContent = '!';
        btnEndTurnSymbol.className = 'text-4xl sm:text-5xl font-black text-white leading-none';
        btnEndTurnLabel.textContent = '확인';
        btnEndTurnLabel.classList.remove('hidden');
        if (poolRow) { poolRow.classList.add('hidden'); poolRow.style.display = 'none'; }
      }
      if (lifted.active && !state.isSpectator) { liftedBanner.classList.remove('hidden'); liftedBannerText.textContent = `${lifted.tiles.length}개 선택됨 — 보드로 드래그해 놓으세요`; }
      else liftedBanner.classList.add('hidden');
    }

    function updateMagnetGhost(st) {
      if (!interact.isDragging || !st || (st.type !== 'board' && st.type !== 'board-split' && st.type !== 'board-group-insert' && st.type !== 'board-group-reorder' && st.type !== 'board-compact' && st.type !== 'board-blocked')) { magnetGhost.style.display = 'none'; return; }
      const gridRect = boardGrid.getBoundingClientRect(), vpRect = boardViewport.getBoundingClientRect();
      const offsetX = gridRect.left - vpRect.left, offsetY = gridRect.top - vpRect.top;
      magnetGhost.style.display = '';
      if (st.type === 'board-group-reorder') {
        magnetGhost.className = 'magnet-ghost snapped-valid flex items-center justify-center';
        magnetGhost.style.left = `${offsetX + (st.col - state.viewColStart) * state.cellW + 1}px`; magnetGhost.style.top = `${offsetY + (st.row - state.viewRowStart) * state.rowStep + 1}px`;
        magnetGhost.style.width = `${state.cellW - 2}px`; magnetGhost.style.height = `${state.cellH - 2}px`;
        magnetGhost.innerHTML = st.isNoOp ? '' : '<span class="px-1 py-0.5 rounded bg-emerald-950/90 text-emerald-200 text-[9px] font-black shadow whitespace-nowrap">⇄ 순서</span>';
      } else if (st.type === 'board-group-insert') {
        magnetGhost.className = 'magnet-ghost snapped-valid flex items-center justify-center';
        magnetGhost.style.left = `${offsetX + (st.groupStart - state.viewColStart) * state.cellW + 1}px`; magnetGhost.style.top = `${offsetY + (st.row - state.viewRowStart) * state.rowStep + 1}px`;
        magnetGhost.style.width = `${(st.groupEnd - st.groupStart + 1) * state.cellW - 2}px`; magnetGhost.style.height = `${state.cellH - 2}px`;
        magnetGhost.innerHTML = '<span class="px-1.5 py-0.5 rounded bg-emerald-950/90 text-emerald-200 text-[10px] font-black shadow whitespace-nowrap">+ 끼워넣기</span>';
      } else if (st.type === 'board-split') {
        magnetGhost.className = 'magnet-ghost snapped-valid flex items-center justify-center';
        magnetGhost.style.left = `${offsetX + (st.groupStart - state.viewColStart) * state.cellW + 1}px`; magnetGhost.style.top = `${offsetY + (st.row - state.viewRowStart) * state.rowStep + 1}px`;
        magnetGhost.style.width = `${(st.groupEnd - st.groupStart + 1) * state.cellW - 2}px`; magnetGhost.style.height = `${state.cellH - 2}px`;
        magnetGhost.innerHTML = '<span class="px-1.5 py-0.5 rounded bg-emerald-950/90 text-emerald-200 text-[10px] font-black shadow">✂ 자동 분리</span>';
      } else if (st.type === 'board-compact') {
        magnetGhost.className = 'magnet-ghost snapped-magnet flex items-center justify-center';
        magnetGhost.style.left = `${offsetX + (st.col - state.viewColStart) * state.cellW + 1}px`; magnetGhost.style.top = `${offsetY + (st.row - state.viewRowStart) * state.rowStep + 1}px`;
        magnetGhost.style.width = `${interact.selectedTiles.length * state.cellW - 2}px`; magnetGhost.style.height = `${state.cellH - 2}px`;
        magnetGhost.innerHTML = '<span class="px-1 py-0.5 rounded bg-sky-950/90 text-sky-200 text-[9px] font-black shadow whitespace-nowrap">✨ 자리 자동 확보</span>';
      } else if (st.type === 'board-blocked') {
        magnetGhost.className = 'magnet-ghost snapped-blocked flex items-center justify-center';
        magnetGhost.style.left = `${offsetX + (st.col - state.viewColStart) * state.cellW + 1}px`; magnetGhost.style.top = `${offsetY + (st.row - state.viewRowStart) * state.rowStep + 1}px`;
        magnetGhost.style.width = `${interact.selectedTiles.length * state.cellW - 2}px`; magnetGhost.style.height = `${state.cellH - 2}px`;
        magnetGhost.innerHTML = '<span class="px-1 py-0.5 rounded bg-rose-950/90 text-rose-100 text-[9px] font-black shadow whitespace-nowrap">✕ 붙이기 불가</span>';
      } else {
        const hasShift = Boolean(st.pushedHorizontally || st.movedAdjRow);
        magnetGhost.className = 'magnet-ghost ' + (st.movedAdjRow ? 'snapped-magnet' : st.pushedHorizontally ? 'snapped-valid' : st.isMagnet ? (st.isValidMerge ? 'snapped-valid' : 'snapped-magnet') : 'snapped-free') + (hasShift ? ' flex items-center justify-center' : '');
        magnetGhost.style.left = `${offsetX + (st.col - state.viewColStart) * state.cellW + 1}px`; magnetGhost.style.top = `${offsetY + (st.row - state.viewRowStart) * state.rowStep + 1}px`;
        magnetGhost.style.width = `${interact.selectedTiles.length * state.cellW - 2}px`; magnetGhost.style.height = `${state.cellH - 2}px`;
        magnetGhost.innerHTML = st.movedAdjRow ? `<span class="px-1 py-0.5 rounded bg-sky-950/90 text-sky-200 text-[9px] font-black shadow whitespace-nowrap">${st.adjDir === 'up' ? '↑ 윗줄 배치' : '↓ 아랫줄 배치'}</span>` : st.pushedHorizontally ? '<span class="px-1 py-0.5 rounded bg-emerald-950/90 text-emerald-200 text-[9px] font-black shadow whitespace-nowrap">⇄ 좌우 공간 확보</span>' : '';
      }
    }

    function renderRemoteDragGhost(payload) {
      if (!payload || !payload.active || !Array.isArray(payload.tiles) || payload.tiles.length === 0) { remoteDragGhost.style.display = 'none'; remoteDragGhost.innerHTML = ''; return; }
      const gridRect = boardGrid.getBoundingClientRect(), vpRect = boardViewport.getBoundingClientRect();
      const tileW = Math.max(12, state.cellW - 2), tileH = Math.max(17, state.cellH - 2);
      remoteDragGhost.style.display = 'flex';
      remoteDragGhost.style.left = `${(gridRect.left - vpRect.left) + (payload.col - state.viewColStart) * state.cellW}px`;
      remoteDragGhost.style.top = `${(gridRect.top - vpRect.top) + (payload.row - state.viewRowStart) * state.rowStep - 18}px`;
      remoteDragGhost.innerHTML = '';
      const badge = document.createElement('div'); badge.className = 'mb-0.5 px-1.5 py-0.5 rounded bg-sky-950/90 border border-sky-400/70 text-[9px] font-extrabold text-sky-200 shadow whitespace-nowrap';
      badge.textContent = `${payload.playerName || '상대'} 이동 중`; remoteDragGhost.appendChild(badge);
      const rowWrap = document.createElement('div'); rowWrap.className = 'flex gap-0.5 opacity-85';
      for (const t of payload.tiles) rowWrap.appendChild(buildTileElement(t, tileW, tileH, 'from-rack-this-turn'));
      remoteDragGhost.appendChild(rowWrap);
    }

    function emitDragPreviewThrottled(st) {
      if (!socket || !isMyTurn()) return;
      const now = performance.now(); if (now - lastPreviewEmitAt < 75) return; lastPreviewEmitAt = now;
      if (st && (st.type === 'board' || st.type === 'board-split' || st.type === 'board-group-insert' || st.type === 'board-group-reorder' || st.type === 'board-compact')) socket.emit('game:dragPreview', { active: true, row: st.row, col: st.col, tiles: interact.selectedTiles });
      else socket.emit('game:dragPreview', { active: false });
    }

    // ==================== STABLE POINTER INTERACTION ====================
    function clearLifted() { if (!lifted.active) return; lifted.active = false; lifted.tiles = []; lifted.originType = null; updateControls(); syncSelectionVisuals(); }
    function releaseActiveCapture() {
      if (interact.captureEl && interact.pointerId !== null) { try { if (interact.captureEl.hasPointerCapture?.(interact.pointerId)) interact.captureEl.releasePointerCapture(interact.pointerId); } catch (_err) {} }
      interact.captureEl = null;
    }
    function isMatchingPointer(e) { return interact.pointerType === 'mouse' ? (e.pointerType === 'mouse' || e.type === 'mouseup') : (e.pointerId === interact.pointerId); }

    function forceResetInteraction() {
      window.removeEventListener('pointermove', onGlobalPointerMove); window.removeEventListener('pointerup', onGlobalPointerUp);
      window.removeEventListener('pointercancel', onGlobalPointerCancel); window.removeEventListener('mouseup', onMouseUpFallback);
      releaseActiveCapture(); cancelHoldLoop(); dragLayer.style.display = 'none'; magnetGhost.style.display = 'none'; highlightRackHover(null);
      if (socket && isMyTurn()) socket.emit('game:dragPreview', { active: false });
      interact.active = false; interact.pointerId = null; interact.isDragging = false; interact.draggingExistingLifted = false; interact.holdStage = 0; interact.snapTarget = null;
      syncSelectionVisuals(); flushPendingServerState();
    }

    function onTilePointerDown(e, originType, tile, pos, captureTarget = null) {
      if (state.isSpectator || (e.pointerType === 'mouse' && e.button !== 0) || state.phase !== 'playing' || (originType === 'board' && !isMyTurn())) return;
      if (interact.active) { if (e.pointerType === 'mouse' || interact.pointerType === 'mouse') forceResetInteraction(); else return; }
      e.preventDefault(); e.stopPropagation(); ensureAudio();

      const alreadyInLifted = lifted.active && lifted.tiles.some((t) => t.id === tile.id);
      if (lifted.active && !alreadyInLifted) { lifted.active = false; lifted.tiles = []; lifted.originType = null; updateControls(); }

      interact.active = true; interact.pointerId = e.pointerId; interact.pointerType = e.pointerType || 'mouse';
      interact.captureEl = captureTarget || e.currentTarget || null; interact.originType = originType;
      interact.anchorTile = tile; interact.anchorPos = pos; interact.draggingExistingLifted = alreadyInLifted;
      interact.startX = e.clientX; interact.startY = e.clientY; interact.dragOriginX = e.clientX; interact.dragOriginY = e.clientY;
      interact.currX = e.clientX; interact.currY = e.clientY; interact.dragLiftY = e.pointerType === 'touch' ? 36 : 8;
      interact.holdStart = performance.now(); interact.isDragging = false; interact.snapTarget = null;
      if (e.pointerType !== 'mouse' && interact.captureEl?.setPointerCapture) { try { interact.captureEl.setPointerCapture(e.pointerId); } catch (_err) {} }

      if (alreadyInLifted) { interact.fullGroupTiles = lifted.tiles.map((t) => ({ tile: t })); interact.selectedTiles = [...lifted.tiles]; interact.holdStage = 0; syncSelectionVisuals(); }
      else {
        const rawGroup = originType === 'board' ? getBoardContiguousGroup(pos.row, pos.col) : getRackRowContiguousItems(pos.idx);
        const anchorIdx = rawGroup.findIndex((item) => item.tile.id === tile.id);
        const forwardGroup = anchorIdx >= 0 ? getCompatibleForwardChain(rawGroup, anchorIdx) : [{ tile }];
        const canHoldExpand = forwardGroup.length >= 2;
        interact.fullGroupTiles = forwardGroup; interact.selectedTiles = [tile]; interact.holdStage = canHoldExpand ? 1 : 0; syncSelectionVisuals();
        if (canHoldExpand) {
          holdRingContainer.style.display = 'block'; holdRingContainer.style.left = `${e.clientX}px`; holdRingContainer.style.top = `${e.clientY - 26}px`;
          holdRingCount.textContent = '1'; holdRingLabel.textContent = '1개 선택됨 (누르면 뒤로 +1개)'; holdRingArc.style.stroke = '#38bdf8'; holdRingArc.style.strokeDashoffset = '100.53';
          startHoldLoop();
        }
      }
      window.addEventListener('pointermove', onGlobalPointerMove, { passive: false }); window.addEventListener('pointerup', onGlobalPointerUp); window.addEventListener('pointercancel', onGlobalPointerCancel);
      if (interact.pointerType === 'mouse') window.addEventListener('mouseup', onMouseUpFallback);
    }

    function startHoldLoop() {
      cancelHoldLoop(); const totalLen = interact.fullGroupTiles.length;
      function tick() {
        if (!interact.active || interact.isDragging) return;
        const elapsed = (performance.now() - interact.holdStart) / 1000, newCount = Math.min(totalLen, 1 + Math.floor(elapsed / HOLD_STEP_SEC));
        holdRingArc.style.strokeDashoffset = newCount >= totalLen ? '0' : String(100.53 * (1 - (elapsed % HOLD_STEP_SEC) / HOLD_STEP_SEC));
        if (newCount !== interact.holdStage) {
          interact.holdStage = newCount; interact.selectedTiles = interact.fullGroupTiles.slice(0, newCount).map((x) => x.tile);
          interact.dragOriginX = interact.currX; interact.dragOriginY = interact.currY; holdRingCount.textContent = String(newCount);
          if (newCount >= totalLen) { holdRingLabel.textContent = `${newCount}개 완료! 그대로 드래그하세요`; holdRingArc.style.stroke = '#facc15'; playHoldStage(3); }
          else { holdRingLabel.textContent = `${newCount}개 선택됨 (누르면 +1개)`; holdRingArc.style.stroke = '#34d399'; playHoldStage(2); }
          syncSelectionVisuals();
        }
        interact.holdRaf = requestAnimationFrame(tick);
      }
      interact.holdRaf = requestAnimationFrame(tick);
    }
    function cancelHoldLoop() { if (interact.holdRaf) { cancelAnimationFrame(interact.holdRaf); interact.holdRaf = null; } holdRingContainer.style.display = 'none'; }

    function beginDragging() {
      interact.isDragging = true; cancelHoldLoop();
      if (lifted.active && lifted.tiles.some((t) => t.id === interact.anchorTile.id)) { interact.selectedTiles = [...lifted.tiles]; lifted.active = false; lifted.tiles = []; lifted.originType = null; updateControls(); }
      dragLayer.innerHTML = ''; dragLayer.style.display = 'flex'; dragLayer.style.gap = '2px';
      const w = Math.max(26, state.cellW - 2), h = Math.max(36, state.cellH - 2);
      for (const t of interact.selectedTiles) { const el = buildTileElement(t, w, h, 'shadow-2xl'); el.style.transform = 'scale(1.06)'; dragLayer.appendChild(el); }
      positionDragLayer(interact.currX, interact.currY); syncSelectionVisuals();
    }
    function positionDragLayer(clientX, clientY) {
      const w = Math.max(26, state.cellW - 2), h = Math.max(36, state.cellH - 2);
      dragLayer.style.left = `${clientX - (interact.selectedTiles.length * (w + 2)) / 2}px`;
      dragLayer.style.top = `${clientY - h / 2 - interact.dragLiftY}px`;
    }
    function computeDropTargetAt(clientX, clientY) {
      const dropX = clientX, dropY = clientY - interact.dragLiftY;
      const rackTarget = findRackDropTarget(dropX, dropY); if (rackTarget) return rackTarget;
      return isMyTurn() ? findMagneticBoardTarget(dropX, dropY, interact.selectedTiles) : null;
    }
    function highlightRackHover(target) {
      document.querySelectorAll('.rack-slot.drag-over').forEach((el) => el.classList.remove('drag-over'));
      if (target && target.type === 'rack' && target.idx >= 0) document.querySelector(`.rack-slot[data-rack-idx="${target.idx}"]`)?.classList.add('drag-over');
    }

    function onGlobalPointerMove(e) {
      if (!interact.active || !isMatchingPointer(e)) return;
      e.preventDefault(); interact.currX = e.clientX; interact.currY = e.clientY;
      const distFromOrigin = Math.hypot(e.clientX - interact.dragOriginX, e.clientY - interact.dragOriginY);
      const distFromStart = Math.hypot(e.clientX - interact.startX, e.clientY - interact.startY);
      if (!interact.isDragging) {
        const reachedMaxHold = interact.holdStage >= interact.fullGroupTiles.length && interact.fullGroupTiles.length >= 2;
        const threshold = interact.draggingExistingLifted ? 3 : reachedMaxHold ? 5 : interact.holdStage >= 1 ? (interact.pointerType === 'touch' ? 9 : 6) : 5;
        if (distFromOrigin >= threshold || distFromStart >= (interact.pointerType === 'touch' ? 10 : 7)) beginDragging(); else return;
      }
      positionDragLayer(e.clientX, e.clientY);
      interact.snapTarget = computeDropTargetAt(e.clientX, e.clientY);
      updateMagnetGhost(interact.snapTarget); highlightRackHover(interact.snapTarget); emitDragPreviewThrottled(interact.snapTarget);
    }

    function onGlobalPointerCancel(e) { if (interact.active && isMatchingPointer(e)) onGlobalPointerUp(e); }
    function onMouseUpFallback(e) { if (interact.active && interact.pointerType === 'mouse') onGlobalPointerUp(e); }

    function onGlobalPointerUp(e) {
      if (!interact.active || !isMatchingPointer(e)) return;
      window.removeEventListener('pointermove', onGlobalPointerMove); window.removeEventListener('pointerup', onGlobalPointerUp);
      window.removeEventListener('pointercancel', onGlobalPointerCancel); window.removeEventListener('mouseup', onMouseUpFallback);
      releaseActiveCapture(); cancelHoldLoop(); dragLayer.style.display = 'none'; magnetGhost.style.display = 'none'; highlightRackHover(null);
      if (socket && isMyTurn()) socket.emit('game:dragPreview', { active: false });

      const wasCancelled = e.type === 'pointercancel', wasDragging = interact.isDragging, wasExistingLifted = interact.draggingExistingLifted;
      const heldStage = interact.holdStage, selected = [...interact.selectedTiles], originType = interact.originType, anchorPos = interact.anchorPos;
      const releaseX = typeof e.clientX === 'number' ? e.clientX : interact.currX, releaseY = typeof e.clientY === 'number' ? e.clientY : interact.currY;
      const snapTarget = wasDragging ? (computeDropTargetAt(releaseX, releaseY) || interact.snapTarget) : null;
      interact.active = false; interact.pointerId = null; interact.isDragging = false; interact.draggingExistingLifted = false; interact.holdStage = 0; interact.snapTarget = null;

      if (wasCancelled) {
        if (!wasDragging && heldStage >= 2 && selected.length >= 2) { lifted.active = true; lifted.originType = originType; lifted.tiles = selected; updateControls(); }
        syncSelectionVisuals(); flushPendingServerState(); return;
      }

      let didMutate = false;
      if (wasDragging) {
        if (snapTarget && snapTarget.type === 'board-blocked') { playErrorBuzz(); showToast('상관없는 패 옆에는 붙일 수 없습니다.', 'error'); syncSelectionVisuals(); }
        else if (snapTarget && snapTarget.type === 'board-group-reorder') {
          if (snapTarget.isNoOp) { syncSelectionVisuals(); }
          else { didMutate = true; applyGroupReorderOnBoard(snapTarget); }
        }
        else if (snapTarget && snapTarget.type === 'board-group-insert') { didMutate = true; applyGroupInsertOnBoard(selected, snapTarget); }
        else if (snapTarget && snapTarget.type === 'board-split') { didMutate = true; applyAutoSplitOnBoard(selected, snapTarget); }
        else if (snapTarget && snapTarget.type === 'board-compact') { didMutate = true; applyCompactedBoardPlace(selected, snapTarget); }
        else if (snapTarget && snapTarget.type === 'board') { didMutate = true; moveTilesToBoard(selected, snapTarget.row, snapTarget.col, snapTarget.isMagnet, snapTarget); }
        else if (snapTarget && snapTarget.type === 'rack') { didMutate = true; moveTilesToRack(selected, snapTarget.idx); }
        else {
          if (!isMyTurn() && originType === 'rack' && releaseY < boardViewport.getBoundingClientRect().bottom) {
            showToast(
              state.redealInfo && state.redealInfo.active
                ? '초기 패 중복 확인이 끝난 뒤 보드에 내려놓을 수 있습니다. (내 패 정렬은 가능)'
                : '내 차례에만 보드에 내려놓을 수 있습니다. (내 패 정렬은 가능)',
              'info'
            );
          }
          syncSelectionVisuals();
        }
      } else if (wasExistingLifted) {
        clearLifted();
      } else if (heldStage >= 2) {
        lifted.active = true; lifted.originType = originType; lifted.tiles = selected;
        syncSelectionVisuals(); updateControls();
      } else if (originType === 'rack') {
        const madeSet = findMadeSetForRackTile(anchorPos.idx);
        if (madeSet && madeSet.length >= 3) {
          lifted.active = true; lifted.originType = 'rack'; lifted.tiles = madeSet;
          playHoldStage(3);
          showToast(`메이드 패 ${madeSet.length}개 (${validateSet(madeSet).points}점) 선택됨! 보드로 드래그하세요.`, 'success');
        }
        syncSelectionVisuals(); updateControls();
      } else {
        syncSelectionVisuals();
      }

      const hasTurnOrPhaseUpdate = Boolean(
        pendingServerState && (pendingServerState.currentPlayerIndex !== state.currentPlayerIndex || pendingServerState.phase !== state.phase || pendingServerState.poolCount !== state.poolCount)
      );
      if (didMutate && !hasTurnOrPhaseUpdate) pendingServerState = null;
      else flushPendingServerState();
    }

    // ==================== TILE MOVEMENT ====================
    function closeGroupGapsOn(board, removedSpots) {
      const mergedIds = new Set();
      for (const { row, col } of removedSpots) {
        if (board[row][col]) continue;
        const leftGrp = col > 0 && board[row][col - 1] ? getBoardContiguousGroup(row, col - 1, board) : [];
        const rightGrp = col + 1 < GRID_COLS && board[row][col + 1] ? getBoardContiguousGroup(row, col + 1, board) : [];
        if (leftGrp.length === 0 || rightGrp.length === 0) continue;
        const combined = [...leftGrp.map((x) => x.tile), ...rightGrp.map((x) => x.tile)];
        const check = validateSet(combined);
        if (check.valid && check.type === 'group') {
          for (const item of rightGrp) { board[row][item.col - 1] = item.tile; board[row][item.col] = null; }
          combined.forEach((t) => mergedIds.add(t.id));
        }
      }
      return mergedIds;
    }

    function closeGroupGapsOnBoard(removedSpots) { return closeGroupGapsOn(state.board, removedSpots); }

    function removeTilesFromCurrentLocations(tileIds) {
      const removedBoardSpots = [];
      for (let r = 0; r < GRID_ROWS; r++) {
        for (let c = 0; c < GRID_COLS; c++) {
          if (state.board[r][c] && tileIds.has(state.board[r][c].id)) {
            state.board[r][c] = null; removedBoardSpots.push({ row: r, col: c });
          }
        }
      }
      for (let i = 0; i < state.myRack.length; i++) {
        if (state.myRack[i] && tileIds.has(state.myRack[i].id)) state.myRack[i] = null;
      }
      if (removedBoardSpots.length === 1) closeGroupGapsOnBoard(removedBoardSpots);
    }

    function applyGroupReorderOnBoard(target) {
      const { row, groupStart, newTiles } = target;
      const beforePos = new Map();
      for (let i = 0; i < newTiles.length; i++) {
        const cur = state.board[row][groupStart + i];
        if (cur) beforePos.set(cur.id, groupStart + i);
      }

      for (let i = 0; i < newTiles.length; i++) {
        state.board[row][groupStart + i] = newTiles[i];
      }

      const animatedIds = new Set();
      for (let i = 0; i < newTiles.length; i++) {
        if (beforePos.get(newTiles[i].id) !== groupStart + i) {
          animatedIds.add(newTiles[i].id);
        }
      }

      playClack(true);
      renderRack();
      computeBoardDimensions(false);
      renderBoard(animatedIds);
      syncBoardMoveToServer();
    }

    function applyGroupInsertOnBoard(insertedTiles, target) {
      const { row, groupStart, groupEnd, newTiles, plan } = target;
      const beforePos = new Map();
      for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c < GRID_COLS; c++) if (state.board[r][c]) beforePos.set(state.board[r][c].id, `${r},${c}`);
      removeTilesFromCurrentLocations(new Set(insertedTiles.map((t) => t.id)));

      if (plan.mode === 'compact' && plan.compactedBoard) {
        state.board = plan.compactedBoard;
        for (let i = 0; i < newTiles.length; i++) state.board[plan.row][plan.col + i] = newTiles[i];
        showToast('자리를 자동 확보해 같은 숫자 그룹에 끼워 넣었습니다!', 'success');
      } else if (plan.nextBoard) {
        state.board = plan.nextBoard;
        showToast(plan.mode === 'adjrow' ? `자리가 부족해 ${plan.adjDir === 'up' ? '윗줄' : '아랫줄'}에 끼워 넣었습니다!` : plan.mode === 'push' ? '좌우 공간을 밀어 같은 숫자 그룹에 끼워 넣었습니다!' : '같은 숫자 그룹 사이에 끼워 넣었습니다!', 'success');
      } else {
        for (let c = groupStart; c <= groupEnd; c++) state.board[row][c] = null;
        for (let i = 0; i < newTiles.length; i++) state.board[plan.row][plan.col + i] = newTiles[i];
        showToast('같은 숫자 그룹 사이에 끼워 넣었습니다!', 'success');
      }

      const animatedIds = new Set(newTiles.map((t) => t.id));
      for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c < GRID_COLS; c++) { const t = state.board[r][c]; if (t && beforePos.get(t.id) !== `${r},${c}`) animatedIds.add(t.id); }
      playHoldStage(2); playClack(true); renderRack();
      optimizeBoardForMobile();
      computeBoardDimensions(false); renderBoard(animatedIds); syncBoardMoveToServer();
    }

    function applyCompactedBoardPlace(tiles, target) {
      const ids = new Set(tiles.map((t) => t.id));
      removeTilesFromCurrentLocations(ids);
      state.board = target.compactedBoard;
      for (let i = 0; i < tiles.length; i++) state.board[target.row][target.col + i] = tiles[i];
      playClack(true); showToast('공간이 부족해 보드를 자동 정리하고 자리를 만들었습니다!', 'success');
      renderRack(); optimizeBoardForMobile(); computeBoardDimensions(false); renderBoard(ids); syncBoardMoveToServer();
    }

    function applyAutoSplitOnBoard(insertedTiles, splitTarget) {
      const { row, groupStart, groupEnd, splitResult } = splitTarget;
      const { setA, setB } = splitResult;
      const allIds = new Set([...setA.map((t) => t.id), ...setB.map((t) => t.id)]);
      removeTilesFromCurrentLocations(new Set(insertedTiles.map((t) => t.id)));
      for (let c = groupStart; c <= groupEnd; c++) state.board[row][c] = null;

      const planA = planLocalHorizontalOrAdjacentRowPlace(row, groupStart, setA, new Set(), row, true);
      if (planA && planA.nextBoard) state.board = planA.nextBoard;
      else {
        const spotA = findNearestEmptySpot(row, groupStart, setA.length);
        if (spotA) for (let i = 0; i < setA.length; i++) state.board[spotA.row][spotA.col + i] = setA[i];
      }

      const prefRowB = planA ? planA.row : row;
      const prefColB = planA ? Math.min(GRID_COLS - setB.length, planA.col + setA.length + 1) : groupStart;
      const planB = planLocalHorizontalOrAdjacentRowPlace(prefRowB, prefColB, setB, new Set(), prefRowB, false);
      if (planB && planB.nextBoard) state.board = planB.nextBoard;
      else {
        const spotB = findNearestEmptySpot(prefRowB, prefColB, setB.length);
        if (spotB) for (let i = 0; i < setB.length; i++) state.board[spotB.row][spotB.col + i] = setB[i];
      }

      playHoldStage(2); playClack(true); showToast('중간 끼워넣기로 두 세트가 자동 분리되었습니다!', 'success');
      renderRack(); optimizeBoardForMobile(); computeBoardDimensions(false); renderBoard(allIds); syncBoardMoveToServer();
    }

    function moveTilesToBoard(tiles, row, col, isMagnet, snapTarget = null) {
      const ids = new Set(tiles.map((t) => t.id));
      if (snapTarget && snapTarget.nextBoard) {
        const beforeBoardIds = new Set(), beforePos = new Map();
        for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c < GRID_COLS; c++) if (state.board[r][c]) { beforeBoardIds.add(state.board[r][c].id); beforePos.set(state.board[r][c].id, `${r},${c}`); }
        const expectedIds = new Set([...beforeBoardIds, ...ids]), nextIds = new Set();
        for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c < GRID_COLS; c++) if (snapTarget.nextBoard[r][c]) nextIds.add(snapTarget.nextBoard[r][c].id);
        if (nextIds.size !== expectedIds.size) { playErrorBuzz(); syncSelectionVisuals(); return; }

        for (let i = 0; i < state.myRack.length; i++) if (state.myRack[i] && ids.has(state.myRack[i].id)) state.myRack[i] = null;
        state.board = snapTarget.nextBoard;
        const animatedIds = new Set(ids);
        for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c < GRID_COLS; c++) { const t = state.board[r][c]; if (t && beforePos.get(t.id) !== `${r},${c}`) animatedIds.add(t.id); }

        playClack(true);
        if (snapTarget.movedAdjRow) showToast(`공간이 부족해 ${snapTarget.adjDir === 'up' ? '윗줄' : '아랫줄'}에 배치했습니다!`, 'info');
        else if (snapTarget.pushedHorizontally) showToast('옆의 패를 좌우로 밀어 공간을 만들고 배치했습니다!', 'success');
        renderRack(); optimizeBoardForMobile(); computeBoardDimensions(false); renderBoard(animatedIds); syncBoardMoveToServer();
        return;
      }

      if (!isAreaFreeOnBoard(row, col, tiles.length, ids)) { playErrorBuzz(); syncSelectionVisuals(); return; }
      removeTilesFromCurrentLocations(ids);
      for (let i = 0; i < tiles.length; i++) state.board[row][col + i] = tiles[i];
      playClack(isMagnet); renderRack(); optimizeBoardForMobile(); computeBoardDimensions(false); renderBoard(ids); syncBoardMoveToServer();
    }

    function moveTilesToRack(tiles, targetIdx) {
      const boardTileIds = new Set();
      for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c < GRID_COLS; c++) if (state.board[r][c]) boardTileIds.add(state.board[r][c].id);
      const fromBoard = tiles.some((t) => boardTileIds.has(t.id));
      if (fromBoard && tiles.some((t) => !state.playedFromRackIds.has(t.id))) {
        playErrorBuzz(); showToast('바닥에 원래 있던 타일은 내 패로 가져올 수 없습니다.', 'error'); syncSelectionVisuals(); return;
      }

      ensureMyRackCapacity();
      const ids = new Set(tiles.map((t) => t.id));
      if (!fromBoard && tiles.length === 1 && targetIdx >= 0 && targetIdx < state.myRack.length && state.myRack[targetIdx] && state.myRack[targetIdx].id !== tiles[0].id) {
        const srcIdx = state.myRack.findIndex((t) => t && t.id === tiles[0].id);
        if (srcIdx !== -1) {
          const displaced = state.myRack[targetIdx];
          state.myRack[targetIdx] = tiles[0]; state.myRack[srcIdx] = displaced;
          playClack(false); renderRack(); syncRackOrderToServer(); return;
        }
      }

      const removedBoardSpots = [];
      for (let r = 0; r < GRID_ROWS; r++) for (let c = 0; c < GRID_COLS; c++) if (state.board[r][c] && ids.has(state.board[r][c].id)) { state.board[r][c] = null; removedBoardSpots.push({ row: r, col: c }); }
      if (removedBoardSpots.length === 1) closeGroupGapsOnBoard(removedBoardSpots);
      for (let i = 0; i < state.myRack.length; i++) if (state.myRack[i] && ids.has(state.myRack[i].id)) state.myRack[i] = null;

      let insertAt = targetIdx >= 0 && targetIdx < state.myRack.length ? targetIdx : 0;
      for (const t of tiles) {
        if (insertAt < state.myRack.length && !state.myRack[insertAt]) { state.myRack[insertAt] = t; insertAt++; }
        else {
          let emptyPos = -1;
          for (let i = insertAt; i < state.myRack.length; i++) if (!state.myRack[i]) { emptyPos = i; break; }
          if (emptyPos !== -1) { for (let i = emptyPos; i > insertAt; i--) state.myRack[i] = state.myRack[i - 1]; state.myRack[insertAt] = t; insertAt++; }
          else addTileToMyRack(t);
        }
      }

      playClack(false);
      if (fromBoard) { renderRack(); optimizeBoardForMobile(); computeBoardDimensions(false); renderBoard(); syncBoardMoveToServer(); }
      else { renderRack(); syncRackOrderToServer(); }
    }

    // ==================== WAITING ROOM & GAME OVER UI ====================
    function renderWaitingRoom() {
      waitingRoomCode.textContent = state.code || '----';
      waitingPlayerCount.textContent = `${state.players.length} / ${state.maxPlayers}명`;
      waitingPlayersList.innerHTML = '';
      state.players.forEach((p, idx) => {
        const av = AVATAR_STYLES[idx % AVATAR_STYLES.length];
        const row = document.createElement('div');
        row.className = 'flex items-center justify-between px-3 py-2 rounded-xl bg-blue-950/75 border border-blue-700/60';
        const waitAvatarHtml = p.avatarId
          ? `<img src="/images/avatars/${escapeHtml(p.avatarId)}.png" alt="${escapeHtml(p.name)}" class="w-full h-full object-cover rounded-full" />`
          : (p.isAI ? av.emoji : '🧑');
        row.innerHTML = `
          <div class="flex items-center gap-2.5">
            <div class="w-8 h-8 rounded-full bg-gradient-to-b ${av.bg} flex items-center justify-center text-base overflow-hidden shrink-0">${waitAvatarHtml}</div>
            <div class="font-extrabold text-sm text-white">${escapeHtml(p.name)} ${p.sessionId === sessionId ? '<span class="text-amber-300 text-xs">(나)</span>' : ''}</div>
          </div>
          <span class="text-[11px] font-bold ${p.isHost ? 'text-amber-300' : 'text-blue-200/75'}">${p.isHost ? '👑 방장' : (p.isAI ? '🤖 AI' : '참가자')}</span>
        `;
        waitingPlayersList.appendChild(row);
      });

      const isHost = state.hostSessionId === sessionId;
      const isTournament = state.gameMode === 'tournament';
      guestWaitMsg.textContent = '방장이 게임을 시작할 때까지 기다려 주세요...';

      let graceBanner = document.getElementById('waitingNoShowGraceBanner');
      if (isTournament && state.noShowGraceDeadline && state.noShowGraceDeadline > Date.now()) {
        if (!graceBanner) {
          graceBanner = document.createElement('div');
          graceBanner.id = 'waitingNoShowGraceBanner';
          graceBanner.className = 'mt-2 px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-400/50 text-amber-200 text-xs font-bold text-center';
          waitingPlayersList.parentNode.insertBefore(graceBanner, waitingPlayersList.nextSibling);
        }
        const updateGraceText = () => {
          const remSec = Math.max(0, Math.ceil((state.noShowGraceDeadline - Date.now()) / 1000));
          const mm = Math.floor(remSec / 60);
          const ss = String(remSec % 60).padStart(2, '0');
          graceBanner.textContent = remSec > 0
            ? `⏰ 노쇼 유예 남은 시간: ${mm}분 ${ss}초 (시간 종료 시 미입장자는 기권 후 AI 대타로 자동 시작)`
            : '⏰ 유예 시간이 종료되어 자동으로 경기를 시작합니다...';
        };
        updateGraceText();
        ensureTournamentCountdownTimer();
      } else if (graceBanner) {
        graceBanner.remove();
      }

      const btnStartRoomEl = document.getElementById('btnStartRoom');
      const btnStartWithAIEl = document.getElementById('btnStartWithAI');
      if (btnStartRoomEl) btnStartRoomEl.textContent = isTournament ? '1세트 시작' : '현재 인원으로 시작하기';
      if (btnStartWithAIEl) {
        btnStartWithAIEl.classList.toggle('hidden', isTournament);
        btnStartWithAIEl.textContent = '🤖 빈 자리는 AI로 채우고 바로 시작';
      }

      hostStartControls.classList.toggle('hidden', !isHost);
      guestWaitMsg.classList.toggle('hidden', isHost);
      btnCloseRoomWaiting.classList.toggle('hidden', !isHost);
    }

    function renderGameOver(data) {
      if (!data) return;
      const isMyWin = Boolean(data.winnerSessionId && data.winnerSessionId === sessionId);
      const trophyEl = document.getElementById('winnerTrophyIcon');
      const isTournament = data.gameMode === 'tournament';
      const modePrefix = isTournament ? '[토너먼트] ' : '';
      const setLabel = data.rotationInfo
        ? `${modePrefix}${data.rotationInfo.cycle > 1 ? `${data.rotationInfo.cycle}회차 ` : ''}${data.rotationInfo.gameInCycle}세트 `
        : `${modePrefix}${data.setCount ? `${data.setCount}세트 ` : ''}`;

      if (isMyWin) {
        victoryBannerWrap.classList.remove('hidden');
        if (trophyEl) trophyEl.textContent = '👑';
        document.getElementById('winnerTitle').textContent = `🏆 ${setLabel}${data.winnerName}님 우승!`;
      } else {
        victoryBannerWrap.classList.add('hidden');
        if (trophyEl) trophyEl.textContent = '🏆';
        document.getElementById('winnerTitle').textContent = `🏆 ${setLabel}${data.winnerName} 승리!`;
      }

      const baseSubtitle = data.subtitle || '게임이 종료되었습니다.';
      document.getElementById('winnerSubtitle').textContent = (state.isSpectator && !isTournament && !data.isChallengeRoom)
        ? `${baseSubtitle} (관전자는 재시작 시 들어온 순서대로 플레이어로 참가합니다)`
        : baseSubtitle;

      const scoreTable = document.getElementById('scoreTable');
      scoreTable.innerHTML = '';

      const standings = Array.isArray(data.standings) && data.standings.length > 0
        ? data.standings
        : (data.rows || []).map((r, i) => ({
            sessionId: r.sessionId,
            name: r.name,
            isAI: r.isAI,
            rank: typeof r.rank === 'number' ? r.rank : (i + 1),
            setScores: [typeof r.adjustedScore === 'number' ? r.adjustedScore : (r.isWinner ? data.totalLoserPenalty : -r.penalty)],
            totalScore: typeof r.adjustedScore === 'number' ? r.adjustedScore : (r.isWinner ? data.totalLoserPenalty : -r.penalty),
            currentSetScore: typeof r.adjustedScore === 'number' ? r.adjustedScore : 0,
            currentRawSum: r.rawSum,
            currentLeftCount: r.leftCount,
            isCurrentWinner: r.isWinner,
          }));

      const totalSetCols = data.rotationInfo ? Math.max(4, data.setCount || 1) : Math.max(1, data.setCount || 1);
      const curSetIdx = Math.max(0, (data.setCount || 1) - 1);

      const fmtScore = (val) => {
        if (typeof val !== 'number') return '-';
        if (val > 0) return `+${val}`;
        return String(val);
      };
      const scoreColorCls = (val) => {
        if (typeof val !== 'number') return 'text-slate-500';
        if (val > 0) return 'text-emerald-300';
        if (val < 0) return 'text-rose-300';
        return 'text-slate-300';
      };

      const tableWrap = document.createElement('div');
      tableWrap.className = 'overflow-x-auto rounded-xl border border-blue-400/45 bg-slate-950/60 shadow-inner';

      let thSets = '';
      for (let i = 0; i < totalSetCols; i++) {
        const isCur = i === curSetIdx;
        thSets += `<th class="px-2 py-2 text-center font-extrabold whitespace-nowrap border-b border-blue-400/30 ${
          isCur ? 'bg-amber-400/20 text-amber-200' : 'text-blue-200/85'
        }">${i + 1}세트</th>`;
      }

      let tbodyRows = '';
      standings.forEach((s) => {
        const isTop1 = s.rank === 1;
        const isMe = s.sessionId && s.sessionId === sessionId;
        const rankBadgeCls = s.rank === 1
          ? 'bg-amber-400 text-slate-950'
          : s.rank === 2
            ? 'bg-sky-300 text-slate-950'
            : s.rank === 3
              ? 'bg-amber-700/90 text-amber-100'
              : 'bg-slate-700 text-slate-200';

        let tdSets = '';
        for (let i = 0; i < totalSetCols; i++) {
          const val = Array.isArray(s.setScores) ? s.setScores[i] : null;
          const isCur = i === curSetIdx;
          const winMark = isCur && s.isCurrentWinner
            ? '<span class="ml-0.5 text-[9px] px-1 rounded bg-amber-400/25 text-amber-300 font-black">승</span>'
            : '';
          tdSets += `<td class="px-2 py-2.5 text-center font-bold tabular-nums whitespace-nowrap border-b border-blue-900/60 ${
            isCur ? 'bg-amber-400/10 ' : ''
          }${scoreColorCls(val)}">${fmtScore(val)}${winMark}</td>`;
        }

        tbodyRows += `
          <tr class="${isTop1 ? 'bg-amber-400/10' : 'hover:bg-blue-900/25'}">
            <td class="px-2 py-2.5 text-center border-b border-blue-900/60 whitespace-nowrap">
              <span class="inline-block px-1.5 py-0.5 rounded-md text-[11px] font-black ${rankBadgeCls}">${s.rank}등</span>
            </td>
            <td class="px-2.5 py-2.5 border-b border-blue-900/60 whitespace-nowrap">
              <div class="flex items-center gap-1 font-extrabold text-xs sm:text-sm text-white">
                <span>${s.isAI ? '🤖' : '👤'}</span>
                <span class="truncate max-w-[82px] sm:max-w-[110px]">${escapeHtml(s.name)}</span>
                ${isMe ? '<span class="text-[10px] text-amber-300">(나)</span>' : ''}
                ${isTop1 ? '<span>👑</span>' : ''}
              </div>
            </td>
            ${tdSets}
            <td class="px-2.5 py-2.5 text-center font-black text-sm tabular-nums whitespace-nowrap border-b border-blue-900/60 bg-blue-950/60 ${scoreColorCls(s.totalScore)}">
              ${fmtScore(s.totalScore)}
            </td>
          </tr>
        `;
      });

      tableWrap.innerHTML = `
        <table class="w-full text-xs border-collapse">
          <thead>
            <tr class="bg-blue-950/90 text-[11px]">
              <th class="px-2 py-2 text-center font-black text-blue-100 border-b border-blue-400/30 whitespace-nowrap">순위</th>
              <th class="px-2.5 py-2 text-left font-black text-blue-100 border-b border-blue-400/30 whitespace-nowrap">플레이어</th>
              ${thSets}
              <th class="px-2.5 py-2 text-center font-black text-amber-300 border-b border-blue-400/30 bg-blue-900/60 whitespace-nowrap">총합</th>
            </tr>
          </thead>
          <tbody>${tbodyRows}</tbody>
        </table>
      `;
      scoreTable.appendChild(tableWrap);

      const detailBox = document.createElement('div');
      detailBox.className = 'rounded-xl bg-blue-950/65 border border-blue-700/50 px-3 py-2 space-y-1 text-[11px]';
      const detailTitle = document.createElement('div');
      detailTitle.className = 'font-extrabold text-blue-200/90 flex items-center justify-between';
      detailTitle.innerHTML = `<span>📋 ${data.isChallengeRoom ? '☕ 4연승 챌린지 · ' : (isTournament ? '토너먼트 · ' : '')}${data.setCount || 1}세트 상세</span>${
        data.rotationInfo ? `<span class="text-sky-300 font-bold">진행 순서: ${escapeHtml(data.rotationInfo.patternLabel)}</span>` : ''
      }`;
      detailBox.appendChild(detailTitle);

      (data.rows || []).forEach((r) => {
        const adjustNote = !r.isWinner && data.minSum > 0 ? ` (-${r.rawSum}+${data.minSum})` : '';
        let ratingBadge = '';
        if (typeof r.ratingDelta === 'number') {
          const rSign = r.ratingDelta > 0 ? '+' : '';
          const rCls = r.ratingDelta > 0 ? 'text-sky-300' : (r.ratingDelta < 0 ? 'text-rose-300' : 'text-blue-200');
          ratingBadge = ` <span class="ml-1 ${rCls} font-black">⭐${rSign}${r.ratingDelta}</span>`;
        }
        let coinBadge = '';
        if (r.isMember && typeof r.coinDelta === 'number') {
            const cSign = r.coinDelta > 0 ? '+' : '';
            const cCls = r.coinDelta > 0 ? 'text-amber-300' : (r.coinDelta < 0 ? 'text-rose-300' : 'text-blue-200');
            coinBadge = ` <span class="ml-1 ${cCls} font-black">🪙${cSign}${Number(r.coinDelta).toLocaleString('ko-KR')}P</span>`;
          }
          if (r.isMember && typeof r.goldDelta === 'number' && r.goldDelta !== 0) {
            const gSign = r.goldDelta > 0 ? '+' : '';
            const gCls = r.goldDelta > 0 ? 'text-yellow-300' : 'text-rose-300';
            coinBadge += ` <span class="ml-1 ${gCls} font-black">💰${gSign}${Number(r.goldDelta).toLocaleString('ko-KR')}G</span>`;
          }
        const line = document.createElement('div');
        line.className = 'flex items-center justify-between gap-2 text-blue-100/85';
        line.innerHTML = `
          <span class="truncate">${r.isAI ? '🤖' : '👤'} <b>${escapeHtml(r.name)}</b>${r.isWinner ? ' 👑' : ''} · 남은 패 ${r.leftCount}장 (합계 ${r.rawSum}점${adjustNote})</span>
          <span class="font-black shrink-0 ${scoreColorCls(r.adjustedScore)}">${fmtScore(r.adjustedScore)}점${ratingBadge}${coinBadge}</span>
        `;
        detailBox.appendChild(line);
      });
      scoreTable.appendChild(detailBox);

      const isTournamentFinalOver = Boolean(isTournament && data.isTournamentFinalOver);
      if (data.nextOrderPreview && !isTournamentFinalOver) {
        const nextBox = document.createElement('div');
        nextBox.className = 'rounded-xl bg-sky-950/65 border border-sky-400/45 px-3 py-2 text-[11px] font-bold text-sky-100 text-center';
        if (data.nextOrderPreview.isChallenge) {
          nextBox.textContent = data.nextOrderPreview.challengeText;
        } else if (data.nextOrderPreview.isPractice) {
          nextBox.textContent = data.nextOrderPreview.winnerName
            ? `🎲 다음 ${data.nextOrderPreview.nextSet}세트는 전판 승자 ${data.nextOrderPreview.winnerName}님이 1번(선)으로 시작합니다.`
            : `🎲 다음 ${data.nextOrderPreview.nextSet}세트는 전판 승자가 1번(선)으로 시작합니다.`;
        } else if (data.nextOrderPreview.isReshuffle) {
          nextBox.textContent = `🎲 [토너먼트] 4세트 완료! 다음 ${data.nextOrderPreview.cycle}회차 1세트는 기본 순서를 다시 추첨해 새로 집계합니다.`;
        } else {
          const orderText = data.nextOrderPreview.names.map((n, idx) => `${idx + 1}.${n}`).join(' → ');
          nextBox.textContent = `🔄 [토너먼트] 다음 ${data.nextOrderPreview.nextSet}세트 순서 (${data.nextOrderPreview.patternLabel}): ${orderText}`;
        }
        scoreTable.appendChild(nextBox);
      }

      if (isTournamentFinalOver) {
        const autoCloseBox = document.createElement('div');
        autoCloseBox.id = 'gameOverAutoCloseBanner';
        autoCloseBox.className = 'rounded-xl bg-amber-500/15 border border-amber-400/55 px-3 py-2.5 text-center text-xs font-bold text-amber-200';
        const remSec = state.roomAutoCloseDeadline ? Math.max(0, Math.ceil((state.roomAutoCloseDeadline - Date.now()) / 1000)) : 5;
        autoCloseBox.textContent = `🏁 모든 세트가 종료되었습니다! ${remSec}초 후 방이 자동 종료되어 대기실로 이동합니다.`;
        scoreTable.appendChild(autoCloseBox);
        ensureTournamentCountdownTimer();
      } else if (data.isChallengeRoom && state.roomAutoCloseDeadline && state.roomAutoCloseDeadline > Date.now()) {
        const autoCloseBox = document.createElement('div');
        autoCloseBox.id = 'gameOverAutoCloseBanner';
        autoCloseBox.className = 'rounded-xl bg-amber-500/15 border border-amber-400/55 px-3 py-2.5 text-center text-xs font-bold text-amber-200';
        const remSec = Math.max(0, Math.ceil((state.roomAutoCloseDeadline - Date.now()) / 1000));
        if (Number(state.challengeStreak || 0) >= 4) {
          const mm = Math.floor(remSec / 60);
          const ss = String(remSec % 60).padStart(2, '0');
          autoCloseBox.textContent = `☕ 4연승 챌린지 성공! ${mm}분 ${ss}초 후 방이 자동 종료됩니다.`;
        } else {
          autoCloseBox.textContent = `⏰ AI 승리! ${remSec}초 후 방이 자동 종료됩니다. (다시 도전 시 계속 진행)`;
        }
        scoreTable.appendChild(autoCloseBox);
        ensureTournamentCountdownTimer();
      } else if (isTournament && state.nextSetAutoDeadline && state.nextSetAutoDeadline > Date.now()) {
        const autoNextBox = document.createElement('div');
        autoNextBox.id = 'gameOverAutoNextBanner';
        autoNextBox.className = 'rounded-xl bg-amber-500/15 border border-amber-400/45 px-3 py-2 text-center text-xs font-bold text-amber-200';
        const remSec = Math.max(0, Math.ceil((state.nextSetAutoDeadline - Date.now()) / 1000));
        autoNextBox.textContent = `⏰ ${remSec}초 후 자동으로 다음 세트가 시작됩니다`;
        scoreTable.appendChild(autoNextBox);
        ensureTournamentCountdownTimer();
      }

      if (data.challengeData && data.challengeData.active && window.RummiChallenge) {
        window.RummiChallenge.renderGameOverChallengeBox(scoreTable, data.challengeData);
      }

      const isHost = state.hostSessionId === sessionId && !state.isSpectator;
      const playAgainBtn = document.getElementById('btnPlayAgain');
      const backToLobbyBtn = document.getElementById('btnBackToLobby');
      if (isTournamentFinalOver) {
        playAgainBtn.classList.add('hidden');
        btnCloseRoomGameOver.classList.add('hidden');
        if (backToLobbyBtn) backToLobbyBtn.classList.add('hidden');
      } else {
        playAgainBtn.classList.toggle('hidden', !isHost);
        if (data.challengeData && data.challengeData.active) {
          playAgainBtn.textContent = data.challengeData.wonThisSet && !data.challengeData.completed
            ? `🔥 다음 연승 도전 (${data.challengeData.streak + 1}/4승)`
            : '🔄 1승부터 다시 도전하기';
        } else if (isTournament) {
          playAgainBtn.textContent = (data.nextOrderPreview && !data.nextOrderPreview.isReshuffle && data.nextOrderPreview.nextSet)
            ? `${data.nextOrderPreview.nextSet}세트 시작`
            : '1세트 시작';
        } else {
          playAgainBtn.textContent = '다시 하기';
        }
        btnCloseRoomGameOver.classList.toggle('hidden', !isHost);
        if (backToLobbyBtn) backToLobbyBtn.classList.remove('hidden');
      }
      applySpectatorLayoutVisibility();
      gameOverModal.classList.remove('hidden');
      if (isMyWin) playVictoryFanfare(); else playSuccessChord();
      startVictoryEffects(isMyWin);
    }

    // ==================== SERVER STATE SYNC ====================
    function requestRoomResync() {
      if (!socket || !socket.connected || !state.code || state.phase === 'lobby' || resyncInFlight) return;
      resyncInFlight = true; lastTimerTickAt = Date.now();
      const timeoutId = setTimeout(() => { resyncInFlight = false; }, 2000);
      socket.emit('room:resync', { code: state.code, sessionId }, () => { clearTimeout(timeoutId); resyncInFlight = false; });
    }

    function flushPendingServerState() {
      if (pendingServerState && !interact.active) {
        const next = pendingServerState; pendingServerState = null; applyServerRoomState(next);
      }
    }

    function ensurePersistentChatVisibleForRoom(payload, prevPhase) {
      btnInGameChat.classList.remove('hidden'); btnInGameChat.classList.add('flex');
      inGameChatRoomTag.textContent = state.code || '----';
      if (inGameChatLoadedCode !== state.code) {
        inGameChatLoadedCode = state.code; roomUnreadCount = 0; inGameChatUserMinimized = false;
        roomChatHistory = Array.isArray(payload.chatMessages) ? [...payload.chatMessages] : [];
        setActiveChatTab('room');
      }
      if (state.phase === 'playing' && prevPhase !== 'playing' && window.innerWidth < 1024) { closePersistentChat(false); return; }
      if (!inGameChatUserMinimized && state.phase !== 'waiting' && window.innerWidth >= 1024) openPersistentChat(false);
      else updateInGameChatBadges();
    }

    function applyServerRoomState(payload) {
      if (payload && payload.code && payload.code === lastClosedRoomCode && Date.now() - lastClosedAt < 5000) return;
      endTurnInFlight = false;
      redealDecisionInFlight = false;
      if (interact.active) {
        const turnLostOrPhaseChanged = payload.phase !== state.phase || Boolean(payload.isSpectator) !== state.isSpectator || (isMyTurn() && payload.currentPlayerIndex !== state.myPlayerIndex);
        if (turnLostOrPhaseChanged) { pendingServerState = null; forceResetInteraction(); }
        else { pendingServerState = payload; return; }
      }

      const prevPhase = state.phase;
      const prevPoolCount = state.poolCount;
      const prevRackIds = new Set(state.myRack.filter(Boolean).map((t) => t.id));
      const prevPlayerTileCounts = (state.players || []).map((p) => (typeof p.tileCount === 'number' ? p.tileCount : 0));
      if (payload.phase === 'waiting' || (payload.phase === 'playing' && prevPhase !== 'playing')) {
        state.peakViewCols = 0; state.peakViewRows = 0; state.lockedMaxCellW = Infinity; state.lastLayoutAvailW = 0; state.lastLayoutAvailH = 0;
      }

      state.code = payload.code; state.phase = payload.phase; state.maxPlayers = payload.maxPlayers;
      state.gameMode = payload.gameMode || 'practice';
      state.isInstantTournament = Boolean(payload.isInstantTournament);
      state.isChallengeRoom = Boolean(payload.isChallengeRoom);
      state.challengeStreak = Number(payload.challengeStreak || 0);
      const challengeHudBadge = document.getElementById('challengeHudBadge');
      if (challengeHudBadge) {
        if (state.isChallengeRoom && state.phase !== 'lobby') {
          challengeHudBadge.textContent = `☕ 챌린지 ${state.challengeStreak}/4연승`;
          challengeHudBadge.classList.remove('hidden');
        } else {
          challengeHudBadge.classList.add('hidden');
        }
      }
      state.currentSetNumber = payload.currentSetNumber || 1;
      state.rotationInfo = payload.rotationInfo || null;
      state.noShowGraceDeadline = payload.noShowGraceDeadline || null;
      state.nextSetAutoDeadline = payload.nextSetAutoDeadline || null;
      state.roomAutoCloseDeadline = payload.roomAutoCloseDeadline || null;
      state.hostSessionId = payload.hostSessionId; state.players = payload.players || [];
      state.myPlayerIndex = payload.myPlayerIndex; state.isSpectator = Boolean(payload.isSpectator);
      state.spectatorCount = payload.spectatorCount || 0; state.spectators = payload.spectators || [];
      state.currentPlayerIndex = payload.currentPlayerIndex; state.poolCount = payload.poolCount; state.timeLeft = payload.timeLeft;
      state.turnSeconds = Number(payload.turnSeconds || 40);
      state.finalRoundTurnsLeft = payload.finalRoundTurnsLeft ?? null; state.finalRoundTriggerName = payload.finalRoundTriggerName || null;
      state.redealInfo = payload.redealInfo || null;
      state.board = payload.board || Array.from({ length: GRID_ROWS }, () => Array(GRID_COLS).fill(null));
      state.playedFromRackIds = new Set(payload.playedFromRackIds || []);

      const nextAIIds = new Set(payload.recentAITileIds || []);
      state.newlyHighlightedAIIds = new Set();
      for (const id of nextAIIds) if (!state.prevRecentAITileIds.has(id)) state.newlyHighlightedAIIds.add(id);
      state.prevRecentAITileIds = new Set(nextAIIds); state.recentAITileIds = nextAIIds;
      state.hasBoardChanged = Boolean(payload.hasBoardChanged); state.evalState = payload.evalState || null; state.gameOverData = payload.gameOverData || null;
      state.sniperHint = payload.sniperHint || null;

      if (!isMyTurn() && lifted.active && lifted.originType === 'board') clearLifted();

      if (state.isSpectator) {
        if (typeof state.spectatorViewingIdx !== 'number' || state.spectatorViewingIdx < 0 || state.spectatorViewingIdx >= state.players.length) state.spectatorViewingIdx = 0;
        state.myRack = Array(20).fill(null); clearLifted();
      } else {
        const incomingRack = Array.isArray(payload.myRack) ? payload.myRack : Array(20).fill(null);
        const localIds = state.myRack.filter(Boolean).map((t) => t.id).sort((a, b) => a - b);
        const serverIds = incomingRack.filter(Boolean).map((t) => t.id).sort((a, b) => a - b);
        if (localIds.length !== serverIds.length || !localIds.every((id, i) => id === serverIds[i]) || prevPhase !== 'playing') {
          state.myRack = incomingRack;
          if (lifted.active) {
            const validIds = new Set(serverIds);
            const nextLifted = lifted.tiles.filter((t) => validIds.has(t.id));
            if (nextLifted.length === 0) { lifted.active = false; lifted.tiles = []; lifted.originType = null; }
            else lifted.tiles = nextLifted;
          }
        }
      }

      if (state.phase === 'waiting') {
        clearTileAnimations();
        stopVictoryEffects(); applySpectatorLayoutVisibility(); renderRedealOverlay();
        nicknameModal.classList.add('hidden'); gameOverModal.classList.add('hidden');
        chatLobbyModal.classList.remove('hidden');
        openLobbyRightPanel('waitingModal');
        renderWaitingRoom();
        closePersistentChat(false);
        requestAnimationFrame(() => { lobbyChatMessages.scrollTop = lobbyChatMessages.scrollHeight; });
      } else if (state.phase === 'playing') {
        stopVictoryEffects(); lastTimerTickAt = Date.now();
        nicknameModal.classList.add('hidden'); chatLobbyModal.classList.add('hidden'); closeAllLobbyRightPanels(); gameOverModal.classList.add('hidden');
        ensurePersistentChatVisibleForRoom(payload, prevPhase);

        const boardHasTiles = state.board.some((row) => Array.isArray(row) && row.some(Boolean));
        const curRackTiles = state.myRack.filter(Boolean);
        const curRackIds = curRackTiles.map((t) => t.id);
        const addedSelfIds = curRackIds.filter((id) => !prevRackIds.has(id));
        const overlapCount = curRackIds.length - addedSelfIds.length;
        const rackIdsUnchanged = prevRackIds.size === curRackIds.length && addedSelfIds.length === 0;
        const isInitialDeal = !state.isSpectator && (
          (prevPhase !== 'playing' && !boardHasTiles && curRackTiles.length >= 10) ||
          (prevPhase === 'playing' && !boardHasTiles && prevRackIds.size >= 10 && curRackTiles.length >= 10 && overlapCount === 0)
        );
        const isPoolDecreased = prevPhase === 'playing' && typeof prevPoolCount === 'number' && state.poolCount < prevPoolCount;
        const isSelfDraw = !isInitialDeal && isPoolDecreased && !state.isSpectator && addedSelfIds.length > 0 && addedSelfIds.length <= 3;

        if (isInitialDeal) {
          clearTileAnimations();
          curRackIds.forEach((id) => hiddenAnimatingTileIds.add(id));
          isDealAnimActive = true;
          renderAll();
          woodRack.getBoundingClientRect();
          playInitialDealAnimation(curRackIds);
        } else if (isSelfDraw) {
          addedSelfIds.forEach((id) => hiddenAnimatingTileIds.add(id));
          isSelfDrawAnimActive = true;
          renderAll();
          woodRack.getBoundingClientRect();
          animateSelfTileDraw(addedSelfIds);
        } else if ((isDealAnimActive || isSelfDrawAnimActive) && rackIdsUnchanged) {
          renderAll({ skipRackRender: true });
        } else {
          renderAll();
        }

        if (!isInitialDeal && isPoolDecreased) {
          state.players.forEach((p, idx) => {
            if (idx === state.myPlayerIndex && !state.isSpectator) return;
            const prevCnt = prevPlayerTileCounts[idx];
            const curCnt = typeof p.tileCount === 'number' ? p.tileCount : 0;
            if (typeof prevCnt === 'number' && curCnt > prevCnt && curCnt - prevCnt <= 3) {
              animateOpponentTileDraw(idx, curCnt - prevCnt);
            }
          });
        }
      } else if (state.phase === 'gameover') {
        clearTileAnimations();
        nicknameModal.classList.add('hidden'); chatLobbyModal.classList.add('hidden'); closeAllLobbyRightPanels();
        ensurePersistentChatVisibleForRoom(payload, prevPhase); renderAll(); renderGameOver(state.gameOverData);
      }
    }

    if (socket) {
      socket.on('connect', () => {
        const authToken = window.RummiAuth ? window.RummiAuth.getToken() : '';
        if (hasEnteredLobby) socket.emit('lobby:enter', { name: myPlayerName || '플레이어', sessionId, authToken }, (res) => { if (res && res.ok) { renderLobbyUsers(res.users); renderOpenRooms(res.rooms); } });
        if (state.code && state.phase !== 'lobby') requestRoomResync();
      });
      socket.on('auth:profileUpdate', (payload) => {
        if (window.RummiAuth) window.RummiAuth.applyProfileUpdate(payload);
      });
      socket.on('auth:kicked', ({ message } = {}) => {
        const msg = message || '다른 기기에서 같은 아이디로 접속하여 로그아웃되었습니다.';
        hasEnteredLobby = false;
        if (window.RummiAuth) window.RummiAuth.logout();
        closeConfirmModal();
        if (state.phase !== 'lobby') {
          leaveToLobby(false);
        }
        returnToAuthScreen();
        if (window.RummiAuth) window.RummiAuth.showAuthError(msg);
        showToast(msg, 'error');
      });
      socket.on('board:updated', () => {
        const bm = document.getElementById('boardModal');
        if (bm && !bm.classList.contains('hidden')) loadBoardPosts();
      });
      socket.on('tournament:update', (payload) => {
        if (window.RummiTournament) window.RummiTournament.onSocketUpdate(payload);
      });
      socket.on('tournament:instantUpdate', (payload) => {
        if (window.RummiTournament && typeof window.RummiTournament.onInstantUpdate === 'function') {
          window.RummiTournament.onInstantUpdate(payload);
        }
      });
      socket.on('tournament:instantProposal', (payload) => {
        if (window.RummiTournament && typeof window.RummiTournament.onInstantProposal === 'function') {
          window.RummiTournament.onInstantProposal(payload);
        }
      });
      socket.on('tournament:instantProposalEnded', (payload) => {
        if (window.RummiTournament && typeof window.RummiTournament.onInstantProposalEnded === 'function') {
          window.RummiTournament.onInstantProposalEnded(payload);
        }
      });
      socket.on('tournament:drawReady', (payload) => {
        if (!payload || !Array.isArray(payload.tables)) return;
        const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
        const myMemberId = member ? member.id : null;
        const myNameLow = String((member ? member.nickname : getCleanPlayerName()) || '').trim().toLowerCase();
        if (!myMemberId && !myNameLow) return;

        const myTable = payload.tables.find((t) =>
          Array.isArray(t.players) && t.players.some((p) => {
            if (!p || p.isAI) return false;
            if (myMemberId && p.memberId && p.memberId === myMemberId) return true;
            return myNameLow && (
              String(p.name || '').trim().toLowerCase() === myNameLow ||
              String(p.nickname || '').trim().toLowerCase() === myNameLow
            );
          })
        );
        if (!myTable || !myTable.roomCode) return;

        const prevBanner = document.getElementById('tournamentDrawLinkBanner');
        if (prevBanner) prevBanner.remove();

        const banner = document.createElement('div');
        banner.id = 'tournamentDrawLinkBanner';
        banner.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-[110] w-[92vw] max-w-md rounded-2xl bg-gradient-to-br from-[#12397a] to-[#081c42] border-2 border-amber-300 shadow-[0_14px_40px_rgba(0,0,0,0.85)] p-4 text-center space-y-2.5';
        banner.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <span class="px-2 py-0.5 rounded-full bg-amber-400/20 border border-amber-300/60 text-amber-300 text-[11px] font-black">🏆 ${escapeHtml(payload.roundLabel || '토너먼트')} 대진 확정!</span>
            <button type="button" id="btnCloseDrawLinkBanner" class="px-2 py-0.5 rounded-lg bg-slate-900/70 text-blue-200 hover:text-white text-xs">✕</button>
          </div>
          <div class="text-sm font-black text-white">${escapeHtml(payload.roundLabel || '')} ${myTable.tableNumber}번 테이블에 배정되었습니다!</div>
          <button type="button" id="btnJoinDrawnRoomNow" class="w-full py-2.5 rounded-xl bg-gradient-to-b from-amber-300 to-amber-500 hover:from-amber-200 hover:to-amber-400 text-slate-950 font-black text-sm shadow-lg transition active:scale-95">
            🎮 내 토너먼트방 바로 입장하기 (방 ${escapeHtml(myTable.roomCode)})
          </button>
        `;
        document.body.appendChild(banner);
        document.getElementById('btnCloseDrawLinkBanner')?.addEventListener('click', () => banner.remove());
        document.getElementById('btnJoinDrawnRoomNow')?.addEventListener('click', () => {
          banner.remove();
          closeAllLobbyRightPanels();
          if (window.RummiTournament) window.RummiTournament.closeModal();
          joinRoomByCode(myTable.roomCode);
        });
      });
      socket.on('lobby:update', ({ users, rooms }) => { renderLobbyUsers(users); renderOpenRooms(rooms); });
      socket.on('lobby:chatMessage', (msg) => appendLobbyChatMessage(msg, true));
      socket.on('lobby:whisper', (entry) => {
        if (!entry || !entry.fromSessionId) return;
        const partnerSid = entry.fromSessionId;
        whisperPartnerNames.set(partnerSid, entry.fromName || '상대방');
        const list = whisperThreads.get(partnerSid) || [];
        list.push(entry);
        if (list.length > 80) list.shift();
        whisperThreads.set(partnerSid, list);

        const modal = document.getElementById('whisperModal');
        const isOpenWithPartner = Boolean(modal && !modal.classList.contains('hidden') && activeWhisperPartnerSid === partnerSid);
        if (isOpenWithPartner) {
          renderWhisperModal();
        } else {
          whisperUnread.set(partnerSid, (whisperUnread.get(partnerSid) || 0) + 1);
          renderLobbyUsers(lobbyUsersData);
          playTick(false);
          showToast(`💬 ${entry.fromName}님의 귓속말: ${entry.text}`, 'info');
        }
      });
      socket.on('room:chatMessage', (msg) => {
        roomChatHistory.push(msg);
        if (roomChatHistory.length > 80) roomChatHistory.shift();
        if (inGameChatOpen && activeChatTab === 'room') {
          if (inGameChatMessages.firstElementChild?.dataset?.emptyPlaceholder === '1') inGameChatMessages.innerHTML = '';
          inGameChatMessages.appendChild(createChatBubbleNode(msg, false));
          inGameChatMessages.scrollTop = inGameChatMessages.scrollHeight;
        } else if (msg.sessionId !== sessionId) {
          roomUnreadCount++; updateInGameChatBadges();
          if (!inGameChatOpen) { showInGameChatPeek(msg); playTick(false); }
        }
      });
      socket.on('room:state', (payload) => { resyncInFlight = false; lastTimerTickAt = Date.now(); applyServerRoomState(payload); });
      socket.on('room:toast', ({ msg, tone }) => { if (msg) showToast(msg, tone || 'info'); });
      socket.on('room:closed', ({ message } = {}) => {
        if (state.code) { lastClosedRoomCode = state.code; lastClosedAt = Date.now(); }
        closeConfirmModal();
        leaveToLobby(false);
        showToast(message || '방이 종료되었습니다.', 'info');
      });
      let lastTimerSoundKey = '';
      socket.on('game:timer', ({ timeLeft, currentPlayerIndex }) => {
        lastTimerTickAt = Date.now();
        const prevPlayerIndex = state.currentPlayerIndex;
        state.timeLeft = timeLeft; state.currentPlayerIndex = currentPlayerIndex;
        updateTimerDisplay();
        if (prevPlayerIndex !== currentPlayerIndex && state.phase === 'playing') {
          lastTimerSoundKey = '';
          renderPlayersSidebar(); renderPoolAndStatus(); updateControls();
          if (!interact.active) requestRoomResync();
        }
        if (state.isSpectator) {
          const curr = state.players[currentPlayerIndex], viewed = state.players[state.spectatorViewingIdx] || state.players[0];
          if (curr) spectatorStatusInfo.textContent = viewed ? `${viewed.name}님의 패 (${typeof viewed.tileCount === 'number' ? viewed.tileCount : 0}장) · 차례: ${curr.name} (${Math.max(0, timeLeft)}초)` : `${curr.name}님의 차례 (${Math.max(0, timeLeft)}초)`;
        }
        if (isMyTurn()) {
          const soundKey = `${currentPlayerIndex}:${timeLeft}`;
          if (soundKey !== lastTimerSoundKey) {
            lastTimerSoundKey = soundKey;
            if (timeLeft === 10) playTimerTenSecAlert();
            else if (timeLeft <= 5 && timeLeft > 0) playCountdownVoice(timeLeft);
          }
        }
      });
      socket.on('game:redealTimer', ({ timeLeft }) => {
        lastTimerTickAt = Date.now();
        if (state.redealInfo && state.redealInfo.active) {
          state.redealInfo.timeLeft = timeLeft;
          updateRedealTimerText();
        }
      });
      socket.on('game:yourTurn', () => {
        if (isDealAnimActive || opponentDrawAnimCount > 0) {
          pendingMyTurnAlertAfterDeal = true;
        } else {
          showMyTurnBanner();
        }
      });
      socket.on('game:remoteDrag', (payload) => { if (!isMyTurn()) renderRemoteDragGhost(payload); });
    } else {
      showNicknameError('미리보기 모드입니다. 실제 멀티플레이는 Node.js 서버(Render)에서 접속해 주세요.');
    }

    setInterval(() => { if (state.phase === 'playing' && state.code && Date.now() - lastTimerTickAt > 3500) requestRoomResync(); }, 2000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && state.code && state.phase !== 'lobby') requestRoomResync(); });

    // ==================== EVENT WIRING ====================
    function getCleanPlayerName() {
      const authMember = window.RummiAuth && window.RummiAuth.getMember();
      const clean = authMember
        ? authMember.nickname
        : (((inputPlayerName ? inputPlayerName.value : '') || myPlayerName || '').trim().slice(0, 14) || '플레이어');
      myPlayerName = clean; localStorage.setItem(STORAGE_NAME_KEY, clean); lobbyMyName.textContent = clean;
      return clean;
    }

    function enterLobbyAsAuthenticated(member) {
      if (!member) return;
      ensureAudio(); showNicknameError('');
      sessionStorage.removeItem(STORAGE_GUEST_KEY);
      myPlayerName = member.nickname;
      localStorage.setItem(STORAGE_NAME_KEY, member.nickname);
      lobbyMyName.textContent = member.nickname;
      hasEnteredLobby = true;
      if (window.RummiAuth) window.RummiAuth.updateProfileUI();
      const authToken = window.RummiAuth ? window.RummiAuth.getToken() : '';
      if (!socket) { nicknameModal.classList.add('hidden'); chatLobbyModal.classList.remove('hidden'); renderAllLobbyMessages([]); return; }
      socket.emit('lobby:enter', { name: member.nickname, sessionId, authToken }, (res) => {
        if (res && res.error) { showNicknameError(res.error); return; }
        nicknameModal.classList.add('hidden'); chatLobbyModal.classList.remove('hidden');
        renderLobbyUsers(res.users); renderOpenRooms(res.rooms); renderAllLobbyMessages(res.messages);
        if (window.RummiTournament) {
          window.RummiTournament.refreshState(false);
          if (typeof window.RummiTournament.consumePendingDeepLink === 'function') {
            window.RummiTournament.consumePendingDeepLink();
          }
        }
        setTimeout(() => inputChatMessage.focus(), 60);
      });
    }

    function returnToAuthScreen(emitLogout = false) {
      if (emitLogout && socket && socket.connected && hasEnteredLobby) {
        socket.emit('lobby:logout');
      }
      sessionStorage.removeItem(STORAGE_GUEST_KEY);
      hasEnteredLobby = false;
      chatLobbyModal.classList.add('hidden');
      gameMenuModal.classList.add('hidden');
      nicknameModal.classList.remove('hidden');
      if (window.RummiAuth) window.RummiAuth.setAuthTab('login');
    }

    function enterLobbyWithName(autoGuestName = null) {
      const isAutoRestore = typeof autoGuestName === 'string' && autoGuestName.trim().length > 0;
      const rawName = isAutoRestore ? autoGuestName : (inputPlayerName ? inputPlayerName.value : '');
      const name = String(rawName || '').trim().slice(0, 14);
      if (!name) { showNicknameError('게스트 닉네임을 입력해 주세요.'); if (inputPlayerName) inputPlayerName.focus(); return; }
      if (inputPlayerName && !inputPlayerName.value) inputPlayerName.value = name;
      ensureAudio(); showNicknameError('');
      if (window.RummiAuth && window.RummiAuth.isMember()) window.RummiAuth.logout();
      sessionStorage.setItem(STORAGE_GUEST_KEY, name);
      myPlayerName = name; localStorage.setItem(STORAGE_NAME_KEY, name); lobbyMyName.textContent = name; hasEnteredLobby = true;
      if (!socket) { nicknameModal.classList.add('hidden'); chatLobbyModal.classList.remove('hidden'); renderAllLobbyMessages([]); return; }
      socket.emit('lobby:enter', { name, sessionId, authToken: '' }, (res) => {
        if (res && res.error) {
          sessionStorage.removeItem(STORAGE_GUEST_KEY);
          hasEnteredLobby = false;
          if (isAutoRestore) {
            chatLobbyModal.classList.add('hidden');
            nicknameModal.classList.remove('hidden');
            if (window.RummiAuth) window.RummiAuth.setAuthTab('guest');
          }
          showNicknameError(res.error);
          return;
        }
        nicknameModal.classList.add('hidden'); chatLobbyModal.classList.remove('hidden');
        renderLobbyUsers(res.users); renderOpenRooms(res.rooms); renderAllLobbyMessages(res.messages);
        setTimeout(() => inputChatMessage.focus(), 60);
      });
    }

    function joinRoomByCode(rawCode) {
      if (!socket) { showLobbyError('서버 연결이 필요합니다.'); return; }
      const code = String(rawCode || '').replace(/\D/g, '').slice(0, 4);
      if (code.length !== 4) { showLobbyError('4자리 숫자 코드를 입력해 주세요.'); return; }
      ensureAudio(); showLobbyError('');
      const authToken = window.RummiAuth ? window.RummiAuth.getToken() : '';
      socket.emit('room:join', { code, name: getCleanPlayerName(), sessionId, authToken }, (res) => {
        if (res && res.error) { showLobbyError(res.error); showToast(res.error, 'error'); }
        else if (res && res.isSpectator) showToast(`방 [${code}]에 관전자 모드로 입장했습니다.`, 'info');
      });
    }

    document.getElementById('btnEnterLobby')?.addEventListener('click', enterLobbyWithName);
    inputPlayerName?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); enterLobbyWithName(); } });
    document.getElementById('btnChangeNickname')?.addEventListener('click', () => {
      if (window.RummiAuth && window.RummiAuth.isMember()) {
        window.RummiAuth.openChangeNicknameModal();
        return;
      }
      chatLobbyModal.classList.add('hidden'); nicknameModal.classList.remove('hidden');
    });
    document.getElementById('btnOpenGameMenu').addEventListener('click', () => {
      showLobbyError('');
      if (state.phase === 'waiting') {
        openLobbyRightPanel('waitingModal');
        return;
      }
      const isOpening = gameMenuModal.classList.contains('hidden');
      if (isOpening) {
        openLobbyRightPanel('gameMenuModal');
        if (socket && socket.connected) {
          socket.emit('lobby:getRooms', {}, (res) => { if (res && res.ok) { renderLobbyUsers(res.users); renderOpenRooms(res.rooms); } });
        }
      } else {
        closeLobbyRightPanel('gameMenuModal');
      }
    });
    document.getElementById('btnCloseGameMenu').addEventListener('click', () => closeLobbyRightPanel('gameMenuModal'));
    document.getElementById('btnMobileOpenRooms')?.addEventListener('click', () => {
      openLobbyRightPanel('mobileRoomsModal');
      if (socket && socket.connected) {
        socket.emit('lobby:getRooms', {}, (res) => { if (res && res.ok) { renderLobbyUsers(res.users); renderOpenRooms(res.rooms); } });
      }
    });
    document.getElementById('btnCloseMobileRooms')?.addEventListener('click', () => closeLobbyRightPanel('mobileRoomsModal'));
    document.getElementById('btnMobileRefreshRooms')?.addEventListener('click', () => {
      if (!socket) return;
      socket.emit('lobby:getRooms', {}, (res) => { if (res && res.ok) { renderLobbyUsers(res.users); renderOpenRooms(res.rooms); showToast('방 목록을 새로고침했습니다.'); } });
    });
    document.getElementById('btnMobileOpenUsers')?.addEventListener('click', () => {
      openLobbyRightPanel('mobileUsersModal');
      if (socket && socket.connected) {
        socket.emit('lobby:getRooms', {}, (res) => { if (res && res.ok) { renderLobbyUsers(res.users); renderOpenRooms(res.rooms); } });
      }
    });
    document.getElementById('btnCloseMobileUsers')?.addEventListener('click', () => closeLobbyRightPanel('mobileUsersModal'));
    document.getElementById('btnRefreshRooms').addEventListener('click', () => {
      if (!socket) return;
      socket.emit('lobby:getRooms', {}, (res) => { if (res && res.ok) { renderLobbyUsers(res.users); renderOpenRooms(res.rooms); showToast('방 목록을 새로고침했습니다.'); } });
    });

    document.querySelectorAll('.count-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedMaxPlayers = parseInt(btn.dataset.count, 10);
        document.querySelectorAll('.count-opt').forEach((b) => {
          const active = parseInt(b.dataset.count, 10) === selectedMaxPlayers;
          b.className = active
            ? 'count-opt py-2 rounded-lg font-extrabold text-xs border transition bg-amber-400 border-amber-200 text-slate-950 shadow-lg'
            : 'count-opt py-2 rounded-lg font-extrabold text-xs border transition bg-blue-950/80 border-blue-700 text-blue-200 hover:bg-blue-900';
        });
      });
    });

    lobbyChatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = inputChatMessage.value.trim();
      if (!text) return;
      inputChatMessage.value = '';
      if (!socket) { appendLobbyChatMessage({ type: 'chat', senderName: myPlayerName || '플레이어', sessionId, text, timestamp: Date.now() }, true); return; }
      socket.emit('lobby:chat', { text }, (res) => { if (res && res.error) showToast(res.error, 'error'); });
    });

    let selectedGoldStake = 100;
    document.querySelectorAll('.stake-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedGoldStake = parseInt(btn.dataset.stake, 10) || 100;
        document.querySelectorAll('.stake-opt').forEach((b) => {
          const active = parseInt(b.dataset.stake, 10) === selectedGoldStake;
          b.className = active
            ? 'stake-opt py-1.5 rounded-lg font-bold text-[11px] border transition bg-yellow-400 border-yellow-200 text-slate-950 shadow'
            : 'stake-opt py-1.5 rounded-lg font-bold text-[11px] border transition bg-blue-950/80 border-blue-700 text-blue-200 hover:bg-blue-900';
        });
      });
    });

    let selectedTurnSeconds = 40;
    document.querySelectorAll('.turnsec-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedTurnSeconds = parseInt(btn.dataset.turnsec, 10) || 40;
        document.querySelectorAll('.turnsec-opt').forEach((b) => {
          const active = parseInt(b.dataset.turnsec, 10) === selectedTurnSeconds;
          b.className = active
            ? 'turnsec-opt py-1.5 rounded-lg font-bold text-[11px] border transition bg-sky-400 border-sky-200 text-slate-950 shadow'
            : 'turnsec-opt py-1.5 rounded-lg font-bold text-[11px] border transition bg-blue-950/80 border-blue-700 text-blue-200 hover:bg-blue-900';
        });
      });
    });

    document.getElementById('btnCreateRoom').addEventListener('click', () => {
      if (!socket) { showLobbyError('서버 연결이 필요합니다.'); return; }
      ensureAudio(); showLobbyError('');
      const authToken = window.RummiAuth ? window.RummiAuth.getToken() : '';
      socket.emit('room:create', { name: getCleanPlayerName(), maxPlayers: selectedMaxPlayers, goldStake: selectedGoldStake, turnSeconds: selectedTurnSeconds, sessionId, authToken }, (res) => { if (res && res.error) showLobbyError(res.error); });
    });
    const btnJoinRoomEl = document.getElementById('btnJoinRoom');
    if (btnJoinRoomEl && inputRoomCode) {
      btnJoinRoomEl.addEventListener('click', () => joinRoomByCode(inputRoomCode.value));
      inputRoomCode.addEventListener('input', () => { inputRoomCode.value = inputRoomCode.value.replace(/\D/g, '').slice(0, 4); });
    }
    document.getElementById('btnCopyCode').addEventListener('click', () => {
      if (!state.code) return;
      const ta = document.createElement('textarea');
      ta.value = state.code; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); showToast(`방 코드 ${state.code} 복사됨!`, 'success'); } catch (_e) {}
      document.body.removeChild(ta);
    });

    document.querySelectorAll('.mode-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!socket) return;
        const nextMode = btn.dataset.mode === 'tournament' ? 'tournament' : 'practice';
        state.gameMode = nextMode;
        renderWaitingRoom();
        socket.emit('room:setMode', { gameMode: nextMode }, (res) => {
          if (res && res.error) showToast(res.error, 'error');
        });
      });
    });

    document.getElementById('btnStartRoom').addEventListener('click', () => {
      if (!socket) return; ensureAudio();
      socket.emit('room:start', { fillWithAI: false, gameMode: state.gameMode }, (res) => { if (res && res.error) showToast(res.error, 'error'); });
    });
    document.getElementById('btnStartWithAI').addEventListener('click', () => {
      if (!socket) return; ensureAudio();
      socket.emit('room:start', { fillWithAI: true, gameMode: state.gameMode }, (res) => { if (res && res.error) showToast(res.error, 'error'); });
    });

    function startChallengeMode(goldStake = 100) {
      if (!socket) { showToast('서버 연결이 필요합니다.', 'error'); return; }
      ensureAudio();
      const authToken = window.RummiAuth ? window.RummiAuth.getToken() : '';
      const playerName = getCleanPlayerName();
      socket.emit('challenge:start', { name: playerName, goldStake, sessionId, authToken }, (res) => {
        if (res && res.error) { showToast(res.error, 'error'); return; }
        nicknameModal.classList.add('hidden');
        chatLobbyModal.classList.add('hidden');
        gameMenuModal.classList.add('hidden');
      });
    }

    const LOBBY_RIGHT_PANEL_IDS = ['gameMenuModal', 'waitingModal', 'leaderboardModal', 'challengeModal', 'mobileRoomsModal', 'mobileUsersModal'];
    function closeAllLobbyRightPanels(exceptId = null) {
      LOBBY_RIGHT_PANEL_IDS.forEach((id) => {
        if (id === exceptId) return;
        document.getElementById(id)?.classList.add('hidden');
      });
    }
    function openLobbyRightPanel(panelId) {
      closeAllLobbyRightPanels(panelId);
      document.getElementById(panelId)?.classList.remove('hidden');
    }
    function closeLobbyRightPanel(panelId) {
      document.getElementById(panelId)?.classList.add('hidden');
      if (state.phase === 'waiting' && panelId !== 'waitingModal') {
        document.getElementById('waitingModal')?.classList.remove('hidden');
      }
    }
    window.RummiLobbyPanels = {
      open: openLobbyRightPanel,
      close: closeLobbyRightPanel,
      closeAll: closeAllLobbyRightPanels,
    };

    let tournamentCountdownInterval = null;
    function ensureTournamentCountdownTimer() {
      if (tournamentCountdownInterval) return;
      tournamentCountdownInterval = setInterval(() => {
        const now = Date.now();
        let active = false;
        const graceEl = document.getElementById('waitingNoShowGraceBanner');
        if (graceEl && state.phase === 'waiting' && state.noShowGraceDeadline) {
          const remSec = Math.max(0, Math.ceil((state.noShowGraceDeadline - now) / 1000));
          const mm = Math.floor(remSec / 60);
          const ss = String(remSec % 60).padStart(2, '0');
          graceEl.textContent = remSec > 0
            ? `⏰ 노쇼 유예 남은 시간: ${mm}분 ${ss}초 (시간 종료 시 미입장자는 기권 후 AI 대타로 자동 시작)`
            : '⏰ 유예 시간이 종료되어 자동으로 경기를 시작합니다...';
          if (remSec > 0) active = true;
        }
        const nextEl = document.getElementById('gameOverAutoNextBanner');
        if (nextEl && state.phase === 'gameover' && state.nextSetAutoDeadline) {
          const remSec = Math.max(0, Math.ceil((state.nextSetAutoDeadline - now) / 1000));
          nextEl.textContent = remSec > 0
            ? `⏰ ${remSec}초 후 자동으로 다음 세트가 시작됩니다`
            : '⏰ 다음 세트를 자동으로 시작합니다...';
          if (remSec > 0) active = true;
        }
        const closeEl = document.getElementById('gameOverAutoCloseBanner');
        if (closeEl && state.phase === 'gameover' && state.roomAutoCloseDeadline) {
          const remSec = Math.max(0, Math.ceil((state.roomAutoCloseDeadline - now) / 1000));
          if (state.isChallengeRoom) {
            if (Number(state.challengeStreak || 0) >= 4) {
              const mm = Math.floor(remSec / 60);
              const ss = String(remSec % 60).padStart(2, '0');
              closeEl.textContent = remSec > 0
                ? `☕ 4연승 챌린지 성공! ${mm}분 ${ss}초 후 방이 자동 종료됩니다.`
                : '☕ 방을 종료하고 대기실로 이동합니다...';
            } else {
              closeEl.textContent = remSec > 0
                ? `⏰ AI 승리! ${remSec}초 후 방이 자동 종료됩니다. (다시 도전 시 계속 진행)`
                : '☕ 방을 종료하고 대기실로 이동합니다...';
            }
          } else {
            closeEl.textContent = remSec > 0
              ? `🏁 모든 세트가 종료되었습니다! ${remSec}초 후 방이 자동 종료되어 대기실로 이동합니다.`
              : '🏁 방을 종료하고 대기실로 이동합니다...';
          }
          if (remSec > 0) active = true;
        }
        if (!active) {
          clearInterval(tournamentCountdownInterval);
          tournamentCountdownInterval = null;
        }
      }, 1000);
    }

    function leaveToLobby(emitLeave = true) {
      if (emitLeave && socket) socket.emit('room:leave');
      clearTileAnimations();
      stopVictoryEffects(); pendingServerState = null; resyncInFlight = false; endTurnInFlight = false; redealDecisionInFlight = false;
      forceResetInteraction(); clearLifted();
      inGameChatLoadedCode = null; inGameChatUserMinimized = false; roomChatHistory = []; roomUnreadCount = 0; globalUnreadCount = 0;
      state.code = null; state.phase = 'lobby'; state.gameMode = 'practice'; state.isChallengeRoom = false; state.challengeStreak = 0; state.currentSetNumber = 1; state.rotationInfo = null;
      state.sniperHint = null;
      document.getElementById('challengeHudBadge')?.classList.add('hidden');
      state.redealInfo = null;
      state.isSpectator = false; state.spectatorViewingIdx = 0; state.spectatorCount = 0; state.spectators = [];
      state.prevRecentAITileIds = new Set(); state.newlyHighlightedAIIds = new Set();
      state.peakViewCols = 0; state.peakViewRows = 0; state.lockedMaxCellW = Infinity; state.lastLayoutAvailW = 0; state.lastLayoutAvailH = 0;
      showChatLobbyView();
    }

    // ==================== REPLAY PLAYER ====================
    const replayPlayer = {
      active: false,
      playing: false,
      speed: 0.5,
      frameIdx: 0,
      timer: null,
      data: null,
      frames: [],
    };

    function decodeReplayColor(ch) {
      if (ch === 'r') return 'red';
      if (ch === 'b') return 'blue';
      if (ch === 'k') return 'black';
      if (ch === 'o') return 'orange';
      return 'joker';
    }

    function stopReplayTimer() {
      if (replayPlayer.timer) {
        clearTimeout(replayPlayer.timer);
        replayPlayer.timer = null;
      }
    }

    function updateReplayControlsUI() {
      const total = replayPlayer.frames.length;
      const idx = replayPlayer.frameIdx;
      const curFrame = replayPlayer.frames[idx] || null;
      const btnPP = document.getElementById('btnReplayPlayPause');
      const btnSpd = document.getElementById('btnReplaySpeed');
      const scrubber = document.getElementById('replayScrubber');
      const stepEl = document.getElementById('replayStepText');
      const actEl = document.getElementById('replayActionText');
      if (btnPP) btnPP.textContent = replayPlayer.playing ? '⏸ 정지' : (idx >= total - 1 ? '↻ 다시' : '▶ 재생');
      if (btnSpd) btnSpd.textContent = `${replayPlayer.speed}x`;
      if (scrubber) {
        scrubber.max = String(Math.max(0, total - 1));
        scrubber.value = String(idx);
      }
      if (stepEl) stepEl.textContent = `${idx + 1} / ${total}`;
      if (actEl) actEl.textContent = curFrame ? (curFrame.msg || '') : '';
    }

    function scheduleNextReplayTick() {
      stopReplayTimer();
      if (!replayPlayer.active || !replayPlayer.playing) return;
      if (replayPlayer.frameIdx >= replayPlayer.frames.length - 1) {
        replayPlayer.playing = false;
        updateReplayControlsUI();
        return;
      }
      const delayMs = replayPlayer.speed === 3 ? 450 : (replayPlayer.speed === 2 ? 850 : (replayPlayer.speed === 1 ? 1500 : 3000));
      replayPlayer.timer = setTimeout(() => {
        if (!replayPlayer.active || !replayPlayer.playing) return;
        applyReplayFrame(replayPlayer.frameIdx + 1, true);
        scheduleNextReplayTick();
      }, delayMs);
    }

    function applyReplayFrame(index, withSound = false) {
      const frames = replayPlayer.frames;
      if (!frames || frames.length === 0) return;
      const clamped = Math.max(0, Math.min(frames.length - 1, Number(index) || 0));
      replayPlayer.frameIdx = clamped;
      const f = frames[clamped];

      const board = Array.from({ length: GRID_ROWS }, () => Array(GRID_COLS).fill(null));
      let tileIdSeq = 1;
      (f.b || []).forEach((cell) => {
        const [r, c, colCh, num] = cell;
        if (r >= 0 && r < GRID_ROWS && c >= 0 && c < GRID_COLS) {
          const isJoker = colCh === 'j';
          board[r][c] = {
            id: tileIdSeq++,
            color: decodeReplayColor(colCh),
            num: isJoker ? 0 : Number(num || 0),
            isJoker,
          };
        }
      });

      const basePlayers = (replayPlayer.data && Array.isArray(replayPlayer.data.players)) ? replayPlayer.data.players : [];
      const racks = Array.isArray(f.r) ? f.r : [];
      const regs = Array.isArray(f.reg) ? f.reg : [];
      state.players = basePlayers.map((bp, idx) => {
        const rawRack = Array.isArray(racks[idx]) ? racks[idx] : [];
        const rackTiles = rawRack.map((pair) => {
          const [colCh, num] = pair;
          const isJoker = colCh === 'j';
          return {
            id: tileIdSeq++,
            color: decodeReplayColor(colCh),
            num: isJoker ? 0 : Number(num || 0),
            isJoker,
          };
        });
        return {
          sessionId: `replay_p_${idx}`,
          name: bp.name || `플레이어 ${idx + 1}`,
          isAI: Boolean(bp.isAI),
          avatarId: bp.avatarId || null,
          connected: true,
          hasLeft: false,
          aiTakeover: false,
          hasMelded: Boolean(regs[idx]),
          tileCount: rackTiles.length,
          rack: rackTiles,
        };
      });

      if (state.spectatorViewingIdx >= state.players.length) state.spectatorViewingIdx = 0;
      state.board = board;
      state.currentPlayerIndex = Number(f.ti || 0);
      state.poolCount = Number(f.p || 0);
      state.timeLeft = TURN_SECONDS;
      state.finalRoundTurnsLeft = null;
      state.redealInfo = null;

      if (withSound) {
        if (f.a === 'play') playClack(true);
        else if (f.a === 'draw') playClack(false);
        else if (f.a === 'gameover') playSuccessChord();
      }

      renderAll();
      updateReplayControlsUI();
    }

    function exitReplayMode() {
      stopReplayTimer();
      replayPlayer.active = false;
      replayPlayer.playing = false;
      replayPlayer.data = null;
      replayPlayer.frames = [];
      replayPlayer.frameIdx = 0;
      state.isReplayMode = false;
      leaveToLobby(false);
      if (window.RummiAuth && typeof window.RummiAuth.openLeaderboardModal === 'function') {
        window.RummiAuth.openLeaderboardModal('history');
      }
    }

    async function openReplayById(historyId) {
      if (!historyId) return;
      try {
        showToast('🎬 리플레이 데이터를 불러오는 중...', 'info');
        const res = await fetch(`/api/auth/history/${encodeURIComponent(historyId)}/replay`);
        const json = await res.json();
        if (!res.ok || !json.replay || !Array.isArray(json.replay.frames) || json.replay.frames.length === 0) {
          showToast(json.error || '리플레이 데이터가 없습니다.', 'error');
          return;
        }
        stopReplayTimer();
        clearTileAnimations();
        forceResetInteraction();
        clearLifted();
        closeAllLobbyRightPanels();
        chatLobbyModal.classList.add('hidden');
        nicknameModal.classList.add('hidden');
        gameMenuModal.classList.add('hidden');
        waitingModal.classList.add('hidden');
        gameOverModal.classList.add('hidden');

        replayPlayer.active = true;
        replayPlayer.playing = true;
        replayPlayer.speed = 0.5;
        replayPlayer.data = json.replay;
        replayPlayer.frames = json.replay.frames;
        replayPlayer.frameIdx = 0;

        state.isReplayMode = true;
        state.isSpectator = true;
        state.spectatorViewingIdx = 0;
        state.spectatorCount = 0;
        state.spectators = [];
        state.myPlayerIndex = -1;
        state.hostSessionId = null;
        state.code = json.replay.roomCode || '----';
        state.gameMode = json.replay.gameMode || 'practice';
        state.currentSetNumber = Number(json.replay.setNumber || 1);
        state.rotationInfo = null;
        state.phase = 'playing';
        state.peakViewCols = 0; state.peakViewRows = 0; state.lockedMaxCellW = Infinity;
        state.lastLayoutAvailW = 0; state.lastLayoutAvailH = 0;

        applyReplayFrame(0, false);
        scheduleNextReplayTick();
      } catch (err) {
        showToast('리플레이를 불러오지 못했습니다: ' + (err.message || ''), 'error');
      }
    }

    document.getElementById('btnReplayFirst')?.addEventListener('click', () => {
      if (!replayPlayer.active) return;
      replayPlayer.playing = false; stopReplayTimer();
      applyReplayFrame(0, false);
    });
    document.getElementById('btnReplayPrev')?.addEventListener('click', () => {
      if (!replayPlayer.active) return;
      replayPlayer.playing = false; stopReplayTimer();
      applyReplayFrame(replayPlayer.frameIdx - 1, false);
    });
    document.getElementById('btnReplayNext')?.addEventListener('click', () => {
      if (!replayPlayer.active) return;
      replayPlayer.playing = false; stopReplayTimer();
      applyReplayFrame(replayPlayer.frameIdx + 1, true);
    });
    document.getElementById('btnReplayLast')?.addEventListener('click', () => {
      if (!replayPlayer.active) return;
      replayPlayer.playing = false; stopReplayTimer();
      applyReplayFrame(replayPlayer.frames.length - 1, false);
    });
    document.getElementById('btnReplayPlayPause')?.addEventListener('click', () => {
      if (!replayPlayer.active) return;
      if (replayPlayer.playing) {
        replayPlayer.playing = false; stopReplayTimer();
        updateReplayControlsUI();
      } else {
        if (replayPlayer.frameIdx >= replayPlayer.frames.length - 1) {
          applyReplayFrame(0, false);
        }
        replayPlayer.playing = true;
        updateReplayControlsUI();
        scheduleNextReplayTick();
      }
    });
    document.getElementById('btnReplaySpeed')?.addEventListener('click', () => {
      if (!replayPlayer.active) return;
      replayPlayer.speed = replayPlayer.speed === 0.5 ? 1 : (replayPlayer.speed === 1 ? 2 : (replayPlayer.speed === 2 ? 3 : 0.5));
      updateReplayControlsUI();
      if (replayPlayer.playing) scheduleNextReplayTick();
    });
    document.getElementById('replayScrubber')?.addEventListener('input', (e) => {
      if (!replayPlayer.active) return;
      replayPlayer.playing = false; stopReplayTimer();
      applyReplayFrame(parseInt(e.target.value, 10) || 0, false);
    });
    document.getElementById('btnReplayExit')?.addEventListener('click', () => {
      if (replayPlayer.active) exitReplayMode();
    });

    function handleLeaveRoomClick() {
      if (state.isReplayMode) {
        exitReplayMode();
        return;
      }
      if (state.phase === 'playing' && !state.isSpectator) {
        openConfirmModal({ title: '방 떠나기', desc: '방을 떠나면 컴퓨터가 이어서 플레이하며, 다시 입장하면 내 게임을 계속 이어할 수 있습니다. 떠나시겠습니까?', okText: '방 떠나기', okClass: 'bg-amber-400 hover:bg-amber-300 text-slate-950', onConfirm: () => leaveToLobby(true) });
      } else leaveToLobby(true);
    }

    function handleCloseRoomClick() {
      if (state.hostSessionId !== sessionId) return;
      openConfirmModal({
        title: '방 종료 (개설자 전용)',
        desc: '방을 종료하면 현재 참여 중인 모든 플레이어와 관전자가 클럽으로 이동하며 방이 삭제됩니다. 종료하시겠습니까?',
        okText: '방 종료',
        okClass: 'bg-rose-500 hover:bg-rose-400 text-white',
        onConfirm: () => { if (socket) socket.emit('room:close', {}, (res) => { if (res && res.error) showToast(res.error, 'error'); }); },
      });
    }

    btnInGameChat.addEventListener('click', togglePersistentChat);
    document.getElementById('btnCloseInGameChat').addEventListener('click', () => closePersistentChat(true));
    btnToggleChatMode.addEventListener('click', () => applyChatDisplayMode(chatDisplayMode === 'floating' ? 'split' : 'floating'));
    tabRoomChat.addEventListener('click', () => setActiveChatTab('room'));
    tabGlobalChat.addEventListener('click', () => setActiveChatTab('global'));
    inGameChatPeek.addEventListener('click', () => { setActiveChatTab('room'); openPersistentChat(true); });
    inGameChatForm.addEventListener('submit', (e) => { e.preventDefault(); const t = inputInGameChat.value.trim(); if (!t) return; inputInGameChat.value = ''; sendActivePersistentChat(t); });
    document.querySelectorAll('.quick-chat-emoji').forEach((btn) => btn.addEventListener('click', () => sendActivePersistentChat(btn.dataset.quickEmoji)));

    document.getElementById('btnInGameTournamentStatus')?.addEventListener('click', () => {
      if (window.RummiTournament && typeof window.RummiTournament.openModal === 'function') {
        window.RummiTournament.openModal(state.isInstantTournament ? 'instant' : 'bracket');
      }
    });
    btnLeaveRoom.addEventListener('click', handleLeaveRoomClick);
    btnCloseRoom.addEventListener('click', handleCloseRoomClick);
    btnCloseRoomWaiting.addEventListener('click', handleCloseRoomClick);
    btnCloseRoomGameOver.addEventListener('click', handleCloseRoomClick);
    document.getElementById('btnLeaveWaiting').addEventListener('click', () => leaveToLobby(true));
    document.getElementById('btnBackToLobby').addEventListener('click', () => leaveToLobby(true));
    document.getElementById('btnPlayAgain').addEventListener('click', () => {
      if (!socket) return; ensureAudio();
      socket.emit('game:playAgain', {}, (res) => { if (res && res.error) showToast(res.error, 'error'); });
    });

    document.getElementById('btnSound').addEventListener('click', () => {
      const enabled = window.RummiAudio.toggle();
      document.getElementById('soundIcon').textContent = enabled ? '🔊' : '🔇';
    });

    btnSortRun.addEventListener('click', sortRackByRun);
    btnSortGroup.addEventListener('click', sortRackByGroup);
    btnCancelLifted.addEventListener('click', clearLifted);
    document.getElementById('btnResetTurn')?.addEventListener('click', () => {
      if (!socket || !isMyTurn() || !state.hasBoardChanged || endTurnInFlight) return;
      forceResetInteraction();
      socket.emit('game:resetTurn', {}, (res) => {
        if (res && res.error) showToast(res.error, 'error');
        else showToast('이번 턴에 움직인 패를 모두 되돌렸습니다.', 'info');
      });
    });

    btnEndTurn.addEventListener('click', () => {
      if (!socket || !isMyTurn() || endTurnInFlight) return;
      ensureAudio();
      if (interact.active) forceResetInteraction();
      endTurnInFlight = true;
      const turnAtEmit = state.currentPlayerIndex;
      const unlockTimer = setTimeout(() => { endTurnInFlight = false; }, 3000);
      socket.emit('game:endTurn', {}, (res) => {
        clearTimeout(unlockTimer); endTurnInFlight = false;
        if (res && res.error) { playErrorBuzz(); showToast(res.error, 'error'); }
        else {
          if (res && res.action === 'confirm') playSuccessChord();
          else if (!res || res.action !== 'draw') playClack(false);
          setTimeout(() => { if (state.phase === 'playing' && state.currentPlayerIndex === turnAtEmit) requestRoomResync(); }, 600);
        }
      });
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { clearLifted(); closeConfirmModal(); gameMenuModal.classList.add('hidden'); }
    });
    window.addEventListener('contextmenu', (e) => { if (interact.active) e.preventDefault(); });
    document.addEventListener('selectstart', (e) => { if (interact.active) e.preventDefault(); });
    document.addEventListener('dragstart', (e) => e.preventDefault());
    window.addEventListener('blur', () => { if (interact.active) forceResetInteraction(); });

    function handleViewportReflow() {
      if (interact.active) return;
      try { window.scrollTo(0, 1); } catch (_e) {}
      updateLayoutMode();
      if (state.phase === 'playing' || state.phase === 'gameover') renderAll();
      else computeBoardDimensions(false);
    }

    // ==================== LOBBY BULLETIN BOARD ====================
    let editingBoardPostId = null;
    let cachedBoardPosts = [];

    function resetBoardWriteForm() {
      editingBoardPostId = null;
      const titleInp = document.getElementById('inputBoardTitle');
      const contentInp = document.getElementById('inputBoardContent');
      const submitBtn = document.getElementById('btnSubmitBoardPost');
      if (titleInp) titleInp.value = '';
      if (contentInp) contentInp.value = '';
      if (submitBtn) submitBtn.textContent = '등록하기';
      document.getElementById('boardWriteForm')?.classList.add('hidden');
    }

    async function loadBoardPosts() {
      const listEl = document.getElementById('boardPostsList');
      if (!listEl) return;
      try {
        const res = await fetch('/api/board/posts');
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '게시판 조회 실패');
        const posts = Array.isArray(data.posts) ? data.posts : [];
        cachedBoardPosts = posts;
        const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
        if (posts.length === 0) {
          listEl.innerHTML = '<div class="py-12 text-center text-xs text-blue-200/70">아직 등록된 글이 없습니다. 첫 글을 남겨보세요!</div>';
          return;
        }
        listEl.innerHTML = posts.map((p) => {
          const canManage = p.authorMemberId
            ? Boolean(member && member.id === p.authorMemberId)
            : Boolean(p.authorSessionId && p.authorSessionId === sessionId);
          const dateStr = p.createdAt
            ? new Date(p.createdAt).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
            : '';
          const editedTag = p.updatedAt ? ' <span class="text-[10px] text-sky-300/75">(수정됨)</span>' : '';
          const authorBadge = p.isMember
            ? `<span class="text-amber-300 font-bold">👤 ${escapeHtml(p.authorName)}</span>`
            : `<span class="text-sky-200 font-bold">🚀 ${escapeHtml(p.authorName)} <span class="text-[10px] text-blue-300/70">(게스트)</span></span>`;
          return `
            <div class="p-3.5 rounded-2xl bg-slate-950/65 border border-blue-500/30 space-y-1.5">
              <div class="flex items-start justify-between gap-2">
                <div class="font-black text-sm text-white break-words">${escapeHtml(p.title)}</div>
                ${canManage ? `
                  <div class="flex items-center gap-1 shrink-0">
                    <button type="button" data-board-edit="${escapeHtml(p.id)}" class="px-2 py-0.5 rounded-lg bg-sky-600/85 hover:bg-sky-500 text-white font-bold text-[10px] transition">✏️ 수정</button>
                    <button type="button" data-board-delete="${escapeHtml(p.id)}" class="px-2 py-0.5 rounded-lg bg-rose-600/85 hover:bg-rose-500 text-white font-bold text-[10px] transition">🗑️ 삭제</button>
                  </div>
                ` : ''}
              </div>
              <div class="flex items-center gap-2 text-[11px] text-blue-200/75">
                ${authorBadge}
                ${dateStr ? `<span>· ${escapeHtml(dateStr)}${editedTag}</span>` : ''}
              </div>
              <div class="text-xs sm:text-sm text-blue-100/95 whitespace-pre-line break-words leading-relaxed pt-1 border-t border-blue-500/20">${escapeHtml(p.content)}</div>
            </div>
          `;
        }).join('');

        listEl.querySelectorAll('[data-board-edit]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-board-edit');
            const post = cachedBoardPosts.find((x) => x.id === id);
            if (!post) return;
            editingBoardPostId = id;
            const form = document.getElementById('boardWriteForm');
            const titleInp = document.getElementById('inputBoardTitle');
            const contentInp = document.getElementById('inputBoardContent');
            const submitBtn = document.getElementById('btnSubmitBoardPost');
            if (titleInp) titleInp.value = post.title || '';
            if (contentInp) contentInp.value = post.content || '';
            if (submitBtn) submitBtn.textContent = '수정 저장';
            if (form) form.classList.remove('hidden');
            titleInp?.focus();
          });
        });

        listEl.querySelectorAll('[data-board-delete]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-board-delete');
            if (!id || !confirm('이 게시글을 삭제하시겠습니까?')) return;
            btn.disabled = true;
            try {
              const headers = { 'Content-Type': 'application/json', 'x-session-id': sessionId };
              const token = window.RummiAuth ? window.RummiAuth.getToken() : '';
              if (token) headers.Authorization = `Bearer ${token}`;
              const delRes = await fetch(`/api/board/posts/${encodeURIComponent(id)}`, {
                method: 'DELETE',
                headers,
                body: JSON.stringify({ sessionId }),
              });
              const delJson = await delRes.json().catch(() => ({}));
              if (!delRes.ok) throw new Error(delJson.error || '삭제 실패');
              if (editingBoardPostId === id) resetBoardWriteForm();
              showToast('게시글이 삭제되었습니다.', 'info');
              await loadBoardPosts();
            } catch (err) {
              showToast(err.message, 'error');
              btn.disabled = false;
            }
          });
        });
      } catch (err) {
        listEl.innerHTML = `<div class="py-8 text-center text-xs text-rose-300">${escapeHtml(err.message)}</div>`;
      }
    }

    document.getElementById('btnOpenBoard')?.addEventListener('click', () => {
      document.getElementById('boardModal')?.classList.remove('hidden');
      loadBoardPosts();
    });
    document.getElementById('btnCloseBoardModal')?.addEventListener('click', () => {
      resetBoardWriteForm();
      document.getElementById('boardModal')?.classList.add('hidden');
    });
    document.getElementById('btnRefreshBoard')?.addEventListener('click', loadBoardPosts);
    document.getElementById('btnToggleBoardWrite')?.addEventListener('click', () => {
      const form = document.getElementById('boardWriteForm');
      if (!form) return;
      if (editingBoardPostId) {
        resetBoardWriteForm();
        form.classList.remove('hidden');
        document.getElementById('inputBoardTitle')?.focus();
        return;
      }
      const willShow = form.classList.contains('hidden');
      form.classList.toggle('hidden', !willShow);
      if (willShow) document.getElementById('inputBoardTitle')?.focus();
    });
    document.getElementById('btnCancelBoardWrite')?.addEventListener('click', () => {
      resetBoardWriteForm();
    });
    document.getElementById('boardWriteForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const titleInp = document.getElementById('inputBoardTitle');
      const contentInp = document.getElementById('inputBoardContent');
      const submitBtn = document.getElementById('btnSubmitBoardPost');
      const title = (titleInp?.value || '').trim();
      const content = (contentInp?.value || '').trim();
      if (!title) { showToast('제목을 입력해 주세요.', 'error'); titleInp?.focus(); return; }
      if (!content) { showToast('내용을 입력해 주세요.', 'error'); contentInp?.focus(); return; }
      if (submitBtn) submitBtn.disabled = true;
      try {
        const headers = { 'Content-Type': 'application/json', 'x-session-id': sessionId };
        const token = window.RummiAuth ? window.RummiAuth.getToken() : '';
        if (token) headers.Authorization = `Bearer ${token}`;
        const isEdit = Boolean(editingBoardPostId);
        const url = isEdit
          ? `/api/board/posts/${encodeURIComponent(editingBoardPostId)}`
          : '/api/board/posts';
        const res = await fetch(url, {
          method: isEdit ? 'PUT' : 'POST',
          headers,
          body: JSON.stringify({ title, content, authorName: getCleanPlayerName(), sessionId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || (isEdit ? '수정 실패' : '등록 실패'));
        resetBoardWriteForm();
        showToast(isEdit ? '게시글이 수정되었습니다!' : '게시글이 등록되었습니다!', 'success');
        await loadBoardPosts();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    window.RummiGame = {
      enterLobbyAsAuthenticated,
      returnToAuthScreen,
      showToast,
      joinRoomByCode,
      startChallengeMode,
      openReplayById,
      getPlayerName: () => getCleanPlayerName(),
      getCurrentRoomCode: () => (state.phase !== 'lobby' ? state.code : null),
    };

    window.addEventListener('resize', handleViewportReflow);
    window.addEventListener('orientationchange', () => setTimeout(handleViewportReflow, 120));
    window.onload = async () => {
      updateFullscreenButtonUI();
      updateLayoutMode();
      computeBoardDimensions(false);
      if (window.RummiAuth) {
        window.RummiAuth.wireEvents();
        window.RummiAuth.setAuthTab('login');
        const restored = await window.RummiAuth.restoreSessionIfAny();
        if (restored) {
          enterLobbyAsAuthenticated(window.RummiAuth.getMember());
        } else {
          const savedGuestName = (sessionStorage.getItem(STORAGE_GUEST_KEY) || '').trim();
          if (savedGuestName) {
            enterLobbyWithName(savedGuestName);
          }
        }
      }
      if (window.RummiTournament) {
        window.RummiTournament.wireEvents();
      }
      if (window.RummiChallenge) {
        window.RummiChallenge.wireEvents();
      }
    };
  })();
