'use strict';

const {
  COLORS,
  COLOR_ORDER,
  GRID_COLS,
  GRID_ROWS,
  TURN_SECONDS,
  REDEAL_DECISION_SECONDS,
  MAX_CONSECUTIVE_REDEALS,
  AI_NAMES,
  AI_AVATAR_BY_NAME,
  AI_LEVEL_BY_NAME,
  ROTATION_PATTERNS,
  INITIAL_GOLD,
  GOLD_STAKES,
  CHALLENGE_WIN_GOLD_BONUS,
} = require('../config/constants');
const rules = require('./rules');
const {
  createDeck,
  createEmptyBoard,
  cloneBoard,
  cloneRack,
  getRackTiles,
  addTileToRack,
  drawTileFromPool,
  shuffleArray,
  rotatePlayersToWinner,
  pickAIPersona,
  getBoardGroups,
  hasBoardChangedFromSnapshot,
  evaluateTurnState,
  calcRackPenalty,
  sortInitialRack,
  organizeAIRackHumanLike,
  getIdenticalDuplicatePairs,
  verifyRackOrderOnly,
  verifyBoardAndRackMove,
} = rules;
const { createAIEngine } = require('./aiEngine');
const authService = require('../services/authService');
const db = require('../services/firebase');
const { COLLECTIONS } = db;
const { issueChallengeWinToken } = require('../routes/challengeRoutes');

