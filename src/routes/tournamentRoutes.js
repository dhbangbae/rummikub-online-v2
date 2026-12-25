'use strict';

const express = require('express');
const db = require('../services/firebase');
const solapi = require('../services/solapi');
const authService = require('../services/authService');
const { TOURNAMENT_ADMIN_PASSWORD, AI_NAMES } = require('../config/constants');

const { COLLECTIONS } = db;

const DEFAULT_SETTINGS = {
  tournamentActive: true,
  round1Games: 4,
  round2Games: 4,
  finalGames: 1,
  maxParticipants: 32,
  showPopup: false,
  popupTitle: '루미큐브 온라인 토너먼트',
  popupDate: '',
  scheduledAt: null,
  popupLocation: '온라인 루미큐브 클럽',
  popupFee: '',
  popupContent: '',
  smsText: '',
};

function maskPhone(phone) {
  const clean = solapi.normalizePhone(phone);
  if (clean.length !== 11) return '';
  return clean.replace(/(\d{3})\d{4}(\d{4})/, '$1-****-$2');
}

function getTargetGamesForRound(settings, roundNum) {
  if (roundNum === 1) return Number(settings.round1Games) || 4;
  if (roundNum === 2) return Number(settings.round2Games) || 4;
  return Number(settings.finalGames) || 1;
}

async function getHallOfFameList(limit = 10) {
  const historyDocs = await db.listDocs(COLLECTIONS.TOURNAMENT_HISTORY);
  const items = [];
  for (const h of historyDocs) {
    if (h.type === 'hall_of_fame' && h.championName) {
      items.push({
        id: h.id,
        title: h.title || '루미큐브 온라인 토너먼트',
        playedAt: h.playedAt || h.savedAt || h.createdAt || null,
        championName: h.championName,
        championWins: Number(h.championWins || 0),
        championScore: Number(h.championScore || 0),
        finalists: Array.isArray(h.finalists) ? h.finalists : [],
      });
    }
  }
  items.sort((a, b) => new Date(b.playedAt || 0) - new Date(a.playedAt || 0));
  return items.slice(0, limit);
}

function sanitizeStateForPublic(full, isAdmin = false) {
  if (isAdmin) return full;

  return {
    settings: {
      ...full.settings,
      smsText: undefined,
    },
    applications: full.applications.map((a) => ({
      id: a.id,
      name: a.name,
      nickname: a.nickname || a.name,
      phoneMasked: maskPhone(a.phone),
      status: a.status,
      isVerified: Boolean(a.isVerified),
      isWaitlist: Boolean(a.isWaitlist),
      isManual: Boolean(a.isManual),
      isAI: Boolean(a.isAI),
      memberId: a.memberId || null,
      createdAt: a.createdAt || null,
    })),
    matches: full.matches.map((m) => ({
      id: m.id,
      round: m.round,
      tableNumber: m.tableNumber,
      roomCode: m.roomCode || null,
      targetGames: m.targetGames || getTargetGamesForRound(full.settings, m.round),
      setsPlayed: Number(m.setsPlayed || 0),
      status: m.status || 'waiting',
      players: (m.players || []).map((p) => ({
        id: p.id,
        name: p.name,
        nickname: p.nickname || p.name,
        memberId: p.memberId || null,
        isAI: Boolean(p.isAI),
      })),
      results: m.results || {},
    })),
    hallOfFame: Array.isArray(full.hallOfFame) ? full.hallOfFame : [],
  };
}