function attachGameHandlers(io, options = {}) {
  let onTournamentSetFinished = typeof options.onTournamentSetFinished === 'function'
    ? options.onTournamentSetFinished
    : null;

  function setTournamentSetFinishedHandler(fn) {
    onTournamentSetFinished = typeof fn === 'function' ? fn : null;
  }

  let dalnimHintEnabled = true;
  db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global')
    .then((doc) => {
      if (doc && typeof doc.dalnimHintEnabled === 'boolean') {
        dalnimHintEnabled = doc.dalnimHintEnabled;
      }
    })
    .catch(() => {});

  function setDalnimHintEnabled(enabled) {
    dalnimHintEnabled = Boolean(enabled);
    for (const room of rooms.values()) {
      if (room.phase === 'playing' && room.players.some((p) => !p.isAI && String(p.name || '').trim() === '달님')) {
        broadcastRoom(room);
      }
    }
  }

  function matchTournamentPlayer(allowedPlayers, identity) {
    if (!Array.isArray(allowedPlayers)) return null;
    const cleanLower = String(identity?.name || '').trim().toLowerCase();
    return allowedPlayers.find((ap) => {
      if (identity?.memberId && ap.memberId && ap.memberId === identity.memberId) return true;
      const apName = String(ap.name || '').trim().toLowerCase();
      const apNick = String(ap.nickname || '').trim().toLowerCase();
      return (cleanLower && (apName === cleanLower || (apNick && apNick === cleanLower)));
    }) || null;
  }

  function getSeatIndexInTournament(room, player) {
    if (!room || !room.isTournamentRoom || !room.tournamentMeta || !Array.isArray(room.tournamentMeta.allowedPlayers)) {
      return 999;
    }
    const idx = room.tournamentMeta.allowedPlayers.findIndex((ap) => {
      if (player.tournamentParticipantId && ap.id === player.tournamentParticipantId) return true;
      if (!player.isAI && !ap.isAI && ap.memberId && player.memberId && ap.memberId === player.memberId) return true;
      return String(ap.name || '').trim().toLowerCase() === String(player.name || '').trim().toLowerCase();
    });
    return idx === -1 ? 999 : idx;
  }

  function syncEarliestStartOrderHost(room) {
    if (!room || !Array.isArray(room.players)) return;
    if (room.isTournamentRoom && room.phase === 'waiting') {
      room.players.sort((a, b) => getSeatIndexInTournament(room, a) - getSeatIndexInTournament(room, b));
    }
    const activeHumans = room.players.filter((p) => !p.isAI && !p.hasLeft && p.connected);
    if (activeHumans.length === 0) {
      if (room.isTournamentRoom) room.hostSessionId = null;
      return;
    }

    if (room.phase === 'waiting' || room.phase === 'playing') {
      room.hostSessionId = activeHumans[0].sessionId;
      return;
    }

    if (room.phase === 'gameover') {
      if (
        room.gameMode === 'tournament' &&
        room.players.length === 4 &&
        room.rotationState &&
        Array.isArray(room.rotationState.baseOrder) &&
        room.rotationState.baseOrder.length === 4
      ) {
        const finishedSets = Array.isArray(room.setScoreHistory) ? room.setScoreHistory.length : 0;
        const nextIdx = finishedSets % 4;
        const orderedSids = nextIdx === 0
          ? room.rotationState.baseOrder
          : ROTATION_PATTERNS[nextIdx].indices.map((i) => room.rotationState.baseOrder[i]);
        for (const sid of orderedSids) {
          const h = activeHumans.find((p) => p.sessionId === sid);
          if (h) {
            room.hostSessionId = h.sessionId;
            return;
          }
        }
      }
      if (room.lastWinnerSessionId && room.players.some((p) => p.sessionId === room.lastWinnerSessionId)) {
        const rotated = rotatePlayersToWinner([...room.players], room.lastWinnerSessionId);
        const firstHuman = rotated.find((p) => !p.isAI && !p.hasLeft && p.connected);
        if (firstHuman) {
          room.hostSessionId = firstHuman.sessionId;
          return;
        }
      }
      room.hostSessionId = activeHumans[0].sessionId;
    }
  }

  function isAllAITournamentRoom(room) {
    return Boolean(
      room &&
      room.isTournamentRoom &&
      room.tournamentMeta &&
      Array.isArray(room.tournamentMeta.allowedPlayers) &&
      room.tournamentMeta.allowedPlayers.length >= 2 &&
      room.tournamentMeta.allowedPlayers.every((p) => p.isAI)
    );
  }

  function createOrEnsureTournamentRoom(match, targetGames = 4) {
    if (!match || !match.id) return null;
    const desiredCode = String(match.roomCode || '').replace(/\D/g, '').slice(0, 4);
    if (desiredCode && rooms.has(desiredCode)) {
      const existing = rooms.get(desiredCode);
      if (existing.tournamentMeta && existing.tournamentMeta.matchId === match.id) {
        const goalExisting = Number(targetGames) || 4;
        existing.tournamentMeta.targetGames = goalExisting;
        if (
          isAllAITournamentRoom(existing) &&
          existing.phase === 'waiting' &&
          !existing.aiAutoPlayTimeout &&
          match.status !== 'completed' &&
          Number(match.setsPlayed || 0) < goalExisting
        ) {
          const alreadyPlayed = Array.isArray(existing.setScoreHistory) ? existing.setScoreHistory.length : 0;
          existing.aiAutoPlayTimeout = setTimeout(() => {
            existing.aiAutoPlayTimeout = null;
            if (rooms.get(existing.code) !== existing || existing.phase !== 'waiting' || existing.players.length < 2) return;
            startGameInRoom(existing, false, alreadyPlayed > 0, 'tournament');
            broadcastLobbyUpdate();
          }, 1500);
        }
        return existing;
      }
    }

    const code = (desiredCode && desiredCode.length === 4 && !rooms.has(desiredCode))
      ? desiredCode
      : rules.generateRoomCode(rooms);

    const baseRoundLabel = match.round === 3 ? '결승전' : `${match.round} 라운드`;
    const roundLabel = match.isInstant ? `[즉석] ${baseRoundLabel}` : baseRoundLabel;
    const allowedPlayers = (match.players || []).map((p) => ({
      id: p.id,
      name: p.name,
      nickname: p.nickname || '',
      memberId: p.memberId || null,
      isAI: Boolean(p.isAI),
    }));

    const initialAIPlayers = allowedPlayers
      .filter((p) => p.isAI)
      .map((p, idx) => {
        const baseName = String(p.name || '').replace(/\s*#\d+$/, '');
        const avatarId = AI_AVATAR_BY_NAME[p.name] || AI_AVATAR_BY_NAME[baseName] || Object.values(AI_AVATAR_BY_NAME)[idx % Object.values(AI_AVATAR_BY_NAME).length];
        return {
          sessionId: `tai-${p.id}`,
          socketId: null,
          name: p.name,
          memberId: authService.getAIMemberId(p.name) || null,
          tournamentParticipantId: p.id,
          avatarId,
          level: authService.getAILevel(p.name) || 1,
          coins: 0,
          isAI: true,
          connected: true,
          hasLeft: false,
          hasMelded: false,
          holdTurns: 0,
          recentPlayStreak: 0,
          rack: [],
        };
      });

    // 서버 재시작/복구 시 DB(match.results, match.setsPlayed)에 이미 완료된 세트 기록이 있으면 그대로 복원
    const prevSetsPlayed = Math.max(0, Number(match.setsPlayed || 0));
    const restoredSetHistory = [];
    const baseSeatSids = allowedPlayers.map((ap) => (ap.isAI ? `tai-${ap.id}` : `tpart-${ap.id}`));
    let restoredLastWinnerSid = null;

    if (prevSetsPlayed > 0 && allowedPlayers.length >= 2) {
      for (let sIdx = 0; sIdx < prevSetsPlayed; sIdx++) {
        const scoresBySessionId = {};
        const scoresByParticipantId = {};
        const scoresByName = {};
        let bestScore = -Infinity;
        let winSid = baseSeatSids[0];
        let winName = allowedPlayers[0].name;

        allowedPlayers.forEach((ap, pIdx) => {
          const sidKey = baseSeatSids[pIdx];
          const rObj = match.results ? match.results[ap.id] : null;
          let val = 0;
          if (rObj && Array.isArray(rObj.setScores) && typeof rObj.setScores[sIdx] === 'number') {
            val = rObj.setScores[sIdx];
          } else if (rObj && prevSetsPlayed === 1 && sIdx === 0 && typeof rObj.score === 'number') {
            val = rObj.score;
          }
          scoresBySessionId[sidKey] = val;
          scoresByParticipantId[ap.id] = val;
          scoresByName[ap.name] = val;
          if (val > bestScore) {
            bestScore = val;
            winSid = sidKey;
            winName = ap.name;
          }
        });

        restoredLastWinnerSid = winSid;
        restoredSetHistory.push({
          setNumber: sIdx + 1,
          winnerSessionId: winSid,
          winnerName: winName,
          scoresBySessionId,
          scoresByParticipantId,
          scoresByName,
        });
      }
    }

    const restoredRotationState = (prevSetsPlayed > 0 && allowedPlayers.length === 4)
      ? {
          cycle: Math.floor((prevSetsPlayed - 1) / 4) + 1,
          gameInCycle: ((prevSetsPlayed - 1) % 4) + 1,
          baseOrder: [...baseSeatSids],
        }
      : null;

    const room = {
      code,
      createdAt: Date.now(),
      phase: 'waiting',
      maxPlayers: Math.max(2, Math.min(4, allowedPlayers.length || 4)),
      aiDifficulty: 'pro',
      gameMode: 'tournament',
      isTournamentRoom: true,
      tournamentMeta: {
        matchId: match.id,
        isInstant: Boolean(match.isInstant),
        round: match.round,
        tableNumber: match.tableNumber,
        roundLabel,
        targetGames: Number(targetGames) || 4,
        allowedPlayers,
      },
      hostSessionId: null,
      players: initialAIPlayers,
      spectators: [],
      pool: [],
      board: createEmptyBoard(),
      currentPlayerIndex: 0,
      turnSnapshot: null,
      playedFromRackIds: new Set(),
      recentAITileIds: new Set(),
      consecutivePasses: 0,
      finalRoundJustTriggered: false,
      finalRoundTurnsLeft: null,
      finalRoundTriggerName: null,
      finalRoundTriggerSessionId: null,
      timeLeft: TURN_SECONDS,
      timerInterval: null,
      aiTimeout: null,
      aiStepTimeouts: [],
      redealState: null,
      redealCount: 0,
      redealInterval: null,
      redealTimeout: null,
      aiAutoPlayTimeout: null,
      noShowGraceDeadline: null,
      noShowGraceTimeout: null,
      noShowParticipantIds: new Set(),
      nextSetAutoDeadline: null,
      nextSetAutoTimeout: null,
      roomAutoCloseDeadline: null,
      cleanupTimeout: null,
      messages: [],
      gameOverData: null,
      setScoreHistory: restoredSetHistory,
      rotationState: restoredRotationState,
      lastPlayerSessionIds: prevSetsPlayed > 0 ? [...baseSeatSids] : [],
      lastWinnerSessionId: restoredLastWinnerSid,
    };

    rooms.set(code, room);
    broadcastLobbyUpdate();

    // 토너먼트: AI끼리만 배정된 테이블은 2초 후 자동 시작, 사람이 포함된 테이블은 3분 노쇼 유예 후 자동 시작
    const goal = Number(targetGames) || 4;
    const TOURNAMENT_NOSHOW_GRACE_MS = 3 * 60 * 1000;
    if (isAllAITournamentRoom(room) && match.status !== 'completed' && prevSetsPlayed < goal) {
      room.aiAutoPlayTimeout = setTimeout(() => {
        room.aiAutoPlayTimeout = null;
        if (rooms.get(room.code) !== room || room.phase !== 'waiting' || room.players.length < 2) return;
        startGameInRoom(room, false, prevSetsPlayed > 0, 'tournament');
        broadcastLobbyUpdate();
      }, 2000);
    } else if (!isAllAITournamentRoom(room) && match.status !== 'completed' && prevSetsPlayed < goal) {
      room.noShowGraceDeadline = Date.now() + TOURNAMENT_NOSHOW_GRACE_MS;
      room.noShowGraceTimeout = setTimeout(() => {
        room.noShowGraceTimeout = null;
        room.noShowGraceDeadline = null;
        if (rooms.get(room.code) !== room || room.phase !== 'waiting') return;
        startGameInRoom(room, false, prevSetsPlayed > 0, 'tournament');
        broadcastLobbyUpdate();
      }, TOURNAMENT_NOSHOW_GRACE_MS);
    }

    return room;
  }

  function removeTournamentRoomsForRound(roundNum = null, isInstantFilter = false) {
    for (const [code, room] of rooms.entries()) {
      if (!room.isTournamentRoom) continue;
      if (isInstantFilter !== null && Boolean(room.tournamentMeta?.isInstant) !== Boolean(isInstantFilter)) continue;
      if (roundNum === null || room.tournamentMeta?.round === roundNum) {
        closeRoomCompletely(room, isInstantFilter ? '토너먼트방이 초기화되었습니다.' : '관리자가 대회 대진표를 초기화하여 대회방이 종료되었습니다.');
      }
    }
  }
const rooms = new Map();
const lobbyUsers = new Map();
const activeMemberSockets = new Map(); // memberId -> { socketId, sessionId }
const recentEnterLog = new Map(); // nicknameLower -> timestamp (중복 입장 메시지 방지)
const lobbyMessages = [];
const MAX_LOBBY_MESSAGES = 60;

// ==================== LOBBY CHAT & ROOM LIST HELPERS ====================
const AI_DEFAULT_AVATARS = AI_AVATAR_BY_NAME;

function getLobbyUsersList() {
  const bySid = new Map();
  for (const u of lobbyUsers.values()) {
    bySid.set(u.sessionId, {
      sessionId: u.sessionId,
      name: u.name,
      isMember: Boolean(u.isMember),
      avatarId: u.avatarId || null,
      level: u.level || null,
      coins: typeof u.coins === 'number' ? u.coins : null,
    });
  }
  return Array.from(bySid.values());
}

function getPublicRoomsList() {
  const list = [];
  for (const room of rooms.values()) {
    const host = room.players.find((p) => p.sessionId === room.hostSessionId) || room.players[0];
    const spectatorCount = (room.spectators || []).filter((s) => s.connected).length;
    const rejoinablePlayers = room.players
      .filter((p) => !p.isAI && (p.hasLeft || !p.connected))
      .map((p) => ({ sessionId: p.sessionId, name: p.name }));
    const activePlayerSessionIds = room.players
      .filter((p) => !p.isAI)
      .map((p) => p.sessionId);
    const finishedSets = Array.isArray(room.setScoreHistory) ? room.setScoreHistory.length : 0;
    const currentSetNumber = room.phase === 'playing' ? finishedSets + 1 : Math.max(1, finishedSets);
    const targetSets = room.isTournamentRoom && room.tournamentMeta ? Number(room.tournamentMeta.targetGames || 4) : null;
    const isTournamentCompleted = Boolean(targetSets && room.phase === 'gameover' && finishedSets >= targetSets);
    if (isTournamentCompleted) continue;
    list.push({
      code: room.code,
      phase: room.phase,
      gameMode: room.gameMode || 'practice',
    isInstantTournament: Boolean(room.isTournamentRoom && room.tournamentMeta && room.tournamentMeta.isInstant),
      currentSetNumber,
      targetSets,
      isTournamentCompleted,
      isChallengeRoom: Boolean(room.isChallengeRoom),
      challengeStreak: room.isChallengeRoom ? Number(room.challengeStreak || 0) : 0,
      goldStake: Number(room.goldStake || 0),
      turnSeconds: getRoomTurnSeconds(room),
      isTournamentRoom: Boolean(room.isTournamentRoom),
      tournamentLabel: room.tournamentMeta ? `${room.tournamentMeta.roundLabel} ${room.tournamentMeta.tableNumber}번 테이블` : null,
      tournamentAssignedPlayers: room.isTournamentRoom && room.tournamentMeta && Array.isArray(room.tournamentMeta.allowedPlayers)
        ? room.tournamentMeta.allowedPlayers
            .filter((ap) => !ap.isAI)
            .map((ap) => ({ name: ap.name, nickname: ap.nickname || '', memberId: ap.memberId || null }))
        : [],
      hostName: room.isTournamentRoom && room.tournamentMeta
        ? `🏆 ${room.tournamentMeta.roundLabel} ${room.tournamentMeta.tableNumber}번 테이블`
        : (host ? host.name : '방장'),
      playerCount: room.players.length,
      maxPlayers: room.maxPlayers,
      spectatorCount,
      rejoinablePlayers,
      activePlayerSessionIds,
      createdAt: room.createdAt || 0,
    });
  }
  list.sort((a, b) => {
    if (a.phase === 'waiting' && b.phase !== 'waiting') return -1;
    if (a.phase !== 'waiting' && b.phase === 'waiting') return 1;
    return b.createdAt - a.createdAt;
  });
  return list;
}

function broadcastLobbyUpdate() {
  io.to('lobby').emit('lobby:update', {
    users: getLobbyUsersList(),
    rooms: getPublicRoomsList(),
  });
}

function withNimi(name) {
  const s = String(name || '').trim();
  return s.endsWith('님') ? `${s}이` : `${s}님이`;
}

function withBracketNimi(name) {
  const s = String(name || '').trim();
  return s.endsWith('님') ? `[${s}]이` : `[${s}]님이`;
}

function pushLobbyMessage(entry) {
  lobbyMessages.push(entry);
  if (lobbyMessages.length > MAX_LOBBY_MESSAGES) {
    lobbyMessages.splice(0, lobbyMessages.length - MAX_LOBBY_MESSAGES);
  }
  io.to('lobby').emit('lobby:chatMessage', entry);
}

function pushLobbySystemMessage(text, roomCode = null) {
  pushLobbyMessage({
    id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    type: 'system',
    senderName: '시스템',
    sessionId: null,
    text,
    roomCode,
    timestamp: Date.now(),
  });
}

function clearLobbyRoomCode(code) {
  const cleanCode = String(code || '').trim();
  if (!cleanCode) return;
  for (const m of lobbyMessages) {
    if (m && String(m.roomCode || '') === cleanCode) {
      m.roomCode = null;
    }
  }
}


// ==================== STATE BROADCASTING ====================
function getRotationInfo(room) {
  if (room.gameMode !== 'tournament' || !room.rotationState) return null;
  const pat = ROTATION_PATTERNS[room.rotationState.gameInCycle - 1] || ROTATION_PATTERNS[0];
  return {
    cycle: room.rotationState.cycle,
    gameInCycle: room.rotationState.gameInCycle,
    patternLabel: pat.label,
  };
}

function buildRoomPayloadFor(room, targetSessionId) {
  const meIdx = room.players.findIndex((p) => p.sessionId === targetSessionId);
  const me = meIdx >= 0 ? room.players[meIdx] : null;
  const spectators = room.spectators || [];
  const isSpectator = meIdx === -1 && spectators.some((s) => s.sessionId === targetSessionId);
  const evalRes = room.phase === 'playing' ? evaluateTurnState(room) : null;
  const finishedSets = Array.isArray(room.setScoreHistory) ? room.setScoreHistory.length : 0;

  const isDalnimTurn = Boolean(
    dalnimHintEnabled &&
    me &&
    !me.isAI &&
    !isSpectator &&
    String(me.name || '').trim() === '달님' &&
    room.phase === 'playing' &&
    room.players[room.currentPlayerIndex] === me &&
    !(room.redealState && room.redealState.active)
  );
  let sniperHint = null;
  if (isDalnimTurn) {
    const hintStyle = ['sniper', 'balanced', 'tempo', 'master'].includes(me.hintStyle) ? me.hintStyle : 'sniper';
    if (!room.cachedHintsByStyle) room.cachedHintsByStyle = {};
    if (!room.cachedHintsByStyle[hintStyle] && typeof computeSniperHintForPlayer === 'function') {
      room.cachedHintsByStyle[hintStyle] = computeSniperHintForPlayer(room, me, hintStyle);
    }
    sniperHint = room.cachedHintsByStyle[hintStyle] || null;
  }

  return {
    code: room.code,
    sniperHint,
    phase: room.phase,
    maxPlayers: room.maxPlayers,
    aiDifficulty: room.aiDifficulty || 'pro',
    gameMode: room.gameMode || 'practice',
    isInstantTournament: Boolean(room.isTournamentRoom && room.tournamentMeta && room.tournamentMeta.isInstant),
    isChallengeRoom: Boolean(room.isChallengeRoom),
    challengeStreak: Number(room.challengeStreak || 0),
    challengeTarget: 4,
    goldStake: Number(room.goldStake || 0),
    turnSeconds: getRoomTurnSeconds(room),
    currentSetNumber: room.phase === 'playing' ? finishedSets + 1 : Math.max(1, finishedSets),
    rotationInfo: getRotationInfo(room),
    noShowGraceDeadline: room.noShowGraceDeadline || null,
    nextSetAutoDeadline: room.nextSetAutoDeadline || null,
    roomAutoCloseDeadline: room.roomAutoCloseDeadline || null,
    hostSessionId: room.hostSessionId,
    currentPlayerIndex: room.currentPlayerIndex,
    poolCount: room.pool.length,
    timeLeft: room.timeLeft,
    finalRoundTurnsLeft: room.finalRoundTurnsLeft,
    finalRoundTriggerName: room.finalRoundTriggerName,
    redealInfo: room.redealState && room.redealState.active ? {
      active: true,
      timeLeft: room.redealState.timeLeft,
      aiRedealPending: Boolean(room.redealState.aiRedealPending),
      aiRedealName: room.redealState.aiRedealName || null,
      canRequest:
        !room.redealState.aiRedealPending &&
        room.redealState.eligibleSessionIds.includes(targetSessionId) &&
        !room.redealState.decidedSessionIds.includes(targetSessionId),
      myDuplicatePairs: room.redealState.pairsBySessionId?.[targetSessionId] || [],
    } : null,
    board: room.board,
    myPlayerIndex: meIdx,
    isSpectator,
    spectatorCount: spectators.filter((s) => s.connected).length,
    spectators: spectators.filter((s) => s.connected).map((s) => ({
      sessionId: s.sessionId,
      name: s.name,
    })),
    myRack: me ? me.rack : [],
    playedFromRackIds: Array.from(room.playedFromRackIds),
    recentAITileIds: Array.from(room.recentAITileIds),
    hasBoardChanged: hasBoardChangedFromSnapshot(room),
    evalState: evalRes,
    players: room.players.map((p, idx) => ({
      index: idx,
      sessionId: p.sessionId,
      name: p.name,
      isAI: p.isAI,
      avatarId: p.isAI
        ? (p.avatarId || AI_DEFAULT_AVATARS[p.name] || AI_DEFAULT_AVATARS[String(p.name || '').replace(/\s*#\d+$/, '')] || 'avatar_01')
        : (p.avatarId || null),
      isMember: Boolean(p.memberId),
      level: p.level || null,
      coins: typeof p.coins === 'number' ? p.coins : null,
      connected: p.connected,
      hasLeft: Boolean(p.hasLeft),
      aiTakeover: !p.isAI && (Boolean(p.hasLeft) || !p.connected),
      hasMelded: p.hasMelded,
      tileCount: getRackTiles(p).length,
      isHost: p.sessionId === room.hostSessionId,
      rack: isSpectator ? p.rack : undefined,
    })),
    chatMessages: room.messages || [],
    gameOverData: room.gameOverData || null,
  };
}

function broadcastRoom(room, toast = null) {
  syncEarliestStartOrderHost(room);
  for (const p of room.players) {
    if (!p.isAI && p.socketId) {
      const sock = io.sockets.sockets.get(p.socketId);
      if (sock) {
        sock.emit('room:state', buildRoomPayloadFor(room, p.sessionId));
        if (toast) sock.emit('room:toast', toast);
      }
    }
  }
  for (const s of (room.spectators || [])) {
    if (s.socketId) {
      const sock = io.sockets.sockets.get(s.socketId);
      if (sock) {
        sock.emit('room:state', buildRoomPayloadFor(room, s.sessionId));
        if (toast) sock.emit('room:toast', toast);
      }
    }
  }
}

function getRoomTurnSeconds(room) {
  const sec = Number(room && room.turnSeconds);
  return (sec === 15 || sec === 30 || sec === 40) ? sec : TURN_SECONDS;
}

function broadcastTimer(room) {
  io.to(room.code).emit('game:timer', {
    timeLeft: room.timeLeft,
    currentPlayerIndex: room.currentPlayerIndex,
  });
}

// ==================== TURN & TIMER ENGINE ====================
function clearRoomTimers(room) {
  if (room.timerInterval) {
    clearInterval(room.timerInterval);
    room.timerInterval = null;
  }
  if (room.aiTimeout) {
    clearTimeout(room.aiTimeout);
    room.aiTimeout = null;
  }
  if (room.redealInterval) {
    clearInterval(room.redealInterval);
    room.redealInterval = null;
  }
  if (room.redealTimeout) {
    clearTimeout(room.redealTimeout);
    room.redealTimeout = null;
  }
  if (room.aiAutoPlayTimeout) {
    clearTimeout(room.aiAutoPlayTimeout);
    room.aiAutoPlayTimeout = null;
  }
  if (room.challengeAutoCloseTimeout) {
    clearTimeout(room.challengeAutoCloseTimeout);
    room.challengeAutoCloseTimeout = null;
  }
  room.roomAutoCloseDeadline = null;
  if (Array.isArray(room.aiStepTimeouts)) {
    room.aiStepTimeouts.forEach((t) => clearTimeout(t));
    room.aiStepTimeouts = [];
  }
}

function closeRoomCompletely(room, message = '방 개설자가 방을 종료했습니다.') {
  if (!room) return;
  clearRoomTimers(room);
  if (room.cleanupTimeout) {
    clearTimeout(room.cleanupTimeout);
    room.cleanupTimeout = null;
  }
  if (room.noShowGraceTimeout) {
    clearTimeout(room.noShowGraceTimeout);
    room.noShowGraceTimeout = null;
  }
  room.noShowGraceDeadline = null;
  if (room.nextSetAutoTimeout) {
    clearTimeout(room.nextSetAutoTimeout);
    room.nextSetAutoTimeout = null;
  }
  room.nextSetAutoDeadline = null;

  const code = room.code;
  io.to(code).emit('room:closed', { message });

  for (const p of room.players) {
    if (p.socketId) {
      const sock = io.sockets.sockets.get(p.socketId);
      if (sock) {
        sock.leave(code);
        sock.data.roomCode = null;
      }
    }
  }
  for (const s of (room.spectators || [])) {
    if (s.socketId) {
      const sock = io.sockets.sockets.get(s.socketId);
      if (sock) {
        sock.leave(code);
        sock.data.roomCode = null;
      }
    }
  }

  rooms.delete(code);
  clearLobbyRoomCode(code);
  pushLobbySystemMessage(`⛔ 게임방 [${code}]이 종료되었습니다.`);
  broadcastLobbyUpdate();
}



function dealFreshHands(room) {
  room.pool = createDeck();
  room.board = createEmptyBoard();
  room.currentPlayerIndex = 0;
  room.consecutivePasses = 0;
  room.finalRoundJustTriggered = false;
  room.finalRoundTurnsLeft = null;
  room.finalRoundTriggerName = null;
  room.finalRoundTriggerSessionId = null;
  room.recentAITileIds = new Set();
  room.playedFromRackIds = new Set();
  room.turnSnapshot = null;

  for (const p of room.players) {
    p.hasMelded = false;
    p.holdTurns = 0;
    p.recentPlayStreak = 0;
    p.aiStyle = pickAIPersona(p);
    p.rack = Array(20).fill(null);
    for (let i = 0; i < 14; i++) {
      p.rack[i] = room.pool.pop();
    }
    sortInitialRack(p);
  }
}

function startRedealCountdownTimer(room) {
  if (room.redealInterval) {
    clearInterval(room.redealInterval);
    room.redealInterval = null;
  }
  room.redealInterval = setInterval(() => {
    try {
      if (room.phase !== 'playing' || !room.redealState || !room.redealState.active) {
        if (room.redealInterval) {
          clearInterval(room.redealInterval);
          room.redealInterval = null;
        }
        return;
      }
      const rem = Math.max(0, Math.ceil((room.redealState.deadline - Date.now()) / 1000));
      room.redealState.timeLeft = rem;
      io.to(room.code).emit('game:redealTimer', { timeLeft: rem });
      if (rem <= 0) {
        finishRedealCheckAndStartFirstTurn(room);
      }
    } catch (err) {
      console.error('[RedealTimerError]', err);
    }
  }, 500);
}

function finishRedealCheckAndStartFirstTurn(room, toast = null) {
  if (!room || room.phase !== 'playing') return;
  if (room.redealInterval) {
    clearInterval(room.redealInterval);
    room.redealInterval = null;
  }
  if (room.redealTimeout) {
    clearTimeout(room.redealTimeout);
    room.redealTimeout = null;
  }
  if (room.aiAutoPlayTimeout) {
    clearTimeout(room.aiAutoPlayTimeout);
    room.aiAutoPlayTimeout = null;
  }
  room.redealState = null;
  if (toast) io.to(room.code).emit('room:toast', toast);
  startTurn(room, true);
}

function startInitialDealFlow(room, initialToasts = []) {
  clearRoomTimers(room);
  room.redealState = null;
  dealFreshHands(room);

  const canRedealMore = (room.redealCount || 0) < MAX_CONSECUTIVE_REDEALS;
  const aiEligible = [];
  const humanEligible = [];
  const pairsBySessionId = {};

  if (canRedealMore) {
    for (const p of room.players) {
      const pairs = getIdenticalDuplicatePairs(getRackTiles(p));
      if (pairs.length >= 3) {
        pairsBySessionId[p.sessionId] = pairs;
        if (p.isAI || p.hasLeft || !p.connected) {
          aiEligible.push({ player: p, pairs });
        } else {
          humanEligible.push({ player: p, pairs });
        }
      }
    }
  }

  for (const t of initialToasts) {
    if (t) io.to(room.code).emit('room:toast', t);
  }

  // 1) AI는 동일 색상·숫자 3쌍 이상을 받으면 무조건 재시작(패 재분배) 요청
  if (aiEligible.length > 0) {
    const firstAI = aiEligible[0].player;
    const pairCount = aiEligible[0].pairs.length;
    const actorLabel = firstAI.isAI ? firstAI.name : `${firstAI.name}(🤖 AI대리)`;
    room.redealState = {
      active: true,
      aiRedealPending: true,
      aiRedealName: actorLabel,
      eligibleSessionIds: [],
      decidedSessionIds: [],
      pairsBySessionId: {},
      timeLeft: 0,
    };
    room.timeLeft = getRoomTurnSeconds(room);
    broadcastRoom(room, {
      msg: `🔄 ${actorLabel}님이 동일 색상·숫자 ${pairCount}쌍을 받아 패 재분배를 요청했습니다! 다시 배분합니다.`,
      tone: 'info',
    });
    room.redealTimeout = setTimeout(() => {
      room.redealTimeout = null;
      if (room.phase !== 'playing') return;
      room.redealCount = (room.redealCount || 0) + 1;
      startInitialDealFlow(room, []);
    }, 1500);
    return;
  }

  // 2) 사람 플레이어 중 3쌍 이상 보유자가 있으면 첫 턴 시작 전 재분배 여부 선택
  if (humanEligible.length > 0) {
    room.redealState = {
      active: true,
      aiRedealPending: false,
      aiRedealName: null,
      eligibleSessionIds: humanEligible.map((e) => e.player.sessionId),
      decidedSessionIds: [],
      pairsBySessionId,
      timeLeft: REDEAL_DECISION_SECONDS,
      deadline: Date.now() + REDEAL_DECISION_SECONDS * 1000,
    };
    room.timeLeft = getRoomTurnSeconds(room);
    broadcastRoom(room);
    startRedealCountdownTimer(room);
    return;
  }

  // 3) 해당자 없으면 바로 첫 턴 시작
  startTurn(room, true);
}

function startGameInRoom(room, fillWithAI = false, isPlayAgain = false, requestedMode = null) {
  clearRoomTimers(room);

  room.aiDifficulty = 'pro';
  if (requestedMode === 'tournament' || requestedMode === 'practice') {
    room.gameMode = requestedMode;
  } else if (!room.gameMode) {
    room.gameMode = 'practice';
  }
  const isTournament = room.gameMode === 'tournament';

  const prevExistingAIs = room.players.filter((p) => p.isAI);
  const prevSessionIds = Array.isArray(room.lastPlayerSessionIds) ? room.lastPlayerSessionIds : [];

  if (room.noShowGraceTimeout) {
    clearTimeout(room.noShowGraceTimeout);
    room.noShowGraceTimeout = null;
  }
  room.noShowGraceDeadline = null;
  if (room.nextSetAutoTimeout) {
    clearTimeout(room.nextSetAutoTimeout);
    room.nextSetAutoTimeout = null;
  }
  room.nextSetAutoDeadline = null;

  if (room.isTournamentRoom && room.tournamentMeta && Array.isArray(room.tournamentMeta.allowedPlayers)) {
    // 공식 토너먼트방: 연결된 실제 참가자 + 대진에 배정된 토너먼트 AI 유지, 미입장(노쇼) 사람은 기권 처리 후 대타 AI로 정식 교체
    if (!room.noShowParticipantIds) room.noShowParticipantIds = new Set();
    const activeHumans = room.players.filter((p) => !p.isAI && !p.hasLeft && p.connected);
    const tournamentAIs = [];
    const usedNamesLower = new Set();
    room.tournamentMeta.allowedPlayers.forEach((ap) => {
      if (ap.name) usedNamesLower.add(String(ap.name).trim().toLowerCase());
    });
    activeHumans.forEach((h) => {
      if (h.name) usedNamesLower.add(String(h.name).trim().toLowerCase());
    });

    room.tournamentMeta.allowedPlayers.forEach((ap, idx) => {
      if (!ap.isAI) return;
      let aiP = prevExistingAIs.find((x) => x.tournamentParticipantId === ap.id || x.name === ap.name);
      if (aiP) {
        aiP.connected = true;
        aiP.hasLeft = false;
        aiP.hasMelded = false;
        aiP.holdTurns = 0;
        aiP.recentPlayStreak = 0;
        aiP.rack = [];
      } else {
        const baseName = String(ap.name || '').replace(/\s*#\d+$/, '');
        const avatarId = AI_AVATAR_BY_NAME[ap.name] || AI_AVATAR_BY_NAME[baseName] || Object.values(AI_AVATAR_BY_NAME)[idx % Object.values(AI_AVATAR_BY_NAME).length];
        aiP = {
          sessionId: `tai-${ap.id}`,
          socketId: null,
          name: ap.name,
          memberId: authService.getAIMemberId(ap.name) || null,
          tournamentParticipantId: ap.id,
          avatarId,
          level: authService.getAILevel(p.name) || 1,
          coins: 0,
          isAI: true,
          connected: true,
          hasLeft: false,
          hasMelded: false,
          holdTurns: 0,
          recentPlayStreak: 0,
          rack: [],
        };
      }
      tournamentAIs.push(aiP);
    });

    // 대진표 좌석 순서(allowedPlayers 순서)대로 초기 정렬 (미입장 사람은 대타 AI 정식 교체)
    const ordered = [];
    const newlyReplacedNotices = [];
    for (let apIdx = 0; apIdx < room.tournamentMeta.allowedPlayers.length; apIdx++) {
      const ap = room.tournamentMeta.allowedPlayers[apIdx];
      if (ap.isAI) {
        const foundAI = tournamentAIs.find((x) => x.tournamentParticipantId === ap.id);
        if (foundAI) ordered.push(foundAI);
      } else {
        const alreadyNoShow = room.noShowParticipantIds.has(ap.id);
        const foundHuman = alreadyNoShow
          ? null
          : activeHumans.find(
              (x) =>
                x.tournamentParticipantId === ap.id ||
                (ap.memberId && x.memberId === ap.memberId) ||
                String(x.name || '').trim().toLowerCase() === String(ap.name || '').trim().toLowerCase()
            );
        if (foundHuman && !ordered.includes(foundHuman)) {
          ordered.push(foundHuman);
        } else {
          // 노쇼(미입장) -> 기권 처리 및 대타 AI 캐릭터로 정식 교체 (노쇼 본인 엘로/점수 미반영)
          const wasNewNoShow = !room.noShowParticipantIds.has(ap.id);
          room.noShowParticipantIds.add(ap.id);
          let subAI = prevExistingAIs.find((x) => x.isNoShowSubstitute && x.replacedParticipantId === ap.id);
          if (subAI) {
            subAI.connected = true;
            subAI.hasLeft = false;
            subAI.hasMelded = false;
            subAI.holdTurns = 0;
            subAI.recentPlayStreak = 0;
            subAI.rack = [];
            usedNamesLower.add(String(subAI.name).trim().toLowerCase());
          } else {
            const availAINames = AI_NAMES.filter((n) => !usedNamesLower.has(n.toLowerCase()));
            const subName = availAINames.length > 0
              ? availAINames[Math.floor(Math.random() * availAINames.length)]
              : AI_NAMES[apIdx % AI_NAMES.length];
            usedNamesLower.add(subName.toLowerCase());
            const subAvatar = AI_AVATAR_BY_NAME[subName] || Object.values(AI_AVATAR_BY_NAME)[apIdx % Object.values(AI_AVATAR_BY_NAME).length];
            subAI = {
              sessionId: `tai-sub-${ap.id}`,
              socketId: null,
              name: subName,
              memberId: authService.getAIMemberId(subName) || null,
              tournamentParticipantId: `sub_${ap.id}`,
              isNoShowSubstitute: true,
              replacedParticipantId: ap.id,
              replacedName: ap.name,
              avatarId: subAvatar,
              level: authService.getAILevel(subName) || 1,
              coins: 0,
              isAI: true,
              connected: true,
              hasLeft: false,
              hasMelded: false,
              holdTurns: 0,
              recentPlayStreak: 0,
              rack: [],
            };
          }
          ordered.push(subAI);
          if (wasNewNoShow) {
            newlyReplacedNotices.push(`${ap.name}→${subAI.name}(AI)`);
          }
        }
      }
    }
    for (const h of activeHumans) {
      if (!ordered.includes(h)) ordered.push(h);
    }
    room.players = ordered;
    if (newlyReplacedNotices.length > 0 && typeof pushLobbySystemMessage === 'function') {
      const tLabel = `${room.tournamentMeta.roundLabel} ${room.tournamentMeta.tableNumber}번 테이블`;
      pushLobbySystemMessage(
        `⏰ [${tLabel}] 미입장 참가자는 기권 처리되어 AI 대타로 교체 후 자동 시작합니다. (${newlyReplacedNotices.join(', ')})`,
        room.code
      );
    }
  } else {
    room.players = room.players.filter((p) => !p.isAI && !p.hasLeft && p.connected);
  }

  const promotedNames = [];
  if (!room.isChallengeRoom && !room.isTournamentRoom && Array.isArray(room.spectators) && room.spectators.length > 0) {
    const remainingSpectators = [];
    for (const s of room.spectators) {
      if (!s.connected) continue;
      if (room.players.some((p) => p.sessionId === s.sessionId)) continue;
      if (room.players.length < room.maxPlayers) {
        room.players.push({
          sessionId: s.sessionId,
          socketId: s.socketId,
          name: s.name,
          isAI: false,
          connected: true,
          hasLeft: false,
          hasMelded: false,
          holdTurns: 0,
          recentPlayStreak: 0,
          rack: [],
        });
        promotedNames.push(s.name);
      } else {
        remainingSpectators.push(s);
      }
    }
    room.spectators = remainingSpectators;
  }

  if (fillWithAI) {
    const reusedAIs = isPlayAgain ? [...prevExistingAIs] : [];
    const usedNames = new Set(room.players.map((p) => p.name));
    const shuffledAINames = [...AI_NAMES].sort(() => Math.random() - 0.5);
    let aiIdx = 0;

    while (room.players.length < room.maxPlayers) {
      if (reusedAIs.length > 0) {
        const aiPlayer = reusedAIs.shift();
        aiPlayer.connected = true;
        aiPlayer.hasLeft = false;
        aiPlayer.hasMelded = false;
        aiPlayer.holdTurns = 0;
        aiPlayer.recentPlayStreak = 0;
        aiPlayer.rack = [];
        usedNames.add(aiPlayer.name);
        room.players.push(aiPlayer);
      } else {
        let aiName = shuffledAINames.find((n) => !usedNames.has(n)) || `AI-${aiIdx + 1}`;
        usedNames.add(aiName);
        room.players.push({
          sessionId: `ai-${Date.now()}-${aiIdx}-${Math.random().toString(36).slice(2, 5)}`,
          socketId: null,
          name: aiName,
          avatarId: AI_DEFAULT_AVATARS[aiName] || 'avatar_01',
          level: authService.getAILevel(aiName) || 1,
          isAI: true,
          connected: true,
          hasLeft: false,
          hasMelded: false,
          holdTurns: 0,
          recentPlayStreak: 0,
          rack: [],
        });
      }
      aiIdx++;
    }
  }

  if (room.players.length < 2) {
    return { error: '최소 2명 이상이 필요합니다. 친구를 초대하거나 AI를 채워 시작하세요.' };
  }

  if (!room.players.some((p) => p.sessionId === room.hostSessionId)) {
    const nextHuman = room.players.find((p) => !p.isAI);
    if (nextHuman) room.hostSessionId = nextHuman.sessionId;
  }

  const currentSids = new Set(room.players.map((p) => p.sessionId));
  const sameParticipants =
    isPlayAgain &&
    prevSessionIds.length === room.players.length &&
    prevSessionIds.every((sid) => currentSids.has(sid));

  const canContinueRotation =
    isTournament &&
    sameParticipants &&
    room.players.length === 4 &&
    room.rotationState &&
    Array.isArray(room.rotationState.baseOrder) &&
    room.rotationState.baseOrder.length === 4 &&
    room.rotationState.baseOrder.every((sid) => currentSids.has(sid));

  const hasPrevWinner = Boolean(
    isPlayAgain &&
    room.lastWinnerSessionId &&
    room.players.some((p) => p.sessionId === room.lastWinnerSessionId)
  );

  let startOrderToastMsg = '';

  if (!isTournament) {
    shuffleArray(room.players);
    if (hasPrevWinner) {
      room.players = rotatePlayersToWinner(room.players, room.lastWinnerSessionId);
    }
    room.rotationState = null;
    if (!sameParticipants && !isPlayAgain) {
      room.setScoreHistory = [];
    }
    room.lastWinnerSessionId = null;
    const setNum = (room.setScoreHistory ? room.setScoreHistory.length : 0) + 1;
    const orderStr = room.players.map((p, i) => `${i + 1}.${p.name}`).join(' → ');
    const modeLabel = room.isChallengeRoom
      ? `☕ [챌린지 ${room.challengeStreak || 0}/4연승 · ${setNum}세트]`
      : `🎲 [${setNum}세트]`;
    startOrderToastMsg = hasPrevWinner
      ? `${modeLabel} 전판 승자 ${withBracketNimi(room.players[0].name)} 1번(선): ${orderStr}`
      : `${modeLabel} 무작위 순서: ${orderStr}`;
  } else if (canContinueRotation) {
    const nextGameInCycle = room.rotationState.gameInCycle + 1;
    if (nextGameInCycle > 4) {
      room.rotationState.cycle += 1;
      room.rotationState.gameInCycle = 1;
      shuffleArray(room.players);
      room.rotationState.baseOrder = room.players.map((p) => p.sessionId);
      room.players = rotatePlayersToWinner(room.players, room.lastWinnerSessionId);
      room.setScoreHistory = [];
      const orderStr = room.players.map((p, i) => `${i + 1}.${p.name}`).join(' → ');
      startOrderToastMsg = `🏆 [토너먼트 ${room.rotationState.cycle}회차 1세트] 순서 재추첨 (전판 승자 ${room.players[0].name}님 선): ${orderStr}`;
    } else {
      room.rotationState.gameInCycle = nextGameInCycle;
      const pattern = ROTATION_PATTERNS[nextGameInCycle - 1];
      const bySid = new Map(room.players.map((p) => [p.sessionId, p]));
      const ordered = pattern.indices.map((idx) => bySid.get(room.rotationState.baseOrder[idx]));
      room.players = rotatePlayersToWinner(ordered, room.lastWinnerSessionId);
      const cyclePrefix = room.rotationState.cycle > 1 ? `${room.rotationState.cycle}회차 ` : '';
      const orderStr = room.players.map((p, i) => `${i + 1}.${p.name}`).join(' → ');
      startOrderToastMsg = `🔄 [토너먼트 ${cyclePrefix}${nextGameInCycle}세트] (${pattern.label} · 승자 ${room.players[0].name}님 선): ${orderStr}`;
    }
  } else {
    const isFinalRoundSet1 = Boolean(
      room.isTournamentRoom &&
      room.tournamentMeta &&
      Number(room.tournamentMeta.round) === 3 &&
      !hasPrevWinner &&
      (!Array.isArray(room.setScoreHistory) || room.setScoreHistory.length === 0)
    );
    if (!isFinalRoundSet1) {
      shuffleArray(room.players);
    }
    if (hasPrevWinner) {
      room.players = rotatePlayersToWinner(room.players, room.lastWinnerSessionId);
    }
    if (!sameParticipants && !room.isTournamentRoom && !isPlayAgain) {
      room.setScoreHistory = [];
      if (!hasPrevWinner) room.lastWinnerSessionId = null;
    }
    if (room.players.length === 4) {
      room.rotationState = {
        cycle: 1,
        gameInCycle: 1,
        baseOrder: room.players.map((p) => p.sessionId),
      };
    } else {
      room.rotationState = null;
    }
    const orderStr = room.players.map((p, i) => `${i + 1}.${p.name}`).join(' → ');
    startOrderToastMsg = hasPrevWinner
      ? `🏆 [토너먼트] 전판 승자 ${withBracketNimi(room.players[0].name)} 1번(선)으로 시작합니다! (${orderStr})`
      : isFinalRoundSet1
        ? `🏆 [토너먼트 결승 1세트] 예선 순위순으로 ${withBracketNimi(room.players[0].name)} 1번(선)으로 배정되었습니다! (${orderStr})`
        : `🏆 [토너먼트] 무작위 추첨 결과 ${withBracketNimi(room.players[0].name)} 1번(선)으로 배정되었습니다! (${orderStr})`;
  }

  room.lastPlayerSessionIds = room.players.map((p) => p.sessionId);
  room.phase = 'playing';
  room.gameOverData = null;
  room.redealCount = 0;

  const startToasts = [];
  if (promotedNames.length > 0) {
    startToasts.push({
      msg: `👀 관전자 [${promotedNames.join(', ')}]님이 들어온 순서대로 플레이어로 참가했습니다!`,
      tone: 'info',
    });
  }
  startToasts.push({
    msg: startOrderToastMsg,
    tone: 'success',
  });

  startInitialDealFlow(room, startToasts);
  return { ok: true };
}

function encodeReplayColor(t) {
  if (!t || t.isJoker) return 'j';
  if (t.color === 'red') return 'r';
  if (t.color === 'blue') return 'b';
  if (t.color === 'black') return 'k';
  if (t.color === 'orange') return 'o';
  return 'r';
}

function captureReplayFrame(room, { action = 'turn', actorIdx = 0, msg = '' } = {}) {
  const b = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const t = room.board && room.board[r] ? room.board[r][c] : null;
      if (t) {
        b.push([r, c, encodeReplayColor(t), t.isJoker ? 0 : Number(t.num || 0)]);
      }
    }
  }
  const racks = (room.players || []).map((p) => {
    const tiles = getRackTiles(p);
    return tiles.map((t) => [encodeReplayColor(t), t.isJoker ? 0 : Number(t.num || 0)]);
  });
  return {
    a: action,
    ai: actorIdx,
    ti: Number(room.currentPlayerIndex || 0),
    p: Array.isArray(room.pool) ? room.pool.length : 0,
    reg: (room.players || []).map((p) => (p.hasMelded ? 1 : 0)),
    msg: String(msg || ''),
    b,
    r: racks,
  };
}

function initReplayRecording(room) {
  room.replayData = {
    players: (room.players || []).map((p, idx) => ({
      idx,
      name: p.name,
      isAI: Boolean(p.isAI),
      avatarId: p.avatarId || null,
    })),
    frames: [
      captureReplayFrame(room, {
        action: 'start',
        actorIdx: Number(room.currentPlayerIndex || 0),
        msg: '게임 시작 (초기 패 배포 완료)',
      }),
    ],
  };
}

function appendReplayTurnFrame(room) {
  if (!room.replayData || !Array.isArray(room.replayData.frames)) return;
  if (room.replayData.frames.length >= 300) return;
  const n = (room.players || []).length;
  if (n === 0) return;
  const prevFrame = room.replayData.frames[room.replayData.frames.length - 1];
  const actorIdx = (Number(room.currentPlayerIndex || 0) - 1 + n) % n;
  const actor = room.players[actorIdx];
  const actorName = actor ? actor.name : '';

  const curFrame = captureReplayFrame(room, { action: 'turn', actorIdx });
  const prevBoardCount = prevFrame && Array.isArray(prevFrame.b) ? prevFrame.b.length : 0;
  const curBoardCount = curFrame.b.length;
  const boardDiff = curBoardCount - prevBoardCount;
  const prevRackCount = prevFrame && Array.isArray(prevFrame.r) && Array.isArray(prevFrame.r[actorIdx])
    ? prevFrame.r[actorIdx].length : 0;
  const curRackCount = Array.isArray(curFrame.r[actorIdx]) ? curFrame.r[actorIdx].length : 0;
  const rackDiff = curRackCount - prevRackCount;
  const justMelded = prevFrame && Array.isArray(prevFrame.reg) && !prevFrame.reg[actorIdx] && curFrame.reg[actorIdx];

  if (boardDiff > 0) {
    curFrame.a = 'play';
    curFrame.msg = justMelded
      ? `${actorName}님 첫 등록 완료 (${boardDiff}장)`
      : `${actorName}님 ${boardDiff}장 내려놓기`;
  } else if (rackDiff > 0) {
    curFrame.a = 'draw';
    curFrame.msg = `${actorName}님 패 ${rackDiff}장 뽑기`;
  } else {
    curFrame.a = 'turn';
    curFrame.msg = `${actorName}님 턴 종료`;
  }
  room.replayData.frames.push(curFrame);
}

function startTurn(room, isFirstTurnAfterDeal = false) {
  clearRoomTimers(room);
  room.redealState = null;
  room.cachedSniperHint = null;
  room.cachedHintsByStyle = {};
  const player = room.players[room.currentPlayerIndex];
  if (!player) return;

  if (isFirstTurnAfterDeal || !room.replayData) {
    initReplayRecording(room);
  } else {
    appendReplayTurnFrame(room);
  }

  room.turnSnapshot = {
    board: cloneBoard(room.board),
    rack: cloneRack(player.rack),
  };
  room.playedFromRackIds = new Set(getRackTiles(player).map((t) => t.id));
  const turnSec = getRoomTurnSeconds(room);
  room.timeLeft = turnSec;
  room.turnDeadline = Date.now() + turnSec * 1000;
  room.handlingTimeout = false;

  io.to(room.code).emit('game:remoteDrag', { active: false });
  broadcastRoom(room);

  if (room.finalRoundTurnsLeft === 1 && player.sessionId === room.finalRoundTriggerSessionId) {
    io.to(room.code).emit('room:toast', {
      msg: `🔥 마지막 카드를 뽑은 ${player.name}님의 마지막 차례입니다! 턴 종료 시 점수로 등수를 계산합니다.`,
      tone: 'info',
    });
  }

  if (!player.isAI && !player.hasLeft && player.connected && player.socketId) {
    io.to(player.socketId).emit('game:yourTurn', { timeLeft: turnSec });
  }

  room.timerInterval = setInterval(() => {
    try {
      if (room.phase !== 'playing') {
        clearRoomTimers(room);
        return;
      }
      const remaining = Math.max(0, Math.ceil((room.turnDeadline - Date.now()) / 1000));
      room.timeLeft = remaining;
      broadcastTimer(room);
      const aiStepping = Array.isArray(room.aiStepTimeouts) && room.aiStepTimeouts.length > 0;
      if (remaining <= 0 && !aiStepping) {
        handleTurnTimeout(room);
      }
    } catch (err) {
      console.error('[TimerError]', err);
    }
  }, 1000);

  if (player.isAI || player.hasLeft) {
    const aiStartDelayMs = isFirstTurnAfterDeal ? (isAllAITournamentRoom(room) ? 1200 : 3500) : 320;
    room.aiTimeout = setTimeout(() => {
      try {
        executeAITurn(room);
      } catch (err) {
        console.error('[AIError]', err);
        if (room.phase === 'playing') {
          if (room.pool.length > 0) drawTileFromPool(room, player);
          player.recentPlayStreak = 0;
          room.consecutivePasses++;
          advanceToNextPlayer(room);
        }
      }
    }, aiStartDelayMs);
  } else if (!player.connected) {
    room.aiTimeout = setTimeout(() => {
      try {
        if (room.phase === 'playing' && room.players[room.currentPlayerIndex] === player && !player.connected) {
          executeAITurn(room);
        }
      } catch (err) {
        console.error('[DisconnectedAIError]', err);
        if (room.phase === 'playing') {
          if (room.pool.length > 0) drawTileFromPool(room, player);
          player.recentPlayStreak = 0;
          room.consecutivePasses++;
          advanceToNextPlayer(room);
        }
      }
    }, 2800);
  }
}

function didDamageExistingBoard(room) {
  if (!room.turnSnapshot) return false;
  const snapBoardIds = new Set();
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (room.turnSnapshot.board[r][c]) snapBoardIds.add(room.turnSnapshot.board[r][c].id);
    }
  }
  const currentBoardIds = new Set();
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (room.board[r][c]) currentBoardIds.add(room.board[r][c].id);
    }
  }
  for (const id of snapBoardIds) {
    if (!currentBoardIds.has(id)) return true;
  }
  const snapSigs = new Set(
    getBoardGroups(room.turnSnapshot.board).map((g) => g.tiles.map((t) => t.id).sort((a, b) => a - b).join(','))
  );
  const curOldSigs = new Set(
    getBoardGroups(room.board)
      .filter((g) => g.valid && g.tiles.every((t) => snapBoardIds.has(t.id)))
      .map((g) => g.tiles.map((t) => t.id).sort((a, b) => a - b).join(','))
  );
  for (const sig of snapSigs) {
    if (!curOldSigs.has(sig)) return true;
  }
  return false;
}