function createTournamentRouter(io, gameManager, options = {}) {
  const router = express.Router();
  const isPractice = Boolean(options && options.isPractice);
  const SCOPE = isPractice ? 'practice' : 'official';
  const SOCKET_EVENT = isPractice ? 'practiceTournament:update' : 'tournament:update';
  const COLLECTIONS = isPractice
    ? {
        ...db.COLLECTIONS,
        TOURNAMENT_APPS: db.COLLECTIONS.PRACTICE_TOURNAMENT_APPS,
        TOURNAMENT_MATCHES: db.COLLECTIONS.PRACTICE_TOURNAMENT_MATCHES,
        TOURNAMENT_SETTINGS: db.COLLECTIONS.PRACTICE_TOURNAMENT_SETTINGS,
      }
    : db.COLLECTIONS;
  const DEFAULT_SETTINGS = isPractice
    ? {
        tournamentActive: false,
        round1Games: 2,
        round2Games: 2,
        finalGames: 1,
        maxParticipants: 8,
        showPopup: false,
        popupTitle: '연습 토너먼트 (즉석 참가)',
        popupDate: '상시 · 즉석 시작',
        scheduledAt: null,
        popupLocation: '온라인 루미큐브 클럽',
        popupFee: '',
        popupContent: '참가 신청 후 [즉석 시작] 버튼을 누르면 빈자리는 AI로 채워져 1라운드→2라운드→결승전까지 바로 진행됩니다. (엘로 레이팅 반영 · 명예의 전당 제외)',
        smsText: '',
      }
    : {
        tournamentActive: true,
        round1Games: 4,
        round2Games: 4,
        finalGames: 1,
        maxParticipants: 32,
        showPopup: false,
        popupTitle: '루미큐브 온라인 토너먼트',
        popupDate: '',
        scheduledAt: null,
        popupLocation: '온라인 루미큐브 클럽',
        popupFee: '',
        popupContent: '',
        smsText: '',
      };

  async function getTournamentFullState() {
    const [settingsDoc, applications, matches, hallOfFame] = await Promise.all([
      db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global'),
      db.listDocs(COLLECTIONS.TOURNAMENT_APPS),
      db.listDocs(COLLECTIONS.TOURNAMENT_MATCHES),
      isPractice ? Promise.resolve([]) : getHallOfFameList(10),
    ]);

    const settings = { ...DEFAULT_SETTINGS, ...(settingsDoc || {}) };
    applications.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    matches.sort((a, b) => (a.round - b.round) || (a.tableNumber - b.tableNumber));

    return { settings, applications, matches, hallOfFame, isPractice };
  }

  async function broadcastTournamentUpdate() {
    if (!io) return;
    try {
      const full = await getTournamentFullState();
      io.emit(SOCKET_EVENT, {
        updatedAt: Date.now(),
        scope: SCOPE,
        tournamentActive: Boolean(full.settings.tournamentActive),
        counts: {
          applications: full.applications.length,
          matches: full.matches.length,
        },
      });
    } catch (err) {
      console.error('[TournamentBroadcastError]', err.message);
    }
  }

  async function finalizeFinalsChampionIfCompleted(match, results, settings) {
    if (!match || match.round !== 3) return;
    const finalists = (match.players || []).map((p) => {
      const r = results[p.id] || {};
      return {
        id: p.id,
        name: p.name,
        isAI: Boolean(p.isAI),
        wins: Number(r.wins || 0),
        score: Number(r.score || 0),
        noShow: Boolean(r.noShow),
      };
    }).sort((a, b) => ((a.noShow ? 1 : 0) - (b.noShow ? 1 : 0)) || (b.wins - a.wins) || (b.score - a.score));

    if (finalists.length === 0) return;
    const champion = finalists[0];
    const opponents = finalists.slice(1).map((f) => f.name);
    const title = String(settings?.popupTitle || '루미큐브 온라인 토너먼트').trim();

    // 명예의 전당 자동 기록 (연습 토너먼트는 명예의 전당 제외)
    if (!isPractice) {
      const existingHist = await db.listDocs(COLLECTIONS.TOURNAMENT_HISTORY);
      const alreadySaved = existingHist.some((h) => h.type === 'hall_of_fame' && h.matchId === match.id);
      if (!alreadySaved) {
        await db.createDoc(COLLECTIONS.TOURNAMENT_HISTORY, {
          type: 'hall_of_fame',
          matchId: match.id,
          title,
          playedAt: new Date().toISOString(),
          championName: champion.name,
          championWins: champion.wins,
          championScore: champion.score,
          finalists: finalists.map((f, idx) => ({
            rank: idx + 1,
            name: f.name,
            wins: f.wins,
            score: f.score,
          })),
        });
      }
    }

    // 로비 채팅창에 우승 축하 메시지 공지
    if (gameManager && typeof gameManager.pushLobbySystemMessage === 'function') {
      const oppText = opponents.length > 0 ? ` (결승 상대: ${opponents.join(', ')})` : '';
      const prefix = isPractice ? '🎯 [연습 토너먼트]' : `🏆 [${title}]`;
      gameManager.pushLobbySystemMessage(
        `🎉 ${prefix} 최종 우승! [${champion.name}]님의 우승을 진심으로 축하합니다! 🎊${oppText}`
      );
    }
  }

  /**
   * 온라인 토너먼트 게임방에서 1세트 종료 시 자동 결과 기록 및 순위 반영
   */
  async function recordTournamentSetResult(room, gameOverData) {
    if (!room || !room.tournamentMeta || !gameOverData) return;
    const { matchId, targetGames } = room.tournamentMeta;
    const match = await db.getDocById(COLLECTIONS.TOURNAMENT_MATCHES, matchId);
    if (!match) return;
    const wasAlreadyCompleted = match.status === 'completed';

    const results = { ...(match.results || {}) };
    const standings = Array.isArray(gameOverData.standings) ? gameOverData.standings : [];

    for (const st of standings) {
      const playerObj = room.players.find((p) => p.sessionId === st.sessionId);
      if (!playerObj) continue;
      // 노쇼 대타 AI의 성적은 노쇼 유저에게 반영하지 않음
      if (playerObj.isNoShowSubstitute) continue;

      let participantId = playerObj.tournamentParticipantId;
      if (!participantId) {
        const cleanLower = String(playerObj.name || '').trim().toLowerCase();
        const found = (match.players || []).find((mp) => {
          if (playerObj.memberId && mp.memberId && mp.memberId === playerObj.memberId) return true;
          return String(mp.name || '').trim().toLowerCase() === cleanLower ||
                 String(mp.nickname || '').trim().toLowerCase() === cleanLower;
        });
        if (found) participantId = found.id;
      }
      if (!participantId) continue;

      const mp = (match.players || []).find((x) => x.id === participantId);
      results[participantId] = {
        name: mp ? mp.name : playerObj.name,
        wins: Number(st.wins || 0),
        score: Number(st.totalScore || 0),
        noShow: false,
        setScores: Array.isArray(st.setScores) ? st.setScores : [],
        setsPlayed: Number(gameOverData.setCount || 1),
        updatedAt: new Date().toISOString(),
      };
    }

    // 노쇼(기권) 참가자는 0승 0점(기권)으로 기록
    if (room.noShowParticipantIds && room.noShowParticipantIds.size > 0) {
      for (const noShowId of room.noShowParticipantIds) {
        const mp = (match.players || []).find((x) => x.id === noShowId);
        if (!mp) continue;
        results[noShowId] = {
          name: mp.name,
          wins: 0,
          score: 0,
          noShow: true,
          setScores: [],
          setsPlayed: Number(gameOverData.setCount || 1),
          updatedAt: new Date().toISOString(),
        };
      }
    }

    const setsPlayed = Number(gameOverData.setCount || 1);
    const goal = Number(match.targetGames || targetGames || 4);
    const status = setsPlayed >= goal ? 'completed' : 'in_progress';

    await db.updateDocById(COLLECTIONS.TOURNAMENT_MATCHES, matchId, {
      results,
      setsPlayed,
      status,
    });

    if (match.round === 3 && status === 'completed' && !wasAlreadyCompleted) {
      const settingsDoc = await db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global');
      const mergedSettings = { ...DEFAULT_SETTINGS, ...(settingsDoc || {}) };
      await finalizeFinalsChampionIfCompleted(match, results, mergedSettings);
    }

    await broadcastTournamentUpdate();

    // 1라운드 전 경기 종료 -> 자동 2라운드 추첨, 2라운드 전 경기 종료 -> 자동 결승전 추첨
    if ((match.round === 1 || match.round === 2) && status === 'completed' && !wasAlreadyCompleted) {
      maybeScheduleNextRoundAutoDraw(match.round);
    }
  }

  if (gameManager && typeof gameManager.setTournamentSetFinishedHandler === 'function') {
    gameManager.setTournamentSetFinishedHandler(recordTournamentSetResult, SCOPE);
  }

  // 서버 시작(또는 재배포) 시 미완료 상태인 대회방(특히 AI 전용 자동진행 테이블) 자동 복구 및 재개
  if (gameManager && typeof gameManager.createOrEnsureTournamentRoom === 'function') {
    setTimeout(async () => {
      try {
        const full = await getTournamentFullState();
        if (!full.settings.tournamentActive) return;
        for (const m of full.matches) {
          const targetGames = m.targetGames || getTargetGamesForRound(full.settings, m.round);
          if (m.status === 'completed' || Number(m.setsPlayed || 0) >= targetGames) continue;
          const room = gameManager.createOrEnsureTournamentRoom(m, targetGames, SCOPE);
          if (room && m.roomCode !== room.code) {
            await db.updateDocById(COLLECTIONS.TOURNAMENT_MATCHES, m.id, { roomCode: room.code });
          }
        }
      } catch (err) {
        console.error('[TournamentStartupResumeError]', err.message);
      }
    }, 2500);
  }

  function isAdminRequest(req) {
    const pwd = String(req.headers['x-admin-password'] || '');
    return pwd === TOURNAMENT_ADMIN_PASSWORD;
  }

  function requireAdmin(req, res, next) {
    if (!isAdminRequest(req)) {
      return res.status(403).json({ error: '관리자 인증이 필요합니다.' });
    }
    next();
  }

  async function getRequestMember(req) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) return null;
    return authService.getMemberFromToken(token);
  }

  // 전체 토너먼트 현황 조회
  router.get('/state', async (req, res) => {
    try {
      const adminOk = isAdminRequest(req);
      const full = await getTournamentFullState();
      const payload = sanitizeStateForPublic(full, adminOk);
      res.json({ ok: true, isAdmin: adminOk, ...payload });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  async function syncTournamentAIFillers(targetCapacity) {
    const cap = Math.max(2, Math.min(128, parseInt(targetCapacity, 10) || 32));
    const apps = await db.listDocs(COLLECTIONS.TOURNAMENT_APPS);
    const humanAccepted = apps.filter((a) => !a.isAI && a.status === 'accepted');
    const knownAISet = new Set(AI_NAMES);

    // 중복 이름(#2 등)이나 옛날 임시 이름(AI-1 등)은 정리하고, 고유 AI 캐릭터(최대 AI_NAMES.length명)만 유지
    const rawAIApps = apps.filter((a) => Boolean(a.isAI));
    const keptAIApps = [];
    const usedNames = new Set();

    for (const a of rawAIApps) {
      const name = String(a.name || '').trim();
      if (knownAISet.has(name) && !usedNames.has(name)) {
        usedNames.add(name);
        keptAIApps.push(a);
      } else {
        await db.deleteDocById(COLLECTIONS.TOURNAMENT_APPS, a.id);
      }
    }

    const neededAI = Math.min(AI_NAMES.length, Math.max(0, cap - humanAccepted.length));
    if (keptAIApps.length < neededAI) {
      const available = AI_NAMES.filter((n) => !usedNames.has(n)).sort(() => Math.random() - 0.5);
      const toCreate = Math.min(available.length, neededAI - keptAIApps.length);
      for (let i = 0; i < toCreate; i++) {
        const aiName = available[i];
        usedNames.add(aiName);
        await db.createDoc(COLLECTIONS.TOURNAMENT_APPS, {
          name: aiName,
          nickname: aiName,
          phone: '',
          memberId: null,
          status: 'accepted',
          isVerified: true,
          isWaitlist: false,
          isManual: false,
          isAI: true,
        });
      }
    } else if (keptAIApps.length > neededAI) {
      // 실제 유저가 참가하면 현재 AI 중에서 무작위로 제거
      const shuffledAI = [...keptAIApps].sort(() => Math.random() - 0.5);
      const removeCount = keptAIApps.length - neededAI;
      for (let i = 0; i < removeCount; i++) {
        await db.deleteDocById(COLLECTIONS.TOURNAMENT_APPS, shuffledAI[i].id);
      }
    }
  }

  // 온라인 대회 참가 신청 (로그인한 회원 원클릭 즉시 확정 — AI 중 무작위 1명과 교체)
  router.post('/apply', async (req, res) => {
    try {
      const full = await getTournamentFullState();
      if (!full.settings.tournamentActive) {
        return res.status(400).json({ error: '현재는 토너먼트가 비활성화 상태입니다.' });
      }
      const member = await getRequestMember(req);
      if (!member) {
        return res.status(401).json({ error: '로그인한 회원만 토너먼트 참가 신청을 할 수 있습니다.' });
      }

      const cleanName = String(member.nickname || '').trim().slice(0, 20);
      const cleanPhone = solapi.normalizePhone(member.phone || '');

      if (!cleanName) return res.status(400).json({ error: '회원 닉네임 정보를 확인할 수 없습니다.' });

      const cleanLower = cleanName.toLowerCase();
      const dup = full.applications.find(
        (a) =>
          !a.isAI && (
            (a.memberId && a.memberId === member.id) ||
            (cleanPhone.length === 11 && a.phone && a.phone === cleanPhone) ||
            String(a.name || '').trim().toLowerCase() === cleanLower
          )
      );
      if (dup) {
        return res.status(409).json({ error: '이미 토너먼트 참가 신청 내역이 존재합니다.' });
      }

      const maxCapacity = Number(full.settings.maxParticipants) || 32;
      const humanAcceptedCount = full.applications.filter(
        (a) => !a.isAI && a.status === 'accepted'
      ).length;
      const isWaitlist = humanAcceptedCount >= maxCapacity;

      const created = await db.createDoc(COLLECTIONS.TOURNAMENT_APPS, {
        name: cleanName,
        nickname: member.nickname || cleanName,
        realName: member.realName || '',
        phone: cleanPhone,
        memberId: member.id,
        status: isWaitlist ? 'pending' : 'accepted',
        isVerified: true,
        isWaitlist,
        isManual: false,
        isAI: false,
      });

      if (!isWaitlist) {
        await syncTournamentAIFillers(maxCapacity);
      }

      await broadcastTournamentUpdate();
      res.status(201).json({
        ok: true,
        isWaitlist,
        maxCapacity,
        application: created,
        message: isWaitlist
          ? `정원(${maxCapacity}명)이 초과되어 예비 명단으로 신청되었습니다.`
          : '토너먼트 참가가 즉시 확정되었습니다! (AI 1명과 교체 완료)',
      });
    } catch (err) {
      res.status(400).json({ error: err.message || '참가 신청에 실패했습니다.' });
    }
  });

  // 온라인 토너먼트 참가 신청 취소 (대진 추첨 전까지 본인 직접 취소 가능)
  router.delete('/apply', async (req, res) => {
    try {
      const full = await getTournamentFullState();
      const member = await getRequestMember(req);
      if (!member) {
        return res.status(401).json({ error: '로그인한 회원만 참가를 취소할 수 있습니다.' });
      }
      if (full.matches.length > 0) {
        return res.status(400).json({ error: '이미 대진표 추첨이 완료되어 참가를 취소할 수 없습니다.' });
      }
      const memberNickLow = String(member.nickname || '').trim().toLowerCase();
      const myApp = full.applications.find(
        (a) =>
          !a.isAI && (
            (a.memberId && a.memberId === member.id) ||
            (memberNickLow && String(a.name || '').trim().toLowerCase() === memberNickLow)
          )
      );
      if (!myApp) {
        return res.status(404).json({ error: '취소할 토너먼트 참가 신청 내역이 없습니다.' });
      }

      await db.deleteDocById(COLLECTIONS.TOURNAMENT_APPS, myApp.id);
      const maxCapacity = Number(full.settings.maxParticipants || 32);
      await syncTournamentAIFillers(maxCapacity);
      await broadcastTournamentUpdate();
      res.json({ ok: true, message: '토너먼트 참가 신청이 취소되었습니다.' });
    } catch (err) {
      res.status(400).json({ error: err.message || '참가 취소에 실패했습니다.' });
    }
  });

  // 연습 토너먼트 전용: 참가자가 버튼 클릭 시 즉석 1라운드 추첨 및 시작
  router.post('/instant-start', async (req, res) => {
    try {
      if (!isPractice) {
        return res.status(403).json({ error: '연습 토너먼트에서만 즉석 시작을 사용할 수 있습니다.' });
      }
      const member = await getRequestMember(req);
      if (!member) {
        return res.status(401).json({ error: '로그인한 회원만 즉석 시작을 할 수 있습니다.' });
      }
      const full = await getTournamentFullState();
      if (!full.settings.tournamentActive) {
        return res.status(400).json({ error: '현재 연습 토너먼트가 비활성화 상태입니다.' });
      }
      if (full.matches.length > 0) {
        return res.status(409).json({ error: '이미 연습 토너먼트 대진이 진행 중입니다.' });
      }
      const memberNickLow = String(member.nickname || '').trim().toLowerCase();
      const isParticipant = full.applications.some(
        (a) =>
          !a.isAI && a.status === 'accepted' && (
            (a.memberId && a.memberId === member.id) ||
            (memberNickLow && String(a.name || '').trim().toLowerCase() === memberNickLow)
          )
      );
      if (!isParticipant) {
        return res.status(403).json({ error: '먼저 연습 토너먼트 참가 신청을 완료해 주세요.' });
      }
      const result = await executeRoundDraw(1, { autoTriggered: false });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message || '즉석 시작에 실패했습니다.' });
    }
  });

  // 연습 토너먼트 전용: 결승전 완료 후 새 연습 토너먼트 열기(초기화)
  router.post('/reset-after-complete', async (req, res) => {
    try {
      if (!isPractice) {
        return res.status(403).json({ error: '연습 토너먼트에서만 사용할 수 있습니다.' });
      }
      const member = await getRequestMember(req);
      if (!member) {
        return res.status(401).json({ error: '로그인이 필요합니다.' });
      }
      const full = await getTournamentFullState();
      const finalsMatches = full.matches.filter((m) => m.round === 3);
      const finalsDone = finalsMatches.length > 0 && finalsMatches.every(
        (m) => m.status === 'completed' || Number(m.setsPlayed || 0) >= Number(m.targetGames || full.settings.finalGames || 1)
      );
      if (!finalsDone) {
        return res.status(400).json({ error: '결승전이 종료된 뒤에만 새 연습 토너먼트를 열 수 있습니다.' });
      }
      if (gameManager && typeof gameManager.removeTournamentRoomsForRound === 'function') {
        gameManager.removeTournamentRoomsForRound(null, SCOPE);
      }
      await Promise.all([
        db.clearCollection(COLLECTIONS.TOURNAMENT_MATCHES),
        db.clearCollection(COLLECTIONS.TOURNAMENT_APPS),
      ]);
      await syncTournamentAIFillers(full.settings.maxParticipants || 8);
      await broadcastTournamentUpdate();
      res.json({ ok: true, message: '새 연습 토너먼트가 열렸습니다! 바로 참가 신청해 보세요.' });
    } catch (err) {
      res.status(400).json({ error: err.message || '초기화에 실패했습니다.' });
    }
  });

  // 대회방 입장 / 관전 요청 (배정 참가자는 플레이어로, 그 외 유저는 관전자로 입장)
  router.post('/matches/:id/enter-room', async (req, res) => {
    try {
      const full = await getTournamentFullState();
      const match = await db.getDocById(COLLECTIONS.TOURNAMENT_MATCHES, req.params.id);
      if (!match) return res.status(404).json({ error: '해당 대진 정보를 찾을 수 없습니다.' });

      const member = await getRequestMember(req);
      const guestName = String(req.body?.playerName || '').trim();
      const myName = member ? member.nickname : guestName;
      const myLower = myName.toLowerCase();

      const allowed = (match.players || []).find((p) => {
        if (member && p.memberId && p.memberId === member.id) return true;
        return myLower && (
          String(p.name || '').trim().toLowerCase() === myLower ||
          String(p.nickname || '').trim().toLowerCase() === myLower
        );
      });

      const targetGames = match.targetGames || getTargetGamesForRound(full.settings, match.round);
      const room = gameManager.createOrEnsureTournamentRoom(match, targetGames, SCOPE);
      if (!room) return res.status(500).json({ error: '토너먼트 게임방을 생성하지 못했습니다.' });

      if (match.roomCode !== room.code) {
        await db.updateDocById(COLLECTIONS.TOURNAMENT_MATCHES, match.id, { roomCode: room.code });
        await broadcastTournamentUpdate();
      }

      res.json({ ok: true, roomCode: room.code, isSpectator: !allowed });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ==================== ADMIN ENDPOINTS ====================
  router.post('/admin/verify', (req, res) => {
    const pwd = String(req.body?.password || '');
    if (pwd === TOURNAMENT_ADMIN_PASSWORD) {
      return res.json({ ok: true });
    }
    res.status(401).json({ error: '관리자 비밀번호가 일치하지 않습니다.' });
  });

  router.put('/admin/settings', requireAdmin, async (req, res) => {
    try {
      const patch = req.body || {};
      const updated = await db.setDocMerge(COLLECTIONS.TOURNAMENT_SETTINGS, 'global', patch);
      const merged = { ...DEFAULT_SETTINGS, ...(updated || {}) };
      if (patch.maxParticipants !== undefined || patch.tournamentActive === true) {
        await syncTournamentAIFillers(merged.maxParticipants);
      }
      armScheduledStartTimer(merged);
      await broadcastTournamentUpdate();
      res.json({ ok: true, settings: merged });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 관리자 수동 신청자 추가 (즉시 확정 등록)
  router.post('/admin/applications/manual', requireAdmin, async (req, res) => {
    try {
      const { name, realName = '', phone = '' } = req.body || {};
      const cleanName = String(name || '').trim().slice(0, 20);
      const cleanRealName = String(realName || '').trim().slice(0, 20);
      const cleanPhone = solapi.normalizePhone(phone);
      if (!cleanName) {
        return res.status(400).json({ error: '추가할 참가자 닉네임(이름)을 입력해 주세요.' });
      }

      const full = await getTournamentFullState();
      const lower = cleanName.toLowerCase();
      if (full.applications.some((a) => String(a.name || '').trim().toLowerCase() === lower)) {
        return res.status(409).json({ error: '이미 동일한 닉네임(이름)의 참가자가 등록되어 있습니다.' });
      }

      // 가입된 회원이 있으면 자동으로 memberId 연결
      const matchedMember = await db.findOneByField(db.COLLECTIONS.MEMBERS, 'nicknameLower', lower);

      const created = await db.createDoc(COLLECTIONS.TOURNAMENT_APPS, {
        name: cleanName,
        nickname: matchedMember ? matchedMember.nickname : cleanName,
        realName: cleanRealName || (matchedMember ? (matchedMember.realName || '') : ''),
        phone: cleanPhone || (matchedMember ? matchedMember.phone : ''),
        memberId: matchedMember ? matchedMember.id : null,
        status: 'accepted',
        isVerified: true,
        isWaitlist: false,
        isManual: true,
        isAI: false,
      });

      await syncTournamentAIFillers(full.settings.maxParticipants || 32);
      await broadcastTournamentUpdate();
      res.status(201).json({ ok: true, application: created, message: `[${cleanName}]님이 참가자로 추가되었습니다.` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/applications/:id/approve', requireAdmin, async (req, res) => {
    try {
      await db.updateDocById(COLLECTIONS.TOURNAMENT_APPS, req.params.id, {
        status: 'accepted',
        isWaitlist: false,
      });
      const full = await getTournamentFullState();
      await syncTournamentAIFillers(full.settings.maxParticipants || 32);
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/admin/applications/:id', requireAdmin, async (req, res) => {
    try {
      const existing = await db.getDocById(COLLECTIONS.TOURNAMENT_APPS, req.params.id);
      await db.deleteDocById(COLLECTIONS.TOURNAMENT_APPS, req.params.id);
      if (existing && !existing.isAI) {
        const full = await getTournamentFullState();
        await syncTournamentAIFillers(full.settings.maxParticipants || 32);
      }
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  let autoDrawInFlight = false;

  async function executeRoundDraw(roundNum, { autoTriggered = false } = {}) {
    if (![1, 2, 3].includes(roundNum)) {
      throw new Error('유효하지 않은 라운드입니다.');
    }

    const full = await getTournamentFullState();
    const participants = full.applications.filter((a) => a.status === 'accepted');
    const { matches, settings } = full;

    const isMatchDone = (m, defaultGoal) =>
      m.status === 'completed' || Number(m.setsPlayed || 0) >= Number(m.targetGames || defaultGoal || 4);

    if (roundNum === 2) {
      const r1Matches = matches.filter((m) => m.round === 1);
      if (r1Matches.length === 0) {
        throw new Error('1라운드 조추첨 및 경기가 먼저 진행되어야 합니다.');
      }
      if (!r1Matches.every((m) => isMatchDone(m, settings.round1Games || 4))) {
        throw new Error('1라운드의 모든 경기가 종료된 후에 2라운드 조추첨을 할 수 있습니다.');
      }
    } else if (roundNum === 3) {
      const r2Matches = matches.filter((m) => m.round === 2);
      if (r2Matches.length === 0) {
        throw new Error('2라운드 조추첨 및 경기가 먼저 진행되어야 합니다.');
      }
      if (!r2Matches.every((m) => isMatchDone(m, settings.round2Games || 4))) {
        throw new Error('2라운드의 모든 경기가 종료된 후에 결승전 조추첨을 할 수 있습니다.');
      }
    }

    if (participants.length < 2) {
      throw new Error('대진 추첨을 위해 승인(확정)된 참가자가 최소 2명 이상 필요합니다.');
    }

    // 조추첨 전 AI 슬롯이 모두 고유 AI 캐릭터(최대 AI_NAMES.length명)로 정리되어 있는지 보장
    const knownAISet = new Set(AI_NAMES);
    const usedAINames = new Set(
      participants.filter((u) => u.isAI && knownAISet.has(u.name)).map((u) => u.name)
    );
    const unusedAINames = AI_NAMES.filter((n) => !usedAINames.has(n)).sort(() => Math.random() - 0.5);
    for (const aiUser of participants.filter((u) => u.isAI && !knownAISet.has(u.name))) {
      const assignedName = unusedAINames.shift();
      if (!assignedName) break;
      aiUser.name = assignedName;
      aiUser.nickname = assignedName;
      await db.updateDocById(COLLECTIONS.TOURNAMENT_APPS, aiUser.id, {
        name: assignedName,
        nickname: assignedName,
      });
    }

    const targetGames = getTargetGamesForRound(settings, roundNum);

    if (gameManager && typeof gameManager.removeTournamentRoomsForRound === 'function') {
      gameManager.removeTournamentRoomsForRound(roundNum, SCOPE);
    }
    await db.deleteDocsByField(COLLECTIONS.TOURNAMENT_MATCHES, 'round', roundNum);

    let tables = [];
    if (roundNum === 3) {
      const stats = {};
      participants.forEach((u) => {
        stats[u.id] = { id: u.id, name: u.name, wins: 0, score: 0, playedCount: 0, noShowCount: 0 };
      });
      matches.forEach((m) => {
        if (m.round !== 3 && m.results) {
          Object.entries(m.results).forEach(([uid, r]) => {
            if (stats[uid]) {
              if (r.noShow) {
                stats[uid].noShowCount += 1;
              } else {
                stats[uid].playedCount += 1;
                stats[uid].wins += parseInt(r.wins, 10) || 0;
                stats[uid].score += parseInt(r.score, 10) || 0;
              }
            }
          });
        }
      });
      const top4 = Object.values(stats)
        .sort((a, b) => {
          const aOnlyNoShow = a.noShowCount > 0 && a.playedCount === 0 ? 1 : 0;
          const bOnlyNoShow = b.noShowCount > 0 && b.playedCount === 0 ? 1 : 0;
          return (aOnlyNoShow - bOnlyNoShow) || (b.wins - a.wins) || (b.score - a.score);
        })
        .slice(0, 4)
        .map((s) => participants.find((u) => u.id === s.id))
        .filter(Boolean);

      if (top4.length < 2) {
        throw new Error('결승전을 진행할 참가자가 부족합니다.');
      }
      tables = [top4];
    } else {
      let playersPool = [...participants].sort(() => Math.random() - 0.5);
      const N = participants.length;
      let numG4 = 0; let numG3 = 0; let numG2 = 0; let numG1 = 0;
      if (N === 1) numG1 = 1;
      else if (N === 2) numG2 = 1;
      else if (N === 5) { numG3 = 1; numG2 = 1; }
      else {
        numG4 = Math.floor(N / 4);
        const rem = N % 4;
        if (rem === 1) { numG4 -= 2; numG3 = 3; }
        else if (rem === 2) { numG4 -= 1; numG3 = 2; }
        else if (rem === 3) { numG3 = 1; }
      }

      const tableSizes = [];
      for (let i = 0; i < numG4; i++) tableSizes.push(4);
      for (let i = 0; i < numG3; i++) tableSizes.push(3);
      for (let i = 0; i < numG2; i++) tableSizes.push(2);
      for (let i = 0; i < numG1; i++) tableSizes.push(1);

      if (roundNum === 2) {
        const history = {};
        participants.forEach((u) => { history[u.id] = new Set(); });
        matches.filter((m) => m.round === 1).forEach((m) => {
          const pIds = (m.players || []).map((p) => p.id);
          pIds.forEach((id1) => {
            pIds.forEach((id2) => {
              if (id1 !== id2 && history[id1]) history[id1].add(id2);
            });
          });
        });

        const tempTables = Array.from({ length: tableSizes.length }, () => []);
        for (const p of playersPool) {
          let bestTable = -1;
          for (let i = 0; i < tempTables.length; i++) {
            if (tempTables[i].length < tableSizes[i]) {
              if (!tempTables[i].some((ext) => history[p.id] && history[p.id].has(ext.id))) {
                bestTable = i;
                break;
              }
            }
          }
          if (bestTable === -1) {
            bestTable = tempTables.findIndex((t, i) => t.length < tableSizes[i]);
          }
          if (bestTable !== -1) tempTables[bestTable].push(p);
        }
        playersPool = tempTables.flat();
      }

      let pIdx = 0;
      for (const size of tableSizes) {
        tables.push(playersPool.slice(pIdx, pIdx + size));
        pIdx += size;
      }
    }

    const createdMatches = [];
    for (let i = 0; i < tables.length; i++) {
      const playersSlim = tables[i].map((u) => ({
        id: u.id,
        name: u.name,
        nickname: u.nickname || u.name,
        memberId: u.memberId || null,
        isAI: Boolean(u.isAI),
      }));
      const created = await db.createDoc(COLLECTIONS.TOURNAMENT_MATCHES, {
        round: roundNum,
        tableNumber: i + 1,
        targetGames,
        setsPlayed: 0,
        status: 'waiting',
        roomCode: null,
        players: playersSlim,
        results: {},
      });
      const room = gameManager.createOrEnsureTournamentRoom(created, targetGames, SCOPE);
      if (room) {
        await db.updateDocById(COLLECTIONS.TOURNAMENT_MATCHES, created.id, { roomCode: room.code });
        created.roomCode = room.code;
      }
      createdMatches.push(created);
    }

    await broadcastTournamentUpdate();
    const roundLabel = roundNum === 3 ? '결승전' : `${roundNum}라운드`;
    if (autoTriggered && gameManager && typeof gameManager.pushLobbySystemMessage === 'function') {
      const title = String(settings?.popupTitle || '루미큐브 온라인 토너먼트').trim();
      const notice = roundNum === 1
        ? `📢🏆 [${title}] 토너먼트 시작 시간이 되어 1라운드 조추첨 및 게임방 생성이 자동으로 완료되었습니다! 열린 게임방 목록에서 내 토너먼트방으로 입장해 주세요!`
        : roundNum === 2
          ? `🎉🏆 [${title}] 1라운드 모든 경기가 종료되어 2라운드 조추첨이 자동으로 완료되었습니다! 열린 게임방 목록에서 입장해 주세요!`
          : `🔥🏆 [${title}] 2라운드 모든 경기가 종료되어 결승전 TOP4 조추첨이 자동으로 완료되었습니다!`;
      gameManager.pushLobbySystemMessage(notice);
    }
    return {
      matches: createdMatches,
      message: `${roundLabel} 대진 추첨 및 온라인 게임방 ${createdMatches.length}개 생성 완료!`,
    };
  }

  function maybeScheduleNextRoundAutoDraw(finishedRound) {
    if (finishedRound !== 1 && finishedRound !== 2) return;
    const nextRound = finishedRound + 1;
    setTimeout(async () => {
      if (autoDrawInFlight) return;
      autoDrawInFlight = true;
      try {
        const full = await getTournamentFullState();
        if (!full.settings.tournamentActive) return;
        if (full.matches.some((m) => m.round === nextRound)) return;
        const curMatches = full.matches.filter((m) => m.round === finishedRound);
        if (curMatches.length === 0) return;
        const defaultGoal = finishedRound === 1 ? (full.settings.round1Games || 4) : (full.settings.round2Games || 4);
        const allDone = curMatches.every(
          (m) => m.status === 'completed' || Number(m.setsPlayed || 0) >= Number(m.targetGames || defaultGoal)
        );
        if (!allDone) return;
        await executeRoundDraw(nextRound, { autoTriggered: true });
      } catch (err) {
        console.error('[TournamentAutoNextRoundError]', err.message);
      } finally {
        autoDrawInFlight = false;
      }
    }, 4000);
  }

  // 예약된 토너먼트 시작 시각(scheduledAt)에 맞춰 단일 타이머 예약 (주기적 DB 폴링 제거 -> Firestore 할당량 보호)
  let scheduledStartTimer = null;
  function armScheduledStartTimer(settings) {
    if (scheduledStartTimer) {
      clearTimeout(scheduledStartTimer);
      scheduledStartTimer = null;
    }
    if (!settings || !settings.tournamentActive || !settings.scheduledAt) return;
    const startMs = Date.parse(settings.scheduledAt);
    if (Number.isNaN(startMs)) return;
    const delayMs = Math.max(1000, startMs - Date.now());
    const MAX_TIMEOUT = 2147483000;
    scheduledStartTimer = setTimeout(async () => {
      scheduledStartTimer = null;
      if (Date.now() < startMs - 1000) {
        armScheduledStartTimer(settings);
        return;
      }
      if (autoDrawInFlight) return;
      autoDrawInFlight = true;
      try {
        const full = await getTournamentFullState();
        if (!full.settings.tournamentActive || !full.settings.scheduledAt) return;
        const latestStartMs = Date.parse(full.settings.scheduledAt);
        if (Number.isNaN(latestStartMs) || Date.now() < latestStartMs) {
          armScheduledStartTimer(full.settings);
          return;
        }
        if (full.matches.length > 0) return;
        const accepted = full.applications.filter((a) => a.status === 'accepted');
        if (accepted.length < 2) return;
        await executeRoundDraw(1, { autoTriggered: true });
      } catch (err) {
        console.error('[TournamentScheduledStartError]', err.message);
      } finally {
        autoDrawInFlight = false;
      }
    }, Math.min(delayMs, MAX_TIMEOUT));
    if (scheduledStartTimer.unref) scheduledStartTimer.unref();
  }

  // 서버 시작 시 1회 예약 타이머 설정
  setTimeout(async () => {
    try {
      const settingsDoc = await db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global');
      armScheduledStartTimer({ ...DEFAULT_SETTINGS, ...(settingsDoc || {}) });
    } catch (err) {
      console.error('[TournamentScheduleBootError]', err.message);
    }
  }, 5000).unref();

  // 온라인 대진 추첨 (승인된 참가자 대상 -> 추첨 즉시 각 테이블별 온라인 게임방 자동 생성!)
  router.post('/admin/draw/:round', requireAdmin, async (req, res) => {
    try {
      const roundNum = parseInt(req.params.round, 10);
      const result = await executeRoundDraw(roundNum, { autoTriggered: false });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.put('/admin/matches/:id/scores', requireAdmin, async (req, res) => {
    try {
      const full = await getTournamentFullState();
      const match = full.matches.find((m) => m.id === req.params.id) || await db.getDocById(COLLECTIONS.TOURNAMENT_MATCHES, req.params.id);
      if (!match) return res.status(404).json({ error: '대진을 찾을 수 없습니다.' });

      const targetGames = match.targetGames || getTargetGamesForRound(full.settings, match.round);
      const scores = req.body?.scores || {};
      const results = { ...(match.results || {}) };
      let maxPlayedSetCount = 0;

      Object.entries(scores).forEach(([uid, data]) => {
        const player = (match.players || []).find((p) => p.id === uid);
        const rawSetScores = Array.isArray(data.setScores) ? data.setScores : null;
        let cleanSetScores = Array.isArray(results[uid]?.setScores) ? [...results[uid].setScores] : [];
        let hasAnyNumericSet = false;
        let sumScore = 0;

        if (rawSetScores) {
          cleanSetScores = rawSetScores.slice(0, targetGames).map((v, idx) => {
            if (v === '' || v === null || v === undefined) return null;
            const num = parseInt(v, 10);
            if (Number.isNaN(num)) return null;
            hasAnyNumericSet = true;
            sumScore += num;
            if (idx + 1 > maxPlayedSetCount) maxPlayedSetCount = idx + 1;
            return num;
          });
        }

        const finalScore = rawSetScores
          ? (hasAnyNumericSet ? sumScore : (data.score !== undefined && data.score !== '' ? (parseInt(data.score, 10) || 0) : 0))
          : (parseInt(data.score, 10) || 0);

        results[uid] = {
          name: player?.name || results[uid]?.name || '',
          wins: parseInt(data.wins, 10) || 0,
          score: finalScore,
          setScores: cleanSetScores,
          setsPlayed: maxPlayedSetCount || Number(match.setsPlayed || 0),
          updatedAt: new Date().toISOString(),
        };
      });

      const patch = { results };
      if (maxPlayedSetCount > 0) {
        patch.setsPlayed = maxPlayedSetCount;
        patch.status = maxPlayedSetCount >= targetGames ? 'completed' : 'in_progress';
      }

      await db.updateDocById(COLLECTIONS.TOURNAMENT_MATCHES, req.params.id, patch);
      if (match.round === 3 && patch.status === 'completed' && match.status !== 'completed') {
        await finalizeFinalsChampionIfCompleted(match, results, full.settings);
      }
      await broadcastTournamentUpdate();
      if ((match.round === 1 || match.round === 2) && patch.status === 'completed' && match.status !== 'completed') {
        maybeScheduleNextRoundAutoDraw(match.round);
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/admin/matches/round/:round', requireAdmin, async (req, res) => {
    try {
      const roundNum = parseInt(req.params.round, 10);
      if (gameManager && typeof gameManager.removeTournamentRoomsForRound === 'function') {
        gameManager.removeTournamentRoomsForRound(roundNum);
      }
      await db.deleteDocsByField(COLLECTIONS.TOURNAMENT_MATCHES, 'round', roundNum);
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/sms/bulk', requireAdmin, async (req, res) => {
    try {
      const { targetType = 'accepted', text } = req.body || {};
      if (!String(text || '').trim()) {
        return res.status(400).json({ error: '메시지 내용을 입력해 주세요.' });
      }
      const apps = await db.listDocs(COLLECTIONS.TOURNAMENT_APPS);
      const targets = apps.filter((a) => a.status === targetType && solapi.normalizePhone(a.phone).length === 11);
      if (targets.length === 0) {
        return res.status(400).json({ error: '문자 발송 가능한 전화번호 대상자가 없습니다.' });
      }
      const result = await solapi.sendSolapiBulk(targets.map((t) => t.phone), String(text));
      res.json({ ok: true, count: targets.length, devMode: Boolean(result?.devMode) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/admin/history', requireAdmin, async (_req, res) => {
    try {
      const list = await db.listDocs(COLLECTIONS.TOURNAMENT_HISTORY);
      list.sort((a, b) => new Date(b.savedAt || 0) - new Date(a.savedAt || 0));
      res.json({ ok: true, history: list });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/history/backup', requireAdmin, async (_req, res) => {
    try {
      const full = await getTournamentFullState();
      const acceptedCount = full.applications.filter((a) => a.status === 'accepted').length;
      const doc = await db.createDoc(COLLECTIONS.TOURNAMENT_HISTORY, {
        savedAt: new Date().toISOString(),
        userCount: acceptedCount,
        matchCount: full.matches.length,
        snapshot: JSON.stringify({ applications: full.applications, matches: full.matches }),
      });
      res.json({ ok: true, backup: doc });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/admin/history/:id', requireAdmin, async (req, res) => {
    try {
      await db.deleteDocById(COLLECTIONS.TOURNAMENT_HISTORY, req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/reset/matches', requireAdmin, async (_req, res) => {
    try {
      if (gameManager && typeof gameManager.removeTournamentRoomsForRound === 'function') {
        gameManager.removeTournamentRoomsForRound(null, SCOPE);
      }
      await db.clearCollection(COLLECTIONS.TOURNAMENT_MATCHES);
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/reset/all', requireAdmin, async (_req, res) => {
    try {
      if (gameManager && typeof gameManager.removeTournamentRoomsForRound === 'function') {
        gameManager.removeTournamentRoomsForRound(null, SCOPE);
      }
      await Promise.all([
        db.clearCollection(COLLECTIONS.TOURNAMENT_MATCHES),
        db.clearCollection(COLLECTIONS.TOURNAMENT_APPS),
      ]);
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = createTournamentRouter;