function handleTurnTimeout(room) {
  if (room.handlingTimeout) return;
  room.handlingTimeout = true;
  try {
    clearRoomTimers(room);
    const player = room.players[room.currentPlayerIndex];
    if (!player || room.phase !== 'playing') return;

    const evalRes = evaluateTurnState(room);
    if (evalRes.canConfirm) {
      confirmTurnSuccess(room, { msg: `${player.name} 시간 종료 — 유효한 배치가 자동 확정되었습니다.`, tone: 'success' });
      return;
    }

    player.recentPlayStreak = 0;

    if (!player.hasMelded) {
      const hadChanges = hasBoardChangedFromSnapshot(room) || evalRes.playedCount > 0;
      const damagedBoard = hadChanges && didDamageExistingBoard(room);
      if (hadChanges && room.turnSnapshot) {
        room.board = cloneBoard(room.turnSnapshot.board);
        player.rack = cloneRack(room.turnSnapshot.rack);
      }

      const penaltyCount = damagedBoard ? 3 : 1;
      let drawn = 0;
      for (let i = 0; i < penaltyCount && room.pool.length > 0; i++) {
        if (drawTileFromPool(room, player)) drawn++;
      }

      const msg = damagedBoard
        ? `${player.name} 시간 초과! 기존 바닥 패를 훼손하여 원복 후 페널티 ${drawn}장을 받았습니다.`
        : hadChanges
          ? `${player.name} 시간 초과! 첫 등록 미완성/30점 미만 패를 자동 회수하고 ${drawn}장을 받았습니다.`
          : `${player.name} 시간 초과! 강제로 타일 ${drawn}장을 받았습니다.`;

      room.consecutivePasses++;
      advanceToNextPlayer(room, { msg, tone: 'error' });
      return;
    }

    const groups = getBoardGroups(room.board);
    const hasInvalidGroup = groups.some((g) => !g.valid);
    let keptMadeOnBoard = false;
    let hasUnresolvableOldBreak = false;

    if (hasInvalidGroup) {
      for (const g of groups) {
        if (!g.valid) {
          if (g.tiles.every((t) => room.playedFromRackIds.has(t.id))) {
            for (let c = g.startCol; c <= g.endCol; c++) {
              const t = room.board[g.row][c];
              if (t) {
                room.board[g.row][c] = null;
                addTileToRack(player, t);
              }
            }
          } else {
            hasUnresolvableOldBreak = true;
          }
        }
      }
      if (hasUnresolvableOldBreak) {
        room.board = cloneBoard(room.turnSnapshot.board);
        player.rack = cloneRack(room.turnSnapshot.rack);
      } else {
        keptMadeOnBoard = hasBoardChangedFromSnapshot(room);
      }
    } else {
      keptMadeOnBoard = hasBoardChangedFromSnapshot(room);
    }

    const penalty = hasInvalidGroup ? 3 : 1;
    let drawn = 0;
    for (let i = 0; i < penalty && room.pool.length > 0; i++) {
      if (drawTileFromPool(room, player)) drawn++;
    }
    if (player.isAI) organizeAIRackHumanLike(player);

    const msg = hasInvalidGroup
      ? `${player.name} 시간 초과! 미완성 패를 회수하고 페널티 ${drawn}장을 받았습니다.`
      : keptMadeOnBoard
        ? `${player.name} 시간 초과! 메이드 패는 유지되고 강제로 ${drawn}장을 받았습니다.`
        : `${player.name} 시간 초과! 강제로 타일 ${drawn}장을 받았습니다.`;

    room.consecutivePasses++;
    advanceToNextPlayer(room, { msg, tone: 'error' });
  } catch (err) {
    console.error('[TimeoutError]', err);
    if (room.phase === 'playing') {
      advanceToNextPlayer(room);
    }
  } finally {
    room.handlingTimeout = false;
  }
}

function confirmTurnSuccess(room, toast = null) {
  clearRoomTimers(room);
  const player = room.players[room.currentPlayerIndex];
  if (!player) return;

  if (!player.hasMelded) player.hasMelded = true;
  player.holdTurns = 0;
  player.recentPlayStreak = (player.recentPlayStreak || 0) + 1;
  room.consecutivePasses = 0;
  room.recentAITileIds = new Set();

  if (getRackTiles(player).length === 0) {
    triggerGameOver(room, player, `${withNimi(player.name)} 모든 타일을 가장 먼저 내려놓았습니다!`);
    return;
  }

  advanceToNextPlayer(room, toast || { msg: `${withNimi(player.name)} 턴을 완료했습니다.`, tone: 'success' });
}

function advanceToNextPlayer(room, toast = null) {
  clearRoomTimers(room);

  if (room.finalRoundJustTriggered) {
    room.finalRoundJustTriggered = false;
    room.finalRoundTurnsLeft = room.players.length;
    room.consecutivePasses = 0;
    toast = {
      msg: `더미 소진! 다음 사람부터 한 바퀴 돌아 마지막 카드를 뽑은 ${room.finalRoundTriggerName}님 차례가 끝나면 점수로 등수를 계산합니다.`,
      tone: 'info',
    };
  } else if (room.finalRoundTurnsLeft !== null) {
    room.finalRoundTurnsLeft--;
    if (room.finalRoundTurnsLeft <= 0) {
      finishGameByScore(room);
      return;
    }
  }

  if (room.pool.length === 0 && room.finalRoundTurnsLeft === null && room.consecutivePasses >= room.players.length) {
    finishGameByScore(room);
    return;
  }

  room.currentPlayerIndex = (room.currentPlayerIndex + 1) % room.players.length;
  if (toast) {
    io.to(room.code).emit('room:toast', toast);
  }
  startTurn(room);
}

function computeFinalScores(room, forcedWinnerSessionId = null) {
  const entries = room.players.map((p) => ({
    player: p,
    rawSum: calcRackPenalty(p),
    leftCount: getRackTiles(p).length,
  }));

  let winnerEntry;
  if (forcedWinnerSessionId) {
    winnerEntry = entries.find((e) => e.player.sessionId === forcedWinnerSessionId) || entries[0];
  } else {
    const sorted = [...entries].sort((a, b) => (a.rawSum !== b.rawSum ? a.rawSum - b.rawSum : a.leftCount - b.leftCount));
    winnerEntry = sorted[0];
  }

  const minSum = winnerEntry.rawSum;
  let totalWinnerGain = 0;

  const rows = entries.map((e) => {
    const isWinner = e.player.sessionId === winnerEntry.player.sessionId;
    if (isWinner) {
      return {
        sessionId: e.player.sessionId,
        name: e.player.name,
        isAI: e.player.isAI,
        isWinner: true,
        rawSum: e.rawSum,
        penalty: 0,
        adjustedScore: 0,
        leftCount: e.leftCount,
      };
    }
    const adjustedLoss = Math.max(0, e.rawSum - minSum);
    totalWinnerGain += adjustedLoss;
    return {
      sessionId: e.player.sessionId,
      name: e.player.name,
      isAI: e.player.isAI,
      isWinner: false,
      rawSum: e.rawSum,
      penalty: adjustedLoss,
      adjustedScore: -adjustedLoss,
      leftCount: e.leftCount,
    };
  });

  const winnerRow = rows.find((r) => r.isWinner);
  if (winnerRow) winnerRow.adjustedScore = totalWinnerGain;

  rows.sort((a, b) => (a.isWinner !== b.isWinner ? (a.isWinner ? -1 : 1) : b.adjustedScore - a.adjustedScore));

  let currentRank = 1;
  rows.forEach((r, idx) => {
    if (idx > 0 && r.adjustedScore < rows[idx - 1].adjustedScore) {
      currentRank = idx + 1;
    }
    r.rank = currentRank;
  });

  return {
    winner: winnerEntry.player,
    minSum,
    totalLoserPenalty: totalWinnerGain,
    rows,
  };
}

function finishGameByScore(room) {
  const result = computeFinalScores(room, null);
  const subtitle = result.minSum > 0
    ? `파이널 라운드 종료! 최저 합계 ${result.minSum}점을 0점으로 보정(+${result.minSum})하여 정산했습니다.`
    : '파이널 라운드 종료! 남은 패 합계가 가장 적은 플레이어가 승리했습니다.';
  triggerGameOver(room, result.winner, subtitle, result);
}

function triggerGameOver(room, winner, subtitle, precomputed = null) {
  clearRoomTimers(room);
  room.redealState = null;
  room.phase = 'gameover';
  room.finalRoundJustTriggered = false;
  room.finalRoundTurnsLeft = null;

  const result = precomputed || computeFinalScores(room, winner.sessionId);
  room.lastWinnerSessionId = result.winner.sessionId;

  if (!Array.isArray(room.setScoreHistory)) room.setScoreHistory = [];
  const setNumber = room.setScoreHistory.length + 1;
  const scoresBySessionId = {};
  const scoresByParticipantId = {};
  const scoresByName = {};
  for (const r of result.rows) {
    scoresBySessionId[r.sessionId] = r.adjustedScore;
    scoresByName[r.name] = r.adjustedScore;
    const pl = room.players.find((x) => x.sessionId === r.sessionId);
    if (pl && pl.tournamentParticipantId) {
      scoresByParticipantId[pl.tournamentParticipantId] = r.adjustedScore;
    }
  }
  room.setScoreHistory.push({
    setNumber,
    winnerSessionId: result.winner.sessionId,
    winnerName: result.winner.name,
    scoresBySessionId,
    scoresByParticipantId,
    scoresByName,
  });

  const rowBySid = new Map(result.rows.map((r) => [r.sessionId, r]));
  const standings = room.players.map((p) => {
    const setScores = room.setScoreHistory.map((s) => {
      if (s.scoresBySessionId && Object.prototype.hasOwnProperty.call(s.scoresBySessionId, p.sessionId)) {
        return s.scoresBySessionId[p.sessionId];
      }
      if (p.tournamentParticipantId && s.scoresByParticipantId && Object.prototype.hasOwnProperty.call(s.scoresByParticipantId, p.tournamentParticipantId)) {
        return s.scoresByParticipantId[p.tournamentParticipantId];
      }
      if (s.scoresByName && Object.prototype.hasOwnProperty.call(s.scoresByName, p.name)) {
        return s.scoresByName[p.name];
      }
      return null;
    });
    const totalScore = setScores.reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0);
    const wins = room.setScoreHistory.filter(
      (s) => s.winnerSessionId === p.sessionId || (s.winnerName && s.winnerName === p.name)
    ).length;
    const curRow = rowBySid.get(p.sessionId);
    return {
      sessionId: p.sessionId,
      name: p.name,
      isAI: p.isAI,
      setScores,
      totalScore,
      wins,
      currentSetScore: curRow ? curRow.adjustedScore : 0,
      currentRawSum: curRow ? curRow.rawSum : 0,
      currentLeftCount: curRow ? curRow.leftCount : 0,
      isCurrentWinner: curRow ? curRow.isWinner : false,
    };
  });

  standings.sort((a, b) => {
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    if (b.currentSetScore !== a.currentSetScore) return b.currentSetScore - a.currentSetScore;
    return b.wins - a.wins;
  });

  let overallRank = 1;
  standings.forEach((s, idx) => {
    if (idx > 0 && s.totalScore < standings[idx - 1].totalScore) {
      overallRank = idx + 1;
    }
    s.rank = overallRank;
  });

  let nextOrderPreview = null;
  const gameMode = room.gameMode || 'practice';
  const rotationInfo = getRotationInfo(room);

  let challengeData = null;
  if (room.isChallengeRoom) {
    const humanPlayer = room.players.find((p) => !p.isAI);
    const humanWon = Boolean(humanPlayer && result.winner.sessionId === humanPlayer.sessionId);
    if (humanWon) {
      room.challengeStreak = (room.challengeStreak || 0) + 1;
    } else {
      room.challengeStreak = 0;
    }
    const completed = room.challengeStreak >= 4;
    let claimToken = null;
    if (completed && humanPlayer) {
      claimToken = issueChallengeWinToken({
        playerName: humanPlayer.name,
        memberId: humanPlayer.memberId || null,
        streak: room.challengeStreak,
      });
    }
    challengeData = {
      active: true,
      streak: room.challengeStreak,
      target: 4,
      wonThisSet: humanWon,
      completed,
      claimToken,
    };
    nextOrderPreview = {
      isChallenge: true,
      challengeText: completed
        ? '☕ [4연승 챌린지] 최종 우승! 다시 도전하면 1승부터 새로 시작합니다.'
        : humanWon
          ? `☕ [4연승 챌린지] 현재 ${room.challengeStreak}연승! 다음 판 승리 시 ${room.challengeStreak + 1}/4연승을 달성합니다.`
          : '☕ [4연승 챌린지] 연승이 초기화되었습니다. 다시 도전하면 1세트(0/4연승)부터 새로 시작합니다!',
    };
  } else if (gameMode === 'practice') {
    nextOrderPreview = { isPractice: true, nextSet: setNumber + 1, winnerName: result.winner.name };
  } else if (rotationInfo && room.players.length === 4 && room.rotationState?.baseOrder?.length === 4) {
    const bySid = new Map(room.players.map((p) => [p.sessionId, p.name]));
    if (rotationInfo.gameInCycle < 4) {
      const nextPattern = ROTATION_PATTERNS[rotationInfo.gameInCycle];
      const nextSids = nextPattern.indices.map((i) => room.rotationState.baseOrder[i]);
      const winIdx = nextSids.indexOf(result.winner.sessionId);
      const rotatedSids = winIdx > 0
        ? [...nextSids.slice(winIdx), ...nextSids.slice(0, winIdx)]
        : nextSids;
      nextOrderPreview = {
        isPractice: false,
        isReshuffle: false,
        nextSet: rotationInfo.gameInCycle + 1,
        cycle: rotationInfo.cycle,
        patternLabel: `${nextPattern.label} · ${result.winner.name} 선`,
        names: rotatedSids.map((sid) => bySid.get(sid) || '?'),
      };
    } else {
      nextOrderPreview = {
        isPractice: false,
        isReshuffle: true,
        nextSet: 1,
        cycle: rotationInfo.cycle + 1,
        patternLabel: '1·2·3·4 (재추첨)',
        names: null,
      };
    }
  }

  const isTournamentFinalOver = Boolean(
    room.isTournamentRoom &&
    room.tournamentMeta &&
    room.setScoreHistory.length >= Number(room.tournamentMeta.targetGames || 4)
  );
  if (isTournamentFinalOver) {
    nextOrderPreview = null;
  }

  room.gameOverData = {
    gameMode,
    isChallengeRoom: Boolean(room.isChallengeRoom),
    challengeData,
    winnerName: result.winner.name,
    winnerSessionId: result.winner.sessionId,
    subtitle,
    minSum: result.minSum,
    totalLoserPenalty: result.totalLoserPenalty,
    rows: result.rows,
    rotationInfo,
    setCount: room.setScoreHistory.length,
    isTournamentFinalOver,
    standings,
    nextOrderPreview,
  };

  const gainText = result.totalLoserPenalty > 0 ? ` (+${result.totalLoserPenalty}점)` : '';
  const modePrefix = room.isChallengeRoom ? '[챌린지] ' : (room.isTournamentRoom ? '[토너먼트] ' : '');
  const winEntry = {
    id: `rmsg-win-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    type: 'system',
    senderName: '시스템',
    sessionId: null,
    text: `🏆 ${modePrefix}${withBracketNimi(result.winner.name)} ${setNumber}세트에서 승리했습니다!${gainText}`,
    timestamp: Date.now(),
  };
  if (!Array.isArray(room.messages)) room.messages = [];
  room.messages.push(winEntry);
  if (room.messages.length > 60) {
    room.messages.splice(0, room.messages.length - 60);
  }
  io.to(room.code).emit('room:chatMessage', winEntry);

  pushLobbySystemMessage(`🏆 게임방 [${room.code}] ${modePrefix}${setNumber}세트 종료! ${withBracketNimi(result.winner.name)} 승리했습니다!${gainText}`);
  broadcastRoom(room);
  broadcastLobbyUpdate();

  // 회원 루미코인 및 레벨 자동 정산 (0 이하 하락 방지, 1만 단위 레벨업, 최고 레벨 유지)
  settleMemberCoinsAndLevels(room, result).catch((err) => {
    console.error('[CoinSettlementError]', err);
  });

  // 챌린지 방: AI 승리 시 30초 후 자동 종료 / 4연승 챌린지 성공 시 사은품 신청 후 3분 뒤 자동 종료
  const isChallengeFourWin = Boolean(room.isChallengeRoom && result.winner && !result.winner.isAI && Number(room.challengeStreak || 0) >= 4);
  if (room.isChallengeRoom && ((result.winner && result.winner.isAI) || isChallengeFourWin)) {
    const closeDelayMs = isChallengeFourWin ? 3 * 60 * 1000 : 30 * 1000;
    room.roomAutoCloseDeadline = Date.now() + closeDelayMs;
    broadcastRoom(room);
    room.challengeAutoCloseTimeout = setTimeout(() => {
      room.challengeAutoCloseTimeout = null;
      room.roomAutoCloseDeadline = null;
      if (rooms.get(room.code) !== room || room.phase !== 'gameover') return;
      closeRoomCompletely(room, `☕ 챌린지 방 [${room.code}]이 종료되어 대기실로 이동했습니다.`);
    }, closeDelayMs);
  }

  // 온라인 토너먼트 방인 경우 경기 결과 및 순위 자동 기록
  if (room.isTournamentRoom && room.tournamentMeta && onTournamentSetFinished) {
    Promise.resolve(onTournamentSetFinished(room, room.gameOverData)).catch((err) => {
      console.error('[TournamentAutoScoreError]', err);
    });
  }

  // 토너먼트 자동 다음 세트 진행 & 최종 세트 종료 후 30초 자동 닫기 (AI 전용·유저 포함 방 모두 동일 적용)
  if (room.isTournamentRoom && room.tournamentMeta) {
    const goal = Number(room.tournamentMeta.targetGames || 4);
    const played = Array.isArray(room.setScoreHistory) ? room.setScoreHistory.length : 1;
    const isAllAI = isAllAITournamentRoom(room);
    const hasConnectedHuman = !isAllAI && room.players.some((p) => !p.isAI && !p.hasLeft && p.connected);
    if (played < goal) {
      const nextDelayMs = hasConnectedHuman ? 60 * 1000 : 3500;
      room.nextSetAutoDeadline = Date.now() + nextDelayMs;
      broadcastRoom(room);
      room.nextSetAutoTimeout = setTimeout(() => {
        room.nextSetAutoTimeout = null;
        room.nextSetAutoDeadline = null;
        if (rooms.get(room.code) !== room || room.phase !== 'gameover') return;
        startGameInRoom(room, false, true, 'tournament');
        broadcastLobbyUpdate();
      }, nextDelayMs);
    } else {
      room.roomAutoCloseDeadline = Date.now() + 5000;
      broadcastRoom(room);
      room.nextSetAutoTimeout = setTimeout(() => {
        room.nextSetAutoTimeout = null;
        room.roomAutoCloseDeadline = null;
        if (rooms.get(room.code) !== room) return;
        const label = `${room.tournamentMeta.roundLabel} ${room.tournamentMeta.tableNumber}번 테이블`;
        closeRoomCompletely(room, `🏆 ${label} ${goal}세트가 모두 종료되어 방이 자동으로 닫혔습니다.`);
      }, 5000);
    }
  }
}

async function settleMemberCoinsAndLevels(room, result) {
  if (!room || !result || !Array.isArray(result.rows)) return;
  const winnerIsAI = Boolean(result.winner && result.winner.isAI);

  const matchEntries = result.rows.map((row) => {
    const player = room.players.find((p) => p.sessionId === row.sessionId);
    const isAI = Boolean(player ? player.isAI : row.isAI);
    const effectiveCoinDelta = (!isAI && winnerIsAI && !row.isWinner && row.adjustedScore < 0)
      ? 0
      : row.adjustedScore;
    return {
      sessionId: row.sessionId,
      name: player ? player.name : row.name,
      isAI,
      memberId: !isAI && player ? (player.memberId || null) : null,
      isWinner: Boolean(row.isWinner),
      rank: Number(row.rank || (row.isWinner ? 1 : 2)),
      adjustedScore: Number(row.adjustedScore || 0),
      coinDelta: effectiveCoinDelta,
    };
  });

  const settlementBySid = await authService.settleMatchRatingsAndCoins(matchEntries, {
    goldStake: Number(room.goldStake || 0),
  });
  const anySettled = settlementBySid.size > 0;

  for (const [sid, settled] of settlementBySid.entries()) {
    const player = room.players.find((p) => p.sessionId === sid);
    if (!player || player.isAI) continue;

    player.coins = settled.nextCoins;
    player.gold = settled.nextGold;
    player.rating = settled.nextRating;
    player.level = settled.nextLevel;

    if (player.socketId) {
      const sock = io.sockets.sockets.get(player.socketId);
      if (sock) {
        sock.data.coins = settled.nextCoins;
        sock.data.gold = settled.nextGold;
        sock.data.rating = settled.nextRating;
        sock.data.level = settled.nextLevel;
        const lu = lobbyUsers.get(sock.id);
        if (lu) {
          lu.coins = settled.nextCoins;
          lu.gold = settled.nextGold;
          lu.rating = settled.nextRating;
          lu.level = settled.nextLevel;
        }
        sock.emit('auth:profileUpdate', {
          member: settled.member,
          coinDelta: settled.actualDelta,
          goldDelta: settled.goldDelta,
          xpDelta: settled.xpDelta,
          prevLevel: settled.prevLevel,
          nextLevel: settled.nextLevel,
          leveledUp: settled.leveledUp,
          requestedDelta: settled.requestedDelta,
          prevRating: settled.prevRating,
          nextRating: settled.nextRating,
          ratingDelta: settled.ratingDelta,
        });
      }
    }
  }

  // 챌린지 4연승 최종 우승 시 +10,000 골드 보너스 지급
  if (room.isChallengeRoom && !winnerIsAI && Number(room.challengeStreak || 0) >= 4 && result.winner) {
    const winPlayer = room.players.find((p) => p.sessionId === result.winner.sessionId);
    if (winPlayer && !winPlayer.isAI && winPlayer.memberId) {
      try {
        const updatedMember = await authService.awardBonusGold(winPlayer.memberId, CHALLENGE_WIN_GOLD_BONUS);
        if (updatedMember && winPlayer.socketId) {
          const sock = io.sockets.sockets.get(winPlayer.socketId);
          if (sock) {
            sock.data.gold = updatedMember.gold;
            const lu = lobbyUsers.get(sock.id);
            if (lu) lu.gold = updatedMember.gold;
            sock.emit('auth:profileUpdate', {
              member: updatedMember,
              bonusGold: CHALLENGE_WIN_GOLD_BONUS,
              bonusReason: '4연승 챌린지 우승 보너스',
            });
          }
        }
      } catch (bonusErr) {
        console.error('[ChallengeBonusGoldError]', bonusErr);
      }
    }
  }

  // 모든 게임(챌린지, 연습모드, 대회모드) 결과, 점수 및 엘로 레이팅 변동 영구 기록
  try {
    const modeKey = room.isChallengeRoom
      ? 'challenge'
      : (room.gameMode === 'tournament' ? 'tournament' : 'practice');
    const historyRows = (result.rows || []).map((r) => {
      const p = room.players.find((pl) => pl.sessionId === r.sessionId);
      const s = settlementBySid.get(r.sessionId);
      const docId = s
        ? s.docId
        : (r.isAI ? authService.getAIMemberId(r.name) : (p ? (p.memberId || null) : null));
      return {
        name: r.name,
        memberId: docId || null,
        isAI: Boolean(r.isAI),
        isWinner: Boolean(r.isWinner),
        rank: Number(r.rank || 1),
        adjustedScore: Number(r.adjustedScore || 0),
        rawSum: Number(r.rawSum || 0),
        leftCount: Number(r.leftCount || 0),
        coinDelta: s && !s.isAI ? Number(s.actualDelta || 0) : null,
        goldDelta: s && !s.isAI ? Number(s.goldDelta || 0) : null,
        ratingDelta: s ? Number(s.ratingDelta || 0) : null,
        newRating: s ? Number(s.nextRating || 1000) : null,
      };
    });
    const winnerPlayer = room.players.find((pl) => pl.sessionId === result.winner?.sessionId);
    const winnerSettlement = result.winner ? settlementBySid.get(result.winner.sessionId) : null;
    const participantMemberIds = Array.from(
      new Set(historyRows.map((hr) => hr.memberId).filter(Boolean))
    );
    if (room.replayData && Array.isArray(room.replayData.frames) && room.replayData.frames.length < 305) {
      const winnerIdx = result.winner
        ? room.players.findIndex((pl) => pl.sessionId === result.winner.sessionId)
        : Number(room.currentPlayerIndex || 0);
      room.replayData.frames.push(
        captureReplayFrame(room, {
          action: 'gameover',
          actorIdx: winnerIdx >= 0 ? winnerIdx : 0,
          msg: `🏆 ${result.winner ? result.winner.name : ''}님 승리!`,
        })
      );
    }

    await authService.recordGameHistory({
      roomCode: room.code,
      gameMode: modeKey,
      setNumber: Array.isArray(room.setScoreHistory) ? room.setScoreHistory.length : 1,
      winnerName: result.winner ? result.winner.name : '',
      winnerMemberId: winnerSettlement
        ? winnerSettlement.docId
        : (winnerPlayer && !winnerPlayer.isAI ? (winnerPlayer.memberId || null) : authService.getAIMemberId(result.winner?.name)),
      winnerIsAI: Boolean(result.winner && result.winner.isAI),
      totalWinnerGain: Number(result.totalLoserPenalty || 0),
      challengeStreak: room.isChallengeRoom ? Number(room.challengeStreak || 0) : null,
      participantMemberIds,
      rows: historyRows,
      replay: room.replayData || null,
    });
  } catch (histErr) {
    console.error('[GameHistorySaveError]', histErr);
  }

  if (!anySettled || !room.gameOverData) return;

  room.gameOverData.rows = (room.gameOverData.rows || []).map((r) => {
    const s = settlementBySid.get(r.sessionId);
    if (!s) return r;
    return {
      ...r,
      isMember: !s.isAI,
      coinDelta: s.isAI ? null : s.actualDelta,
      newCoins: s.isAI ? null : s.nextCoins,
      ratingDelta: s.ratingDelta,
      newRating: s.nextRating,
    };
  });

  room.gameOverData.standings = (room.gameOverData.standings || []).map((st) => {
    const s = settlementBySid.get(st.sessionId);
    if (!s) return st;
    return {
      ...st,
      isMember: !s.isAI,
      coinDelta: s.isAI ? null : s.actualDelta,
      newCoins: s.isAI ? null : s.nextCoins,
      ratingDelta: s.ratingDelta,
      newRating: s.nextRating,
    };
  });

  broadcastRoom(room);
  broadcastLobbyUpdate();
}



  const { executeAITurn, computeSniperHintForPlayer } = createAIEngine({
    broadcastRoom,
    advanceToNextPlayer,
    triggerGameOver,
  });


// ==================== SOCKET.IO HANDLERS ====================
function hasAnyConnectedHuman(room) {
  return (
    room.players.some((p) => !p.isAI && p.connected) ||
    (room.spectators || []).some((s) => s.connected)
  );
}

function cleanupRoomIfEmpty(code) {
  const room = rooms.get(code);
  if (!room || room.isTournamentRoom) return;
  if (!hasAnyConnectedHuman(room)) {
    if (room.cleanupTimeout) clearTimeout(room.cleanupTimeout);
    room.cleanupTimeout = setTimeout(() => {
      const r = rooms.get(code);
      if (r && !hasAnyConnectedHuman(r)) {
        clearRoomTimers(r);
        rooms.delete(code);
        clearLobbyRoomCode(code);
        pushLobbySystemMessage(`⛔ 게임방 [${code}]이 종료되었습니다.`);
        broadcastLobbyUpdate();
      }
    }, 1000 * 60 * 10);
  }
}

function leaveCurrentRoom(socket) {
  const code = socket.data.roomCode;
  const sid = socket.data.sessionId;
  if (!code) return;
  socket.leave(code);
  socket.data.roomCode = null;

  const room = rooms.get(code);
  if (!room) return;

  const specIdx = (room.spectators || []).findIndex((s) => s.sessionId === sid);
  if (specIdx !== -1) {
    const spec = room.spectators[specIdx];
    room.spectators.splice(specIdx, 1);
    broadcastRoom(room, { msg: `👀 ${withNimi(spec.name)} 관전을 종료했습니다.`, tone: 'info' });
    broadcastLobbyUpdate();
    cleanupRoomIfEmpty(code);
    return;
  }

  if (room.phase === 'waiting') {
    room.players = room.players.filter((p) => p.sessionId !== sid);
    if (room.players.length === 0) {
      if (room.isTournamentRoom) {
        room.hostSessionId = null;
        broadcastLobbyUpdate();
        return;
      }
      clearRoomTimers(room);
      rooms.delete(code);
      clearLobbyRoomCode(code);
      pushLobbySystemMessage(`⛔ 게임방 [${code}]이 종료되었습니다.`);
      broadcastLobbyUpdate();
      return;
    }
    if (room.hostSessionId === sid) {
      const nextHuman = room.players.find((p) => !p.isAI && !p.hasLeft && p.connected);
      room.hostSessionId = nextHuman ? nextHuman.sessionId : null;
    }
    syncEarliestStartOrderHost(room);
    broadcastRoom(room);
    broadcastLobbyUpdate();
    return;
  }

  const p = room.players.find((x) => x.sessionId === sid);
  if (p) {
    p.connected = false;
    p.socketId = null;
    p.hasLeft = true;

    if (room.hostSessionId === sid) {
      const nextHost = room.players.find((x) => !x.isAI && x.connected && x.sessionId !== sid);
      if (nextHost) {
        room.hostSessionId = nextHost.sessionId;
      }
    }

    if (!hasAnyConnectedHuman(room)) {
      clearRoomTimers(room);
      if (room.isChallengeRoom && room.phase === 'gameover') {
        closeRoomCompletely(room, `☕ 챌린지 방 [${code}]이 종료되었습니다.`);
        return;
      }
      cleanupRoomIfEmpty(code);
      broadcastLobbyUpdate();
      return;
    }

    if (
      room.phase === 'playing' &&
      room.redealState &&
      room.redealState.active &&
      !room.redealState.aiRedealPending &&
      room.redealState.eligibleSessionIds.includes(sid) &&
      !room.redealState.decidedSessionIds.includes(sid)
    ) {
      const pairCount = (room.redealState.pairsBySessionId?.[sid] || []).length;
      if ((room.redealCount || 0) < MAX_CONSECUTIVE_REDEALS) {
        room.redealCount = (room.redealCount || 0) + 1;
        startInitialDealFlow(room, [
          {
            msg: `🔄 ${p.name}(🤖 AI대리)님이 동일 색상·숫자 ${pairCount}쌍으로 패 재분배를 요청했습니다! 다시 배분합니다.`,
            tone: 'info',
          },
        ]);
      } else {
        room.redealState.decidedSessionIds.push(sid);
        const allDecided = room.redealState.eligibleSessionIds.every((id) =>
          room.redealState.decidedSessionIds.includes(id)
        );
        if (allDecided) finishRedealCheckAndStartFirstTurn(room);
        else broadcastRoom(room);
      }
      broadcastLobbyUpdate();
      return;
    }

    if (
      room.phase === 'playing' &&
      !(room.redealState && room.redealState.active) &&
      room.players[room.currentPlayerIndex]?.sessionId === sid
    ) {
      if (room.turnSnapshot) {
        room.board = cloneBoard(room.turnSnapshot.board);
        p.rack = cloneRack(room.turnSnapshot.rack);
      }
      clearRoomTimers(room);
      broadcastRoom(room, { msg: `${withNimi(p.name)} 방을 떠나 🤖 컴퓨터가 이어서 플레이합니다.`, tone: 'info' });
      room.aiTimeout = setTimeout(() => {
        try {
          if (room.phase === 'playing' && room.players[room.currentPlayerIndex] === p) {
            executeAITurn(room);
          }
        } catch (err) {
          console.error('[LeftPlayerAIError]', err);
        }
      }, 600);
    } else {
      broadcastRoom(room, { msg: `${withNimi(p.name)} 방을 떠났습니다. (차례 시 🤖 컴퓨터가 이어서 플레이합니다)`, tone: 'info' });
    }
    broadcastLobbyUpdate();
  }
}

io.on('connection', (socket) => {
  async function resolveIdentity(rawName, authToken, sid = null) {
    if (authToken) {
      const member = await authService.getMemberFromToken(authToken);
      if (member) {
        enforceSingleMemberSession(member.id, socket, sid || socket.data.sessionId || socket.id);
        socket.data.memberId = member.id;
        socket.data.isMember = true;
        socket.data.avatarId = member.avatarId || null;
        socket.data.level = member.level;
        socket.data.coins = member.coins;
        socket.data.gold = Math.max(0, Math.round(Number(member.gold ?? INITIAL_GOLD)));
        return {
          name: member.nickname,
          memberId: member.id,
          isMember: true,
          avatarId: member.avatarId || null,
          level: member.level,
          coins: member.coins,
          gold: Math.max(0, Math.round(Number(member.gold ?? INITIAL_GOLD))),
        };
      }
    }
    if (socket.data.memberId && !authToken) {
      const member = await authService.getMemberById(socket.data.memberId);
      if (member) {
        enforceSingleMemberSession(member.id, socket, sid || socket.data.sessionId || socket.id);
        socket.data.avatarId = member.avatarId || null;
        socket.data.level = member.level;
        socket.data.coins = member.coins;
        socket.data.gold = Math.max(0, Math.round(Number(member.gold ?? INITIAL_GOLD)));
        return {
          name: member.nickname,
          memberId: member.id,
          isMember: true,
          avatarId: member.avatarId || null,
          level: member.level,
          coins: member.coins,
          gold: Math.max(0, Math.round(Number(member.gold ?? INITIAL_GOLD))),
        };
      }
    }
    socket.data.memberId = null;
    socket.data.isMember = false;
    socket.data.avatarId = null;
    socket.data.level = null;
    socket.data.coins = null;
    const cleanName = String(rawName || socket.data.playerName || '게스트').trim().slice(0, 14) || '게스트';
    return { name: cleanName, memberId: null, isMember: false, avatarId: null, level: null, coins: null };
  }

  function enforceSingleMemberSession(memberId, currentSocket, currentSid) {
    if (!memberId || !currentSocket) return;
    const prev = activeMemberSockets.get(memberId);
    if (prev && prev.socketId !== currentSocket.id) {
      const oldSock = io.sockets.sockets.get(prev.socketId);
      if (oldSock && oldSock.connected) {
        // 같은 브라우저 탭의 단순 소켓 재연결(sessionId 동일)이 아닌 다른 세션 접속 시 이전 접속 강제 종료
        if (!prev.sessionId || prev.sessionId !== currentSid) {
          oldSock.data.kickedByDuplicate = true;
          oldSock.emit('auth:kicked', {
            message: '다른 기기 또는 창에서 같은 아이디로 접속하여 현재 접속이 종료되었습니다.',
          });
          setTimeout(() => {
            try { oldSock.disconnect(true); } catch (_e) {}
          }, 150);
        }
      }
    }
    activeMemberSockets.set(memberId, {
      socketId: currentSocket.id,
      sessionId: currentSid,
    });
  }

  socket.on('lobby:enter', async ({ name, sessionId, authToken } = {}, cb = () => {}) => {
    try {
      const sid = String(sessionId || socket.id);
      const identity = await resolveIdentity(name, authToken, sid);
      if (!identity.isMember) {
        const taken = await authService.isNicknameTaken(identity.name);
        if (taken) {
          return cb({ error: '이미 가입된 회원의 닉네임입니다. 회원 로그인하거나 다른 게스트 닉네임을 입력해 주세요.' });
        }
      }

      const cleanName = identity.name;
      let attendanceAwarded = 0;
      if (identity.isMember && identity.memberId) {
        try {
          const att = await authService.claimDailyAttendance(identity.memberId);
          if (att && att.member) {
            identity.gold = att.member.gold;
            socket.data.gold = att.member.gold;
            if (att.awarded) {
              attendanceAwarded = att.amount;
              socket.emit('auth:profileUpdate', {
                member: att.member,
                attendanceGold: att.amount,
              });
            }
          }
        } catch (attErr) {
          console.error('[DailyAttendanceError]', attErr);
        }
      }
      const prev = lobbyUsers.get(socket.id);
      const cleanLower = cleanName.toLowerCase();
      const alreadyPresentSameName = Array.from(lobbyUsers.values()).some(
        (u) => String(u.name || '').trim().toLowerCase() === cleanLower
      );
      const lastEnterAt = recentEnterLog.get(cleanLower) || 0;
      const recentlyAnnounced = Date.now() - lastEnterAt < 10000;

      socket.data.playerName = cleanName;
      socket.data.sessionId = sid;
      socket.join('lobby');
      lobbyUsers.set(socket.id, {
        sessionId: sid,
        name: cleanName,
        socketId: socket.id,
        memberId: identity.memberId || null,
        isMember: identity.isMember,
        avatarId: identity.avatarId || null,
        level: identity.level,
        coins: identity.coins,
      });

      const attText = attendanceAwarded > 0
        ? ` (출석보너스 ${attendanceAwarded.toLocaleString('ko-KR')}G를 받았습니다.)`
        : '';
      if (!prev) {
        if ((!alreadyPresentSameName && !recentlyAnnounced) || attendanceAwarded > 0) {
          recentEnterLog.set(cleanLower, Date.now());
          pushLobbySystemMessage(`${withNimi(cleanName)} 루미큐브 클럽에 입장했습니다.${attText}`);
        }
      } else if (prev.name !== cleanName) {
        recentEnterLog.set(cleanLower, Date.now());
        pushLobbySystemMessage(`${withNimi(prev.name)} 닉네임을 ${cleanName}(으)로 변경했습니다.${attText}`);
      } else if (attendanceAwarded > 0) {
        recentEnterLog.set(cleanLower, Date.now());
        pushLobbySystemMessage(`${withNimi(cleanName)} 루미큐브 클럽에 입장했습니다.${attText}`);
      }

      cb({
        ok: true,
        name: cleanName,
        isMember: identity.isMember,
        avatarId: identity.avatarId || null,
        level: identity.level,
        coins: identity.coins,
        messages: lobbyMessages,
        users: getLobbyUsersList(),
        rooms: getPublicRoomsList(),
      });
      broadcastLobbyUpdate();
    } catch (err) {
      cb({ error: err.message || '입장 처리 중 오류가 발생했습니다.' });
    }
  });

  socket.on('lobby:logout', () => {
    const u = lobbyUsers.get(socket.id);
    if (socket.data.memberId) {
      const active = activeMemberSockets.get(socket.data.memberId);
      if (active && active.socketId === socket.id) {
        activeMemberSockets.delete(socket.data.memberId);
      }
    }
    socket.data.memberId = null;
    socket.data.isMember = false;
    socket.data.level = null;
    socket.data.coins = null;

    if (u) {
      lobbyUsers.delete(socket.id);
      pushLobbySystemMessage(`${withNimi(u.name)} 루미큐브 클럽에서 퇴장했습니다.`);
      broadcastLobbyUpdate();
    }
  });

  socket.on('lobby:chat', ({ text } = {}, cb = () => {}) => {
    const cleanText = String(text || '').trim().slice(0, 200);
    if (!cleanText) return cb({ error: '메시지를 입력하세요.' });

    const senderName = socket.data.playerName || '플레이어';
    const sid = socket.data.sessionId || socket.id;
    pushLobbyMessage({
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'chat',
      senderName,
      sessionId: sid,
      text: cleanText,
      roomCode: null,
      timestamp: Date.now(),
    });
    cb({ ok: true });
  });

  socket.on('lobby:whisper', ({ targetSessionId, text } = {}, cb = () => {}) => {
    const cleanText = String(text || '').trim().slice(0, 300);
    if (!cleanText) return cb({ error: '메시지를 입력하세요.' });
    const senderSid = socket.data.sessionId || socket.id;
    const senderName = socket.data.playerName || '플레이어';
    const cleanTargetSid = String(targetSessionId || '').trim();
    if (!cleanTargetSid || cleanTargetSid === senderSid) {
      return cb({ error: '유효한 대화 상대를 선택해 주세요.' });
    }
    const targetUser = Array.from(lobbyUsers.values()).find((u) => u.sessionId === cleanTargetSid);
    if (!targetUser || !targetUser.socketId) {
      return cb({ error: '상대방이 현재 접속 중이 아닙니다.' });
    }
    const entry = {
      id: `dm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fromSessionId: senderSid,
      fromName: senderName,
      toSessionId: targetUser.sessionId,
      toName: targetUser.name,
      text: cleanText,
      timestamp: Date.now(),
    };
    io.to(targetUser.socketId).emit('lobby:whisper', entry);
    cb({ ok: true, entry });
  });

  socket.on('lobby:getRooms', (_payload, cb = () => {}) => {
    cb({ ok: true, users: getLobbyUsersList(), rooms: getPublicRoomsList() });
  });

  function normalizeGoldStake(rawStake, memberGold = INITIAL_GOLD) {
    const parsed = parseInt(rawStake, 10);
    const base = GOLD_STAKES.includes(parsed) ? parsed : 100;
    if (Number(memberGold) <= 0) return 100;
    return base;
  }

  socket.on('room:create', async ({ name, maxPlayers, goldStake, turnSeconds, sessionId, authToken }, cb = () => {}) => {
    const identity = await resolveIdentity(name, authToken);
    const cleanName = identity.name;
    const maxP = Math.max(2, Math.min(4, parseInt(maxPlayers, 10) || 4));
    const effectiveStake = normalizeGoldStake(goldStake, identity.gold ?? INITIAL_GOLD);
    const parsedTurnSec = parseInt(turnSeconds, 10);
    const effectiveTurnSeconds = (parsedTurnSec === 15 || parsedTurnSec === 30 || parsedTurnSec === 40) ? parsedTurnSec : TURN_SECONDS;
    const sid = String(sessionId || socket.id);

    socket.data.sessionId = sid;
    socket.data.playerName = cleanName;
    if (socket.data.roomCode) leaveCurrentRoom(socket);

    const code = rules.generateRoomCode(rooms);
    const room = {
      code,
      createdAt: Date.now(),
      phase: 'waiting',
      maxPlayers: maxP,
      goldStake: effectiveStake,
      turnSeconds: effectiveTurnSeconds,
      aiDifficulty: 'pro',
      gameMode: 'practice',
      hostSessionId: sid,
      players: [
        {
          sessionId: sid,
          socketId: socket.id,
          name: cleanName,
          memberId: identity.memberId,
          avatarId: identity.avatarId || null,
          level: identity.level,
          coins: identity.coins,
          isAI: false,
          connected: true,
          hasLeft: false,
          hasMelded: false,
          holdTurns: 0,
          recentPlayStreak: 0,
          rack: [],
        },
      ],
      spectators: [],
      pool: [],
      board: createEmptyBoard(),
      currentPlayerIndex: 0,
      turnSnapshot: null,
      playedFromRackIds: new Set(),
      recentAITileIds: new Set(),
      consecutivePasses: 0,
      finalRoundJustTriggered: false,
      finalRoundTurnsLeft: null,
      finalRoundTriggerName: null,
      finalRoundTriggerSessionId: null,
      timeLeft: effectiveTurnSeconds,
      timerInterval: null,
      aiTimeout: null,
      aiStepTimeouts: [],
      redealState: null,
      redealCount: 0,
      redealInterval: null,
      redealTimeout: null,
      aiAutoPlayTimeout: null,
      noShowGraceDeadline: null,
      noShowGraceTimeout: null,
      noShowParticipantIds: new Set(),
      nextSetAutoDeadline: null,
      nextSetAutoTimeout: null,
      roomAutoCloseDeadline: null,
      cleanupTimeout: null,
      messages: [],
      gameOverData: null,
      setScoreHistory: [],
      rotationState: null,
      lastPlayerSessionIds: [],
      lastWinnerSessionId: null,
    };

    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join('lobby');
    socket.join(code);

    cb({ ok: true, code });
    broadcastRoom(room);
    pushLobbySystemMessage(`${withNimi(cleanName)} 새 게임방 [${code}] (${maxP}인)을 만들었습니다!`, code);
    broadcastLobbyUpdate();
  });

  socket.on('room:join', async ({ code, name, sessionId, authToken }, cb = () => {}) => {
    const cleanCode = String(code || '').replace(/\D/g, '').slice(0, 4);
    const room = rooms.get(cleanCode);
    if (!room) return cb({ error: '존재하지 않는 4자리 방 코드입니다.' });

    const identity = await resolveIdentity(name, authToken);
    const cleanName = identity.name;
    const sid = String(sessionId || socket.id);

    let matchedTournamentPlayer = null;
    let forceTournamentSpectator = false;
    if (room.isTournamentRoom && room.tournamentMeta) {
      const goal = Number(room.tournamentMeta.targetGames || 4);
      const played = Array.isArray(room.setScoreHistory) ? room.setScoreHistory.length : 0;
      if (room.phase === 'gameover' && played >= goal) {
        return cb({ error: '이미 종료된 라운드의 토너먼트방에는 입장할 수 없습니다.' });
      }
      matchedTournamentPlayer = matchTournamentPlayer(room.tournamentMeta.allowedPlayers, identity);
      if (!matchedTournamentPlayer) {
        forceTournamentSpectator = true;
      } else {
        const placeholderSid = `tpart-${matchedTournamentPlayer.id}`;
        if (room.lastWinnerSessionId === placeholderSid) room.lastWinnerSessionId = sid;
        if (room.rotationState && Array.isArray(room.rotationState.baseOrder)) {
          room.rotationState.baseOrder = room.rotationState.baseOrder.map((id) => (id === placeholderSid ? sid : id));
        }
        if (Array.isArray(room.lastPlayerSessionIds)) {
          room.lastPlayerSessionIds = room.lastPlayerSessionIds.map((id) => (id === placeholderSid ? sid : id));
        }
        if (Array.isArray(room.setScoreHistory)) {
          for (const entry of room.setScoreHistory) {
            if (entry.winnerSessionId === placeholderSid) entry.winnerSessionId = sid;
            if (entry.scoresBySessionId && Object.prototype.hasOwnProperty.call(entry.scoresBySessionId, placeholderSid)) {
              entry.scoresBySessionId[sid] = entry.scoresBySessionId[placeholderSid];
              delete entry.scoresBySessionId[placeholderSid];
            }
          }
        }
      }
    }

    let existing = room.players.find((p) => p.sessionId === sid);
    if (!existing && room.phase !== 'waiting') {
      const byName = room.players.find((p) => !p.isAI && (p.hasLeft || !p.connected) && p.name === cleanName);
      if (byName) {
        const oldSid = byName.sessionId;
        byName.sessionId = sid;
        if (room.hostSessionId === oldSid) room.hostSessionId = sid;
        if (room.finalRoundTriggerSessionId === oldSid) room.finalRoundTriggerSessionId = sid;
        if (room.lastWinnerSessionId === oldSid) room.lastWinnerSessionId = sid;
        if (room.rotationState && Array.isArray(room.rotationState.baseOrder)) {
          room.rotationState.baseOrder = room.rotationState.baseOrder.map((id) => (id === oldSid ? sid : id));
        }
        if (Array.isArray(room.lastPlayerSessionIds)) {
          room.lastPlayerSessionIds = room.lastPlayerSessionIds.map((id) => (id === oldSid ? sid : id));
        }
        if (room.redealState) {
          room.redealState.eligibleSessionIds = room.redealState.eligibleSessionIds.map((id) => (id === oldSid ? sid : id));
          room.redealState.decidedSessionIds = room.redealState.decidedSessionIds.map((id) => (id === oldSid ? sid : id));
          if (room.redealState.pairsBySessionId && Object.prototype.hasOwnProperty.call(room.redealState.pairsBySessionId, oldSid)) {
            room.redealState.pairsBySessionId[sid] = room.redealState.pairsBySessionId[oldSid];
            delete room.redealState.pairsBySessionId[oldSid];
          }
        }
        if (Array.isArray(room.setScoreHistory)) {
          for (const entry of room.setScoreHistory) {
            if (entry.winnerSessionId === oldSid) entry.winnerSessionId = sid;
            if (entry.scoresBySessionId && Object.prototype.hasOwnProperty.call(entry.scoresBySessionId, oldSid)) {
              entry.scoresBySessionId[sid] = entry.scoresBySessionId[oldSid];
              delete entry.scoresBySessionId[oldSid];
            }
          }
        }
        existing = byName;
      }
    }

    if (!existing && !forceTournamentSpectator && room.phase === 'waiting' && room.players.length >= room.maxPlayers) {
      return cb({ error: '방 정원이 가득 찼습니다.' });
    }

    socket.data.sessionId = sid;
    socket.data.playerName = cleanName;
    if (socket.data.roomCode && socket.data.roomCode !== cleanCode) leaveCurrentRoom(socket);

    if (existing) {
      const wasAway = existing.hasLeft || !existing.connected;
      existing.socketId = socket.id;
      existing.connected = true;
      existing.hasLeft = false;
      if (cleanName) existing.name = cleanName;
      if (identity.avatarId) existing.avatarId = identity.avatarId;
      if (Array.isArray(room.spectators)) {
        room.spectators = room.spectators.filter((s) => s.sessionId !== sid);
      }
      if (!room.players.some((p) => !p.isAI && p.connected && p.sessionId === room.hostSessionId)) {
        room.hostSessionId = sid;
      }
      if (room.cleanupTimeout) {
        clearTimeout(room.cleanupTimeout);
        room.cleanupTimeout = null;
      }
      socket.data.roomCode = cleanCode;
      socket.join('lobby');
      socket.join(cleanCode);

      if (room.phase === 'playing') {
        if (room.redealState && room.redealState.active) {
          if (room.redealState.aiRedealPending) {
            if (!room.redealTimeout) {
              room.redealTimeout = setTimeout(() => {
                room.redealTimeout = null;
                if (room.phase !== 'playing') return;
                room.redealCount = (room.redealCount || 0) + 1;
                startInitialDealFlow(room, []);
              }, 1200);
            }
          } else if (!room.redealInterval) {
            const rem = Math.max(0, Math.ceil((room.redealState.deadline - Date.now()) / 1000));
            room.redealState.timeLeft = rem;
            if (rem <= 0) finishRedealCheckAndStartFirstTurn(room);
            else startRedealCountdownTimer(room);
          }
        } else {
          const curr = room.players[room.currentPlayerIndex];
          const aiStepping = Array.isArray(room.aiStepTimeouts) && room.aiStepTimeouts.length > 0;
          if (curr && curr.sessionId === sid && !aiStepping) {
            if (room.aiTimeout) {
              clearTimeout(room.aiTimeout);
              room.aiTimeout = null;
            }
            if (!room.timerInterval) {
              startTurn(room);
            } else {
              io.to(socket.id).emit('game:yourTurn', { timeLeft: room.timeLeft });
            }
          } else if (!room.timerInterval && !aiStepping) {
            startTurn(room);
          }
        }
      }

      cb({ ok: true, code: cleanCode, reconnected: true, isSpectator: false });
      broadcastRoom(room, {
        msg: wasAway ? `${withNimi(existing.name)} 돌아와 자신의 게임을 이어서 진행합니다!` : `${withNimi(existing.name)} 다시 접속했습니다.`,
        tone: 'success',
      });
      broadcastLobbyUpdate();
      return;
    }

    if (forceTournamentSpectator || room.phase !== 'waiting') {
      if (!Array.isArray(room.spectators)) room.spectators = [];
      const existingSpec = room.spectators.find((s) => s.sessionId === sid);
      if (existingSpec) {
        existingSpec.socketId = socket.id;
        existingSpec.connected = true;
        existingSpec.name = cleanName;
      } else {
        room.spectators.push({ sessionId: sid, socketId: socket.id, name: cleanName, connected: true });
      }

      if (room.cleanupTimeout) {
        clearTimeout(room.cleanupTimeout);
        room.cleanupTimeout = null;
      }
      socket.data.roomCode = cleanCode;
      socket.join('lobby');
      socket.join(cleanCode);

      cb({ ok: true, code: cleanCode, isSpectator: true });
      broadcastRoom(room, { msg: `👀 ${withNimi(cleanName)} 관전자로 입장했습니다.`, tone: 'info' });
      broadcastLobbyUpdate();
      return;
    }

    room.players.push({
      sessionId: sid,
      socketId: socket.id,
      name: cleanName,
      memberId: identity.memberId,
      avatarId: identity.avatarId || null,
      tournamentParticipantId: matchedTournamentPlayer ? matchedTournamentPlayer.id : null,
      level: identity.level,
      coins: identity.coins,
      isAI: false,
      connected: true,
      hasLeft: false,
      hasMelded: false,
      holdTurns: 0,
      recentPlayStreak: 0,
      rack: [],
    });
    if (!room.hostSessionId) {
      room.hostSessionId = sid;
    }

    if (room.cleanupTimeout) {
      clearTimeout(room.cleanupTimeout);
      room.cleanupTimeout = null;
    }
    socket.data.roomCode = cleanCode;
    socket.join('lobby');
    socket.join(cleanCode);

    cb({ ok: true, code: cleanCode, isSpectator: false });
    broadcastRoom(room, { msg: `${withNimi(cleanName)} 입장했습니다!`, tone: 'success' });
    broadcastLobbyUpdate();
  });

  socket.on('room:setMode', ({ gameMode } = {}, cb = () => {}) => {
    const code = socket.data.roomCode;
    const sid = socket.data.sessionId;
    const room = rooms.get(code);
    if (!room) return cb({ error: '방을 찾을 수 없습니다.' });
    if (room.hostSessionId !== sid) return cb({ error: '방장만 게임 모드를 변경할 수 있습니다.' });
    if (room.phase !== 'waiting') return cb({ error: '대기실에서만 모드를 변경할 수 있습니다.' });

    room.gameMode = gameMode === 'tournament' ? 'tournament' : 'practice';
    cb({ ok: true, gameMode: room.gameMode });
    broadcastRoom(room);
  });

  socket.on('room:start', ({ fillWithAI = false, gameMode } = {}, cb = () => {}) => {
    const code = socket.data.roomCode;
    const sid = socket.data.sessionId;
    const room = rooms.get(code);
    if (!room) return cb({ error: '방을 찾을 수 없습니다.' });
    if (room.hostSessionId !== sid) return cb({ error: '방장만 게임을 시작할 수 있습니다.' });

    const mode = gameMode === 'tournament'
      ? 'tournament'
      : (gameMode === 'practice' ? 'practice' : (room.gameMode || 'practice'));
    const hasPrevHistory = Array.isArray(room.setScoreHistory) && room.setScoreHistory.length > 0;
    const res = startGameInRoom(room, Boolean(fillWithAI), Boolean(room.isTournamentRoom && hasPrevHistory), mode);
    if (res.error) return cb(res);
    cb({ ok: true });
    broadcastLobbyUpdate();
  });

  socket.on('room:close', (_payload, cb = () => {}) => {
    const code = socket.data.roomCode;
    const sid = socket.data.sessionId;
    const room = rooms.get(code);
    if (!room) return cb({ error: '방을 찾을 수 없습니다.' });
    if (room.hostSessionId !== sid) return cb({ error: '방 개설자만 방을 종료할 수 있습니다.' });

    closeRoomCompletely(room, '방 개설자가 방을 종료했습니다.');
    cb({ ok: true });
  });

  socket.on('room:resync', ({ code, sessionId } = {}, cb = () => {}) => {
    const targetCode = String(code || socket.data.roomCode || '').replace(/\D/g, '').slice(0, 4);
    const sid = String(sessionId || socket.data.sessionId || '');
    const room = rooms.get(targetCode);
    if (!room) return cb({ error: '방을 찾을 수 없습니다.' });

    const player = room.players.find((p) => p.sessionId === sid);
    const spectator = !player ? (room.spectators || []).find((s) => s.sessionId === sid) : null;
    if (!player && !spectator) return cb({ error: '방 참가자가 아닙니다.' });

    if (player) {
      player.socketId = socket.id;
      player.connected = true;
      player.hasLeft = false;
    } else if (spectator) {
      spectator.socketId = socket.id;
      spectator.connected = true;
    }

    socket.data.roomCode = targetCode;
    socket.data.sessionId = sid;
    socket.join('lobby');
    socket.join(targetCode);

    if (room.cleanupTimeout) {
      clearTimeout(room.cleanupTimeout);
      room.cleanupTimeout = null;
    }

    const aiStepping = Array.isArray(room.aiStepTimeouts) && room.aiStepTimeouts.length > 0;
    if (room.phase === 'playing' && room.redealState && room.redealState.active) {
      if (!room.redealState.aiRedealPending) {
        const rem = Math.max(0, Math.ceil((room.redealState.deadline - Date.now()) / 1000));
        room.redealState.timeLeft = rem;
        if (rem <= 0) {
          finishRedealCheckAndStartFirstTurn(room);
        } else if (!room.redealInterval) {
          startRedealCountdownTimer(room);
        }
      }
    } else if (room.phase === 'playing' && !room.timerInterval && !aiStepping) {
      startTurn(room);
    } else if (room.phase === 'playing' && room.turnDeadline) {
      room.timeLeft = Math.max(0, Math.ceil((room.turnDeadline - Date.now()) / 1000));
    }

    socket.emit('room:state', buildRoomPayloadFor(room, sid));
    socket.emit('game:timer', {
      timeLeft: room.timeLeft,
      currentPlayerIndex: room.currentPlayerIndex,
    });
    cb({ ok: true });
  });

  socket.on('game:syncRack', ({ rack }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== 'playing') return;
    const player = room.players.find((p) => p.sessionId === socket.data.sessionId);
    if (!player) return;

    const verified = verifyRackOrderOnly(player.rack, rack);
    if (verified) {
      player.rack = verified;
    }
  });

  socket.on('game:syncMove', ({ board, rack }, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== 'playing') return cb({ error: '게임 진행 중이 아닙니다.' });
    if (room.redealState && room.redealState.active) return cb({ error: '초기 패 재분배 확인 중입니다.' });

    const curr = room.players[room.currentPlayerIndex];
    if (!curr || curr.sessionId !== socket.data.sessionId) {
      return cb({ error: '내 차례가 아닙니다.' });
    }

    const verified = verifyBoardAndRackMove(room, curr, board, rack);
    if (!verified) {
      socket.emit('room:state', buildRoomPayloadFor(room, curr.sessionId));
      return cb({ error: '유효하지 않은 이동입니다.' });
    }

    room.board = verified.board;
    curr.rack = verified.rack;
    cb({ ok: true });
    io.to(room.code).emit('game:remoteDrag', { active: false });
    broadcastRoom(room);
  });

  socket.on('game:setHintStyle', ({ style } = {}) => {
    const code = socket.data.roomCode;
    const sid = socket.data.sessionId;
    if (!code || !sid) return;
    const room = rooms.get(code);
    if (!room) return;
    const me = room.players.find((p) => p.sessionId === sid);
    if (!me || me.isAI || String(me.name || '').trim() !== '달님') return;
    me.hintStyle = ['sniper', 'balanced', 'tempo', 'master'].includes(style) ? style : 'sniper';
    if (me.socketId) {
      io.to(me.socketId).emit('room:state', buildRoomPayloadFor(room, sid));
    }
  });

  socket.on('game:dragPreview', (payload = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== 'playing') return;
    if (room.redealState && room.redealState.active) return;
    const curr = room.players[room.currentPlayerIndex];
    if (!curr || curr.sessionId !== socket.data.sessionId) return;

    if (!payload.active) {
      socket.to(room.code).emit('game:remoteDrag', { active: false });
      return;
    }

    const row = Number(payload.row);
    const col = Number(payload.col);
    if (!Number.isFinite(row) || !Number.isFinite(col)) return;
    const tiles = Array.isArray(payload.tiles) ? payload.tiles.slice(0, 13) : [];
    if (tiles.length === 0) return;

    socket.to(room.code).emit('game:remoteDrag', {
      active: true,
      playerName: curr.name,
      row: Math.max(0, Math.min(GRID_ROWS - 1, Math.round(row))),
      col: Math.max(0, Math.min(GRID_COLS - 1, Math.round(col))),
      tiles,
    });
  });

  socket.on('room:chat', ({ text } = {}, cb = () => {}) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return cb({ error: '참여 중인 방이 없습니다.' });

    const cleanText = String(text || '').trim().slice(0, 200);
    if (!cleanText) return cb({ error: '메시지를 입력하세요.' });

    const sid = socket.data.sessionId || socket.id;
    const player = room.players.find((p) => p.sessionId === sid);
    const spectator = !player ? (room.spectators || []).find((s) => s.sessionId === sid) : null;
    const senderName = (player && player.name) || (spectator && spectator.name) || socket.data.playerName || '플레이어';

    const entry = {
      id: `rmsg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      senderName,
      sessionId: sid,
      isSpectator: !player && Boolean(spectator),
      text: cleanText,
      timestamp: Date.now(),
    };

    if (!Array.isArray(room.messages)) room.messages = [];
    room.messages.push(entry);
    if (room.messages.length > 60) {
      room.messages.splice(0, room.messages.length - 60);
    }

    io.to(room.code).emit('room:chatMessage', entry);
    cb({ ok: true });
  });

  socket.on('game:endTurn', (_payload, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== 'playing') return cb({ error: '게임 진행 중이 아닙니다.' });
    if (room.redealState && room.redealState.active) return cb({ error: '초기 패 재분배 확인 중입니다.' });

    const curr = room.players[room.currentPlayerIndex];
    if (!curr || curr.sessionId !== socket.data.sessionId) {
      return cb({ error: '내 차례가 아닙니다.' });
    }

    const evalRes = evaluateTurnState(room);
    if (evalRes.playedCount === 0) {
      if (!evalRes.allValid) {
        cb({ error: '바닥에 미완성 세트가 있습니다. 유효하게 맞춘 뒤 뽑아주세요.' });
        return;
      }
      curr.recentPlayStreak = 0;
      if (room.pool.length > 0) {
        drawTileFromPool(room, curr);
        room.consecutivePasses++;
        cb({ ok: true, action: 'draw' });
        advanceToNextPlayer(room, { msg: `${withNimi(curr.name)} 타일 1장을 뽑았습니다.`, tone: 'info' });
      } else {
        room.consecutivePasses++;
        cb({ ok: true, action: 'pass' });
        advanceToNextPlayer(room, { msg: `${withNimi(curr.name)} 패스했습니다.`, tone: 'info' });
      }
      return;
    }

    if (evalRes.canConfirm) {
      cb({ ok: true, action: 'confirm' });
      confirmTurnSuccess(room);
      return;
    }

    cb({ error: evalRes.reason });
  });

  socket.on('game:resetTurn', (_payload, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== 'playing') return cb({ error: '게임 진행 중이 아닙니다.' });
    if (room.redealState && room.redealState.active) return cb({ error: '초기 패 재분배 확인 중입니다.' });

    const curr = room.players[room.currentPlayerIndex];
    if (!curr || curr.sessionId !== socket.data.sessionId) {
      return cb({ error: '내 차례가 아닙니다.' });
    }
    if (!room.turnSnapshot) {
      return cb({ error: '되돌릴 기록이 없습니다.' });
    }

    room.board = cloneBoard(room.turnSnapshot.board);
    curr.rack = cloneRack(room.turnSnapshot.rack);
    io.to(room.code).emit('game:remoteDrag', { active: false });
    broadcastRoom(room);
    cb({ ok: true });
  });

  socket.on('game:redealDecision', ({ decision } = {}, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== 'playing' || !room.redealState || !room.redealState.active) {
      return cb({ error: '현재 패 재분배 확인 시간이 아닙니다.' });
    }
    if (room.redealState.aiRedealPending) {
      return cb({ error: 'AI 패 재분배가 진행 중입니다.' });
    }

    const sid = socket.data.sessionId;
    if (!room.redealState.eligibleSessionIds.includes(sid)) {
      return cb({ error: '동일 색상·숫자 3쌍 이상을 받은 플레이어만 요청할 수 있습니다.' });
    }
    if (room.redealState.decidedSessionIds.includes(sid)) {
      return cb({ ok: true });
    }

    const player = room.players.find((p) => p.sessionId === sid);
    const pairCount = (room.redealState.pairsBySessionId?.[sid] || []).length;

    if (decision === 'redeal') {
      cb({ ok: true, action: 'redeal' });
      room.redealCount = (room.redealCount || 0) + 1;
      startInitialDealFlow(room, [
        {
          msg: `🔄 ${withNimi(player ? player.name : '플레이어')} 동일 색상·숫자 ${pairCount}쌍으로 재시작을 요청했습니다! 패를 다시 배분합니다.`,
          tone: 'info',
        },
      ]);
      return;
    }

    room.redealState.decidedSessionIds.push(sid);
    cb({ ok: true, action: 'keep' });

    const allDecided = room.redealState.eligibleSessionIds.every((id) =>
      room.redealState.decidedSessionIds.includes(id)
    );
    if (allDecided) {
      finishRedealCheckAndStartFirstTurn(room);
    } else {
      broadcastRoom(room);
    }
  });

  socket.on('challenge:start', async ({ name, goldStake, sessionId, authToken } = {}, cb = () => {}) => {
    try {
      const identity = await resolveIdentity(name, authToken);
      if (!identity.isMember || !identity.memberId) {
        return cb({ error: '4연승 챌린지는 카카오 로그인 또는 회원 로그인 후에만 참여할 수 있습니다.' });
      }
      const cleanName = identity.name;
      let attendanceAwarded = 0;
      if (identity.isMember && identity.memberId) {
        try {
          const att = await authService.claimDailyAttendance(identity.memberId);
          if (att && att.member) {
            identity.gold = att.member.gold;
            socket.data.gold = att.member.gold;
            if (att.awarded) {
              attendanceAwarded = att.amount;
              socket.emit('auth:profileUpdate', {
                member: att.member,
                attendanceGold: att.amount,
              });
            }
          }
        } catch (attErr) {
          console.error('[DailyAttendanceError]', attErr);
        }
      }
      const sid = String(sessionId || socket.id);

      socket.data.sessionId = sid;
      socket.data.playerName = cleanName;
      if (socket.data.roomCode) leaveCurrentRoom(socket);

      // 동일 회원이 이전에 열었던 미종료 챌린지 방이 남아있으면 즉시 정리
      for (const [oldCode, oldRoom] of Array.from(rooms.entries())) {
        if (!oldRoom || !oldRoom.isChallengeRoom) continue;
        const isMine = (oldRoom.players || []).some(
          (pl) => !pl.isAI && ((identity.memberId && pl.memberId === identity.memberId) || pl.sessionId === sid)
        );
        if (isMine) {
          closeRoomCompletely(oldRoom, `☕ 새 챌린지 도전을 시작하여 기존 방 [${oldCode}]이 종료되었습니다.`);
        }
      }

      const code = rules.generateRoomCode(rooms);
      const effectiveStake = normalizeGoldStake(goldStake, identity.gold ?? INITIAL_GOLD);
      const room = {
        code,
        createdAt: Date.now(),
        phase: 'waiting',
        maxPlayers: 4,
        goldStake: effectiveStake,
        aiDifficulty: 'pro',
        gameMode: 'practice',
        isChallengeRoom: true,
        challengeStreak: 0,
        hostSessionId: sid,
        players: [
          {
            sessionId: sid,
            socketId: socket.id,
            name: cleanName,
            memberId: identity.memberId,
            avatarId: identity.avatarId || null,
            level: identity.level,
            coins: identity.coins,
            isAI: false,
            connected: true,
            hasLeft: false,
            hasMelded: false,
            holdTurns: 0,
            recentPlayStreak: 0,
            rack: [],
          },
        ],
        spectators: [],
        pool: [],
        board: createEmptyBoard(),
        currentPlayerIndex: 0,
        turnSnapshot: null,
        playedFromRackIds: new Set(),
        recentAITileIds: new Set(),
        consecutivePasses: 0,
        finalRoundJustTriggered: false,
        finalRoundTurnsLeft: null,
        finalRoundTriggerName: null,
        finalRoundTriggerSessionId: null,
        timeLeft: TURN_SECONDS,
        timerInterval: null,
        aiTimeout: null,
        aiStepTimeouts: [],
        redealState: null,
        redealCount: 0,
        redealInterval: null,
        redealTimeout: null,
        cleanupTimeout: null,
        messages: [],
        gameOverData: null,
        setScoreHistory: [],
        rotationState: null,
        lastPlayerSessionIds: [],
        lastWinnerSessionId: null,
      };

      rooms.set(code, room);
      socket.data.roomCode = code;
      socket.join('lobby');
      socket.join(code);

      const res = startGameInRoom(room, true, false, 'practice');
      if (res.error) {
        rooms.delete(code);
        return cb(res);
      }

      cb({ ok: true, code });
      broadcastLobbyUpdate();
      io.to(code).emit('room:toast', {
        msg: '☕ 스타벅스 4연승 챌린지 시작! AI 3명을 상대로 4연승에 도전하세요!',
        tone: 'success',
      });
    } catch (err) {
      cb({ error: err.message || '챌린지 시작 중 오류가 발생했습니다.' });
    }
  });

  socket.on('game:playAgain', (_payload, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb({ error: '방을 찾을 수 없습니다.' });
    if (room.hostSessionId !== socket.data.sessionId) return cb({ error: '방장만 다시 시작할 수 있습니다.' });
    if (room.phase !== 'gameover') return cb({ error: '게임 종료 후에만 다시 시작할 수 있습니다.' });
    if (
      room.isTournamentRoom &&
      room.tournamentMeta &&
      Array.isArray(room.setScoreHistory) &&
      room.setScoreHistory.length >= Number(room.tournamentMeta.targetGames || 4)
    ) {
      return cb({ error: '이미 모든 세트가 종료되었습니다. 잠시 후 대기실로 이동합니다.' });
    }

    if (room.isChallengeRoom && (room.challengeStreak === 0 || room.challengeStreak >= 4)) {
      room.challengeStreak = 0;
      room.setScoreHistory = [];
    }

    const hadAI = room.players.some((p) => p.isAI);
    const res = startGameInRoom(room, hadAI, true, room.gameMode || 'practice');
    if (res.error) return cb(res);
    cb({ ok: true });
    broadcastLobbyUpdate();
  });

  socket.on('room:leave', () => {
    leaveCurrentRoom(socket);
  });

  socket.on('disconnect', () => {
    if (socket.data.memberId) {
      const active = activeMemberSockets.get(socket.data.memberId);
      if (active && active.socketId === socket.id) {
        activeMemberSockets.delete(socket.data.memberId);
      }
    }
    const wasInLobby = lobbyUsers.delete(socket.id);
    if (wasInLobby) broadcastLobbyUpdate();

    const code = socket.data.roomCode;
    const sid = socket.data.sessionId;
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;

    const specIdx = (room.spectators || []).findIndex((s) => s.sessionId === sid);
    if (specIdx !== -1) {
      room.spectators.splice(specIdx, 1);
      broadcastRoom(room);
      broadcastLobbyUpdate();
      cleanupRoomIfEmpty(code);
      return;
    }

    const p = room.players.find((x) => x.sessionId === sid);
    if (p) {
      p.connected = false;
      p.socketId = null;
      if (room.phase === 'waiting') {
        room.players = room.players.filter((x) => x.sessionId !== sid);
        if (room.players.length === 0) {
          if (room.isTournamentRoom) {
            room.hostSessionId = null;
            broadcastLobbyUpdate();
            return;
          }
          clearRoomTimers(room);
          rooms.delete(code);
          clearLobbyRoomCode(code);
          pushLobbySystemMessage(`⛔ 게임방 [${code}]이 종료되었습니다.`);
          broadcastLobbyUpdate();
          return;
        }
        if (room.hostSessionId === sid) {
          const nextHuman = room.players.find((x) => !x.isAI && !x.hasLeft && x.connected);
          room.hostSessionId = nextHuman ? nextHuman.sessionId : null;
        }
        syncEarliestStartOrderHost(room);
      } else {
        if (!hasAnyConnectedHuman(room)) {
          clearRoomTimers(room);
          cleanupRoomIfEmpty(code);
          broadcastLobbyUpdate();
          return;
        }
        if (
          room.phase === 'playing' &&
          !(room.redealState && room.redealState.active) &&
          room.players[room.currentPlayerIndex]?.sessionId === sid &&
          !room.aiTimeout &&
          (!room.aiStepTimeouts || room.aiStepTimeouts.length === 0)
        ) {
          room.aiTimeout = setTimeout(() => {
            try {
              if (room.phase === 'playing' && room.players[room.currentPlayerIndex] === p && !p.connected) {
                if (room.turnSnapshot) {
                  room.board = cloneBoard(room.turnSnapshot.board);
                  p.rack = cloneRack(room.turnSnapshot.rack);
                }
                executeAITurn(room);
              }
            } catch (err) {
              console.error('[DisconnectAIError]', err);
            }
          }, 2800);
        }
      }
      io.to(room.code).emit('game:remoteDrag', { active: false });
      broadcastRoom(room);
      broadcastLobbyUpdate();
      cleanupRoomIfEmpty(code);
    }
  });
});

  return {
    rooms,
    lobbyUsers,
    getPublicRoomsList,
    broadcastLobbyUpdate,
    pushLobbySystemMessage,
    createOrEnsureTournamentRoom,
    removeTournamentRoomsForRound,
    setTournamentSetFinishedHandler,
    setDalnimHintEnabled,
  };
}

module.exports = { attachGameHandlers };
