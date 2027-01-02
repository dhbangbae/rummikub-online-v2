'use strict';

const express = require('express');
const db = require('../services/firebase');
const solapi = require('../services/solapi');
const authService = require('../services/authService');
const { TOURNAMENT_ADMIN_PASSWORD, AI_NAMES, TOURNAMENT_WIN_GOLD_BONUS } = require('../config/constants');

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

async function getTournamentFullState() {
  const [settingsDoc, applications, matches, hallOfFame] = await Promise.all([
    db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global'),
    db.listDocs(COLLECTIONS.TOURNAMENT_APPS),
    db.listDocs(COLLECTIONS.TOURNAMENT_MATCHES),
    getHallOfFameList(10),
  ]);

  const settings = { ...DEFAULT_SETTINGS, ...(settingsDoc || {}) };
  applications.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  matches.sort((a, b) => (a.round - b.round) || (a.tableNumber - b.tableNumber));

  return { settings, applications, matches, hallOfFame };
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

function createTournamentRouter(io, gameManager) {
  const router = express.Router();

  async function broadcastTournamentUpdate() {
    if (!io) return;
    try {
      const full = await getTournamentFullState();
      io.emit('tournament:update', {
        updatedAt: Date.now(),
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

    // 명예의 전당 자동 기록 (동일 결승 matchId 중복 기록 방지)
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
      const champPlayer = (match.players || []).find((p) => p.id === champion.id);
      if (champPlayer && !champPlayer.isAI && champPlayer.memberId) {
        await awardTournamentChampionGold(champPlayer.memberId, `${title} 우승 보너스`);
      }
    }

    // 로비 채팅창에 우승 축하 메시지 공지
    if (gameManager && typeof gameManager.pushLobbySystemMessage === 'function') {
      const oppText = opponents.length > 0 ? ` (결승 상대: ${opponents.join(', ')})` : '';
      gameManager.pushLobbySystemMessage(
        `🎉🏆 [${title}] 최종 우승! [${champion.name}]님의 우승을 진심으로 축하합니다! 🎊${oppText}`
      );
    }
  }

  async function awardTournamentChampionGold(memberId, reasonLabel = '토너먼트 우승 보너스') {
    if (!memberId) return;
    try {
      const updatedMember = await authService.awardBonusGold(memberId, TOURNAMENT_WIN_GOLD_BONUS);
      if (updatedMember && io) {
        for (const sock of io.sockets.sockets.values()) {
          if (sock.data && sock.data.memberId === memberId) {
            sock.data.gold = updatedMember.gold;
            sock.emit('auth:profileUpdate', {
              member: updatedMember,
              bonusGold: TOURNAMENT_WIN_GOLD_BONUS,
              bonusReason: reasonLabel,
            });
          }
        }
      }
    } catch (err) {
      console.error('[TournamentBonusGoldError]', err);
    }
  }

  /**
   * 온라인 토너먼트 게임방에서 1세트 종료 시 자동 결과 기록 및 순위 반영
   */
  async function recordTournamentSetResult(room, gameOverData) {
    if (!room || !room.tournamentMeta || !gameOverData) return;
    if (room.tournamentMeta.isInstant) {
      await recordInstantTournamentSetResult(room, gameOverData);
      return;
    }
    const { matchId, targetGames } = room.tournamentMeta;
    const match = await db.getDocById(COLLECTIONS.TOURNAMENT_MATCHES, matchId);
    if (!match) return;
    const wasAlreadyCompleted = match.status === 'completed';

    const results = { ...(match.results || {}) };
    const standings = Array.isArray(gameOverData.standings) ? gameOverData.standings : [];
    const updatedMatchPlayers = Array.isArray(match.players) ? [...match.players] : [];
    let matchPlayersChanged = false;

    // 불참(노쇼) 유저를 대타 AI로 정식 전환 및 유효 참가자 등록
    for (const pObj of room.players) {
      if (!pObj.isNoShowSubstitute || !pObj.replacedParticipantId) continue;
      const subId = pObj.tournamentParticipantId || `sub_${pObj.replacedParticipantId}`;
      const pIdx = updatedMatchPlayers.findIndex((mp) => mp.id === pObj.replacedParticipantId || mp.id === subId);
      if (pIdx !== -1 && updatedMatchPlayers[pIdx].id !== subId) {
        updatedMatchPlayers[pIdx] = {
          id: subId,
          name: pObj.name,
          nickname: pObj.name,
          memberId: null,
          isAI: true,
          replacedName: pObj.replacedName || '',
        };
        delete results[pObj.replacedParticipantId];
        matchPlayersChanged = true;

        try {
          const origApp = await db.getDocById(COLLECTIONS.TOURNAMENT_APPS, pObj.replacedParticipantId);
          if (origApp && origApp.status === 'accepted') {
            await db.updateDocById(COLLECTIONS.TOURNAMENT_APPS, origApp.id, { status: 'noshow' });
          }
          const existingSubApp = await db.getDocById(COLLECTIONS.TOURNAMENT_APPS, subId);
          if (!existingSubApp) {
            await db.createDoc(
              COLLECTIONS.TOURNAMENT_APPS,
              {
                name: pObj.name,
                nickname: pObj.name,
                phone: '',
                memberId: null,
                status: 'accepted',
                isVerified: true,
                isWaitlist: false,
                isManual: false,
                isAI: true,
                isNoShowSubstitute: true,
                replacedName: pObj.replacedName || '',
              },
              subId
            );
          }
        } catch (subSyncErr) {
          console.error('[TournamentSubSyncError]', subSyncErr);
        }
      }
    }

    for (const st of standings) {
      const playerObj = room.players.find((p) => p.sessionId === st.sessionId);
      if (!playerObj) continue;

      let participantId = playerObj.tournamentParticipantId;
      if (!participantId) {
        const cleanLower = String(playerObj.name || '').trim().toLowerCase();
        const found = updatedMatchPlayers.find((mp) => {
          if (playerObj.memberId && mp.memberId && mp.memberId === playerObj.memberId) return true;
          return String(mp.name || '').trim().toLowerCase() === cleanLower ||
                 String(mp.nickname || '').trim().toLowerCase() === cleanLower;
        });
        if (found) participantId = found.id;
      }
      if (!participantId) continue;

      const mp = updatedMatchPlayers.find((x) => x.id === participantId);
      results[participantId] = {
        name: mp ? mp.name : playerObj.name,
        isAI: Boolean(playerObj.isAI),
        wins: Number(st.wins || 0),
        score: Number(st.totalScore || 0),
        noShow: false,
        setScores: Array.isArray(st.setScores) ? st.setScores : [],
        setsPlayed: Number(gameOverData.setCount || 1),
        updatedAt: new Date().toISOString(),
      };
    }

    const setsPlayed = Number(gameOverData.setCount || 1);
    const goal = Number(match.targetGames || targetGames || 4);
    const status = setsPlayed >= goal ? 'completed' : 'in_progress';

    const matchPatch = {
      results,
      setsPlayed,
      status,
    };
    if (matchPlayersChanged) {
      matchPatch.players = updatedMatchPlayers;
    }
    await db.updateDocById(COLLECTIONS.TOURNAMENT_MATCHES, matchId, matchPatch);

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
    gameManager.setTournamentSetFinishedHandler(recordTournamentSetResult);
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
          const room = gameManager.createOrEnsureTournamentRoom(m, targetGames);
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
      if (match.status === 'completed' || Number(match.setsPlayed || 0) >= targetGames) {
        return res.status(400).json({ error: '이미 종료된 라운드의 토너먼트방에는 입장할 수 없습니다.' });
      }
      const room = gameManager.createOrEnsureTournamentRoom(match, targetGames);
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

  // 참가자 보류 / 복귀 토글 (보류 시 명단에는 유지하되 대진 추첨에서 제외, 빈자리는 AI 또는 신규 참가자로 자동 충원)
  router.post('/admin/applications/:id/hold', requireAdmin, async (req, res) => {
    try {
      const existing = await db.getDocById(COLLECTIONS.TOURNAMENT_APPS, req.params.id);
      if (!existing) return res.status(404).json({ error: '참가자를 찾을 수 없습니다.' });
      if (existing.isAI) return res.status(400).json({ error: 'AI 캐릭터는 보류할 수 없습니다.' });

      const nextStatus = existing.status === 'hold' ? 'accepted' : 'hold';
      await db.updateDocById(COLLECTIONS.TOURNAMENT_APPS, req.params.id, {
        status: nextStatus,
        isWaitlist: false,
      });
      const full = await getTournamentFullState();
      await syncTournamentAIFillers(full.settings.maxParticipants || 32);
      await broadcastTournamentUpdate();
      res.json({
        ok: true,
        status: nextStatus,
        message: nextStatus === 'hold'
          ? `[${existing.name}]님을 보류 상태로 변경했습니다. (대진 추첨 제외 · 빈자리 자동 충원)`
          : `[${existing.name}]님을 확정 상태로 복귀시켰습니다.`,
      });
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
      gameManager.removeTournamentRoomsForRound(roundNum);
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
      const room = gameManager.createOrEnsureTournamentRoom(created, targetGames);
      if (room) {
        await db.updateDocById(COLLECTIONS.TOURNAMENT_MATCHES, created.id, { roomCode: room.code });
        created.roomCode = room.code;
      }
      createdMatches.push(created);
    }

    await broadcastTournamentUpdate();
    const roundLabel = roundNum === 3 ? '결승전' : `${roundNum}라운드`;
    const title = String(settings?.popupTitle || '루미큐브 온라인 토너먼트').trim();
    if (io) {
      io.emit('tournament:drawReady', {
        round: roundNum,
        roundLabel,
        title,
        tables: createdMatches.map((m) => ({
          matchId: m.id,
          roomCode: m.roomCode,
          tableNumber: m.tableNumber,
          players: m.players,
        })),
      });
    }
    if (autoTriggered && gameManager && typeof gameManager.pushLobbySystemMessage === 'function') {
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
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/reset/matches', requireAdmin, async (_req, res) => {
    try {
      if (gameManager && typeof gameManager.removeTournamentRoomsForRound === 'function') {
        gameManager.removeTournamentRoomsForRound(null);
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
        gameManager.removeTournamentRoomsForRound(null);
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

  // ==================== 즉석 토너먼트 (대화방 실시간) ====================
  const instantTournament = {
    active: false,
    id: null,
    title: '토너먼트',
    starterId: null,
    starterName: null,
    startedAt: null,
    finishedAt: null,
    capacity: 8,
    humanCount: 0,
    aiCount: 0,
    round1Games: 4,
    round2Games: 4,
    finalGames: 1,
    currentRound: 0,
    participants: [],
    matches: [],
    standings: [],
    champion: null,
  };
  let instantNextRoundTimer = null;
  let instantProposal = null;

  async function saveLatestInstantSnapshot() {
    try {
      await db.setDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'instant_latest', {
        active: false,
        id: instantTournament.id,
        title: instantTournament.title,
        starterId: instantTournament.starterId || null,
        starterName: instantTournament.starterName || null,
        startedAt: instantTournament.startedAt || null,
        finishedAt: instantTournament.finishedAt || null,
        capacity: instantTournament.capacity,
        humanCount: instantTournament.humanCount,
        aiCount: instantTournament.aiCount,
        round1Games: instantTournament.round1Games,
        round2Games: instantTournament.round2Games,
        finalGames: instantTournament.finalGames,
        currentRound: instantTournament.currentRound,
        participants: instantTournament.participants || [],
        matches: (instantTournament.matches || []).map((m) => ({
          ...m,
          roomCode: null,
        })),
        standings: instantTournament.standings || [],
        champion: instantTournament.champion || null,
      });
    } catch (err) {
      console.error('[SaveInstantSnapshotError]', err);
    }
  }

  (async function restoreLatestInstantSnapshot() {
    try {
      const snap = await db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'instant_latest');
      if (!snap || !snap.id || !snap.champion || instantTournament.active || instantTournament.id) return;
      instantTournament.active = false;
      instantTournament.id = snap.id;
      instantTournament.title = snap.title || '토너먼트';
      instantTournament.starterId = snap.starterId || null;
      instantTournament.starterName = snap.starterName || null;
      instantTournament.startedAt = snap.startedAt || null;
      instantTournament.finishedAt = snap.finishedAt || (snap.champion && snap.champion.finishedAt) || null;
      instantTournament.capacity = Number(snap.capacity || 8);
      instantTournament.humanCount = Number(snap.humanCount || 0);
      instantTournament.aiCount = Number(snap.aiCount || 0);
      instantTournament.round1Games = Number(snap.round1Games || 4);
      instantTournament.round2Games = Number(snap.round2Games || 4);
      instantTournament.finalGames = Number(snap.finalGames || 1);
      instantTournament.currentRound = Number(snap.currentRound || 3);
      instantTournament.participants = Array.isArray(snap.participants) ? snap.participants : [];
      instantTournament.matches = Array.isArray(snap.matches) ? snap.matches : [];
      instantTournament.standings = Array.isArray(snap.standings) ? snap.standings : [];
      instantTournament.champion = snap.champion || null;
    } catch (_err) {}
  })();

  function serializeInstantProposal(prop) {
    if (!prop) return null;
    const responses = prop.responses || {};
    let acceptedCount = 0;
    let declinedCount = 0;
    (prop.targets || []).forEach((t) => {
      if (responses[t.id] === 'accepted') acceptedCount += 1;
      else if (responses[t.id] === 'declined') declinedCount += 1;
    });
    return {
      id: prop.id,
      proposerId: prop.proposerId,
      proposerName: prop.proposerName,
      createdAt: prop.createdAt,
      deadline: prop.deadline,
      totalCount: (prop.targets || []).length,
      acceptedCount,
      declinedCount,
      responses,
      targets: (prop.targets || []).map((t) => ({ id: t.id, name: t.name, memberId: t.memberId || null })),
    };
  }

  async function findCallerLobbyPerson(req, lobbyPeople) {
    const member = await getRequestMember(req);
    if (member) {
      const byMember = lobbyPeople.find((p) => p.memberId && p.memberId === member.id);
      if (byMember) return byMember;
      return {
        id: `inst-u-${member.id}`,
        name: member.nickname,
        nickname: member.nickname,
        memberId: member.id,
        isAI: false,
      };
    }
    const sid = String(req.body?.sessionId || '').trim();
    const pName = String(req.body?.playerName || '').trim().toLowerCase();
    if (sid) {
      const bySid = lobbyPeople.find((p) => p.id === `inst-g-${sid}`);
      if (bySid) return bySid;
    }
    if (pName) {
      const byName = lobbyPeople.find((p) => String(p.name || '').trim().toLowerCase() === pName);
      if (byName) return byName;
    }
    return null;
  }

  function getLobbyConnectedPeople() {
    const seenKeys = new Set();
    const list = [];
    const map = gameManager && gameManager.lobbyUsers ? gameManager.lobbyUsers : null;
    if (!map) return list;
    for (const u of map.values()) {
      const cleanName = String(u.name || '').trim();
      if (!cleanName) continue;
      const key = u.memberId ? `m:${u.memberId}` : `n:${cleanName.toLowerCase()}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      list.push({
        id: u.memberId ? `inst-u-${u.memberId}` : `inst-g-${u.sessionId}`,
        name: cleanName,
        nickname: cleanName,
        memberId: u.memberId || null,
        isAI: false,
      });
    }
    return list;
  }

  function calcInstantCapacity(humanCount) {
    const h = Math.max(1, Number(humanCount) || 1);
    return (Math.floor((h - 1) / 4) + 2) * 4; // 1~4명->8강, 5~8명->12강, 9~12명->16강
  }

  function computeInstantStandings(participants, matches) {
    const map = {};
    (participants || []).forEach((p) => {
      map[p.id] = {
        id: p.id,
        name: p.name,
        isAI: Boolean(p.isAI),
        wins: 0,
        score: 0,
        played: 0,
      };
    });
    (matches || []).forEach((m) => {
      if (!m.results) return;
      Object.entries(m.results).forEach(([pid, r]) => {
        if (!map[pid]) {
          map[pid] = {
            id: pid,
            name: r.name || '참가자',
            isAI: Boolean(r.isAI),
            wins: 0,
            score: 0,
            played: 0,
          };
        }
        if (!r.noShow) {
          map[pid].played += 1;
          map[pid].wins += Number(r.wins || 0);
          map[pid].score += Number(r.score || 0);
        }
      });
    });
    return Object.values(map).sort((a, b) => (b.wins - a.wins) || (b.score - a.score));
  }

  function buildInstantTables(participants, matches, roundNum) {
    if (roundNum === 3) {
      const standings = computeInstantStandings(participants, matches.filter((m) => m.round !== 3));
      const top4 = standings.slice(0, 4).map((s) => participants.find((p) => p.id === s.id) || s).filter(Boolean);
      return [top4];
    }
    let pool = [...participants].sort(() => Math.random() - 0.5);
    const N = pool.length;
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

      const humans = participants.filter((p) => !p.isAI);
      const ais = participants.filter((p) => p.isAI);
      const shuffleCopy = (arr) => [...arr].sort(() => Math.random() - 0.5);

      let bestTables = null;
      let bestCost = Infinity;

      for (let trial = 0; trial < 80; trial++) {
        const tempTables = Array.from({ length: tableSizes.length }, () => []);
        const ordered = [...shuffleCopy(humans), ...shuffleCopy(ais)];
        let totalCost = 0;

        for (const p of ordered) {
          let chosenIdx = -1;
          let chosenScore = Infinity;
          const metSet = history[p.id] || new Set();

          for (let i = 0; i < tempTables.length; i++) {
            if (tempTables[i].length >= tableSizes[i]) continue;
            let r1HumanCollisions = 0;
            let r1AICollisions = 0;
            let humanCount = 0;
            for (const ext of tempTables[i]) {
              if (!ext.isAI) humanCount++;
              if (metSet.has(ext.id)) {
                if (!p.isAI && !ext.isAI) r1HumanCollisions++;
                else r1AICollisions++;
              }
            }
            const score =
              (r1HumanCollisions * 10000) +
              (r1AICollisions * 100) +
              (!p.isAI ? humanCount * 2 : 0) +
              Math.random() * 0.5;
            if (score < chosenScore) {
              chosenScore = score;
              chosenIdx = i;
            }
          }

          if (chosenIdx !== -1) {
            totalCost += Math.floor(chosenScore / 100) * 100;
            tempTables[chosenIdx].push(p);
          }
        }

        if (totalCost < bestCost) {
          bestCost = totalCost;
          bestTables = tempTables;
          if (bestCost === 0) break;
        }
      }

      pool = (bestTables || []).flat();
    }

    const tables = [];
    let idx = 0;
    for (const sz of tableSizes) {
      tables.push(pool.slice(idx, idx + sz));
      idx += sz;
    }
    return tables;
  }

  async function getInstantHistoryList(limit = 10) {
    const historyDocs = await db.listDocs(COLLECTIONS.TOURNAMENT_HISTORY);
    return historyDocs
      .filter((h) => h.type === 'instant_result' && h.championName)
      .sort((a, b) => String(b.finishedAt || b.createdAt || '').localeCompare(String(a.finishedAt || a.createdAt || '')))
      .slice(0, limit)
      .map((h) => ({
        id: h.id,
        title: h.title || '토너먼트',
        capacity: Number(h.capacity || 8),
        humanCount: Number(h.humanCount || 0),
        aiCount: Number(h.aiCount || 0),
        championName: h.championName,
        championWins: Number(h.championWins || 0),
        championScore: Number(h.championScore || 0),
        standings: Array.isArray(h.standings) ? h.standings : [],
        finishedAt: h.finishedAt || h.createdAt || null,
      }));
  }

  async function getInstantPublicPayload() {
    const lobbyPeople = getLobbyConnectedPeople();
    const settingsDoc = await db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global');
    const settings = { ...DEFAULT_SETTINGS, ...(settingsDoc || {}) };
    const recentHistory = await getInstantHistoryList(10).catch(() => []);
    const prelimMatches = instantTournament.matches.filter((m) => m.round !== 3);
    const finalMatches = instantTournament.matches.filter((m) => m.round === 3);
    const hasFinals = finalMatches.length > 0;
    const finalPlayerIds = new Set();
    finalMatches.forEach((m) => (m.players || []).forEach((p) => finalPlayerIds.add(p.id)));
    const prelimStandings = computeInstantStandings(instantTournament.participants, prelimMatches);
    const finalStandings = hasFinals
      ? computeInstantStandings(
          instantTournament.participants.filter((p) => finalPlayerIds.has(p.id)),
          finalMatches
        )
      : [];
    return {
      active: instantTournament.active,
      id: instantTournament.id,
      title: instantTournament.title,
      starterId: instantTournament.starterId || null,
      starterName: instantTournament.starterName || null,
      startedAt: instantTournament.startedAt,
      finishedAt: instantTournament.finishedAt,
      capacity: instantTournament.capacity,
      humanCount: instantTournament.humanCount,
      aiCount: instantTournament.aiCount,
      round1Games: instantTournament.round1Games,
      round2Games: instantTournament.round2Games,
      finalGames: instantTournament.finalGames,
      currentRound: instantTournament.currentRound,
      participants: instantTournament.participants,
      matches: instantTournament.matches,
      standings: computeInstantStandings(instantTournament.participants, instantTournament.matches),
      prelimStandings,
      finalStandings,
      hasFinals,
      champion: instantTournament.champion,
      recentHistory,
      lobbyPreview: {
        humanCount: lobbyPeople.length,
        names: lobbyPeople.map((p) => p.name),
        autoCapacity: lobbyPeople.length > 0 ? calcInstantCapacity(lobbyPeople.length) : 8,
        round1Games: Number(settings.round1Games || 4),
        round2Games: Number(settings.round2Games || 4),
        finalGames: Number(settings.finalGames || 1),
      },
      proposal: serializeInstantProposal(instantProposal),
    };
  }

  async function broadcastInstantUpdate() {
    if (!io) return;
    try {
      const payload = await getInstantPublicPayload();
      io.emit('tournament:instantUpdate', payload);
    } catch (err) {
      console.error('[InstantBroadcastError]', err);
    }
  }

  function startInstantRound(roundNum) {
    const targetGames = roundNum === 1
      ? instantTournament.round1Games
      : roundNum === 2
        ? instantTournament.round2Games
        : instantTournament.finalGames;
    const roundLabel = roundNum === 3 ? '결승전' : `${roundNum}라운드`;
    const tables = buildInstantTables(instantTournament.participants, instantTournament.matches, roundNum);
    instantTournament.currentRound = roundNum;

    const created = [];
    for (let i = 0; i < tables.length; i++) {
      const m = {
        id: `${instantTournament.id}-r${roundNum}-t${i + 1}`,
        isInstant: true,
        round: roundNum,
        tableNumber: i + 1,
        targetGames,
        setsPlayed: 0,
        status: 'waiting',
        roomCode: null,
        players: tables[i].map((u) => ({
          id: u.id,
          name: u.name,
          nickname: u.nickname || u.name,
          memberId: u.memberId || null,
          isAI: Boolean(u.isAI),
        })),
        results: {},
      };
      const room = gameManager.createOrEnsureTournamentRoom(m, targetGames);
      if (room) m.roomCode = room.code;
      instantTournament.matches.push(m);
      created.push(m);
    }

    if (io) {
      io.emit('tournament:drawReady', {
        isInstant: true,
        round: roundNum,
        roundLabel: `[즉석] ${roundLabel}`,
        title: instantTournament.title,
        tables: created.map((m) => ({
          matchId: m.id,
          roomCode: m.roomCode,
          tableNumber: m.tableNumber,
          players: m.players,
        })),
      });
    }
    if (gameManager && typeof gameManager.pushLobbySystemMessage === 'function') {
      const msg = roundNum === 1
        ? `⚡🏆 [토너먼트 ${instantTournament.capacity}강]이 시작되었습니다! (${instantTournament.humanCount}명 + AI ${instantTournament.aiCount}명) 열린 게임방에서 입장해 주세요!`
        : roundNum === 2
          ? `⚡🎉 [토너먼트] 2라운드 대진이 자동으로 시작되었습니다!`
          : `⚡🔥 [토너먼트] 결승전 TOP4 대진이 자동으로 시작되었습니다!`;
      gameManager.pushLobbySystemMessage(msg);
    }
    return created;
  }

  async function recordInstantTournamentSetResult(room, gameOverData) {
    const { matchId, targetGames } = room.tournamentMeta;
    const match = instantTournament.matches.find((m) => m.id === matchId);
    if (!match) return;
    const wasAlreadyCompleted = match.status === 'completed';

    const results = { ...(match.results || {}) };
    const standings = Array.isArray(gameOverData.standings) ? gameOverData.standings : [];

    for (const pObj of room.players) {
      if (!pObj.isNoShowSubstitute || !pObj.replacedParticipantId) continue;
      const subId = pObj.tournamentParticipantId || `sub_${pObj.replacedParticipantId}`;
      const pIdx = match.players.findIndex((mp) => mp.id === pObj.replacedParticipantId || mp.id === subId);
      if (pIdx !== -1 && match.players[pIdx].id !== subId) {
        match.players[pIdx] = {
          id: subId,
          name: pObj.name,
          nickname: pObj.name,
          memberId: null,
          isAI: true,
        };
        delete results[pObj.replacedParticipantId];
        if (!instantTournament.participants.some((p) => p.id === subId)) {
          instantTournament.participants.push({
            id: subId,
            name: pObj.name,
            nickname: pObj.name,
            memberId: null,
            isAI: true,
          });
        }
      }
    }

    for (const st of standings) {
      const playerObj = room.players.find((p) => p.sessionId === st.sessionId);
      if (!playerObj) continue;
      let participantId = playerObj.tournamentParticipantId;
      if (!participantId) {
        const cleanLower = String(playerObj.name || '').trim().toLowerCase();
        const found = match.players.find((mp) =>
          (playerObj.memberId && mp.memberId && mp.memberId === playerObj.memberId) ||
          String(mp.name || '').trim().toLowerCase() === cleanLower
        );
        if (found) participantId = found.id;
      }
      if (!participantId) continue;
      const mp = match.players.find((x) => x.id === participantId);
      results[participantId] = {
        name: mp ? mp.name : playerObj.name,
        isAI: Boolean(playerObj.isAI),
        wins: Number(st.wins || 0),
        score: Number(st.totalScore || 0),
        noShow: false,
        setScores: Array.isArray(st.setScores) ? st.setScores : [],
        setsPlayed: Number(gameOverData.setCount || 1),
      };
    }

    match.results = results;
    match.setsPlayed = Number(gameOverData.setCount || 1);
    const goal = Number(match.targetGames || targetGames || 4);
    match.status = match.setsPlayed >= goal ? 'completed' : 'in_progress';
    instantTournament.standings = computeInstantStandings(instantTournament.participants, instantTournament.matches);

    if (match.status === 'completed' && !wasAlreadyCompleted) {
      const roundMatches = instantTournament.matches.filter((m) => m.round === match.round);
      const allRoundDone = roundMatches.length > 0 && roundMatches.every((m) => m.status === 'completed');
      if (allRoundDone) {
        if (match.round === 1 || match.round === 2) {
          const nextRound = match.round + 1;
          if (instantNextRoundTimer) clearTimeout(instantNextRoundTimer);
          instantNextRoundTimer = setTimeout(async () => {
            instantNextRoundTimer = null;
            if (!instantTournament.active) return;
            startInstantRound(nextRound);
            await broadcastInstantUpdate();
          }, 2500);
        } else if (match.round === 3) {
          const finalists = (match.players || []).map((p) => {
            const r = results[p.id] || {};
            return {
              id: p.id,
              name: p.name,
              memberId: p.memberId || null,
              isAI: Boolean(p.isAI),
              wins: Number(r.wins || 0),
              score: Number(r.score || 0),
            };
          }).sort((a, b) => (b.wins - a.wins) || (b.score - a.score));
          const champ = finalists[0];
          const finishedAt = new Date().toISOString();
          instantTournament.active = false;
          instantTournament.finishedAt = finishedAt;
          instantTournament.champion = champ ? {
            name: champ.name,
            wins: champ.wins,
            score: champ.score,
            opponents: finalists.slice(1).map((f) => f.name),
            finishedAt,
          } : null;

          if (champ) {
            if (!champ.isAI && champ.memberId) {
              await awardTournamentChampionGold(champ.memberId, '토너먼트 우승 보너스');
            }
            await db.createDoc(COLLECTIONS.TOURNAMENT_HISTORY, {
              type: 'instant_result',
              title: instantTournament.title,
              capacity: instantTournament.capacity,
              humanCount: instantTournament.humanCount,
              aiCount: instantTournament.aiCount,
              championName: champ.name,
              championWins: champ.wins,
              championScore: champ.score,
              standings: instantTournament.standings.slice(0, 12),
              finishedAt,
            }).catch(() => {});
            await saveLatestInstantSnapshot();
            if (gameManager && typeof gameManager.pushLobbySystemMessage === 'function') {
              gameManager.pushLobbySystemMessage(`🏆 [토너먼트 ${instantTournament.capacity}강] 최종 우승: [${champ.name}]님! 축하합니다! 🎊`);
            }
          }
        }
      }
    }

    await broadcastInstantUpdate();
  }

  async function startInstantTournamentWithPlayers(humanPeople, starterPerson = null) {
    if (!Array.isArray(humanPeople) || humanPeople.length === 0) {
      throw new Error('참가할 플레이어가 없습니다.');
    }
    if (instantNextRoundTimer) {
      clearTimeout(instantNextRoundTimer);
      instantNextRoundTimer = null;
    }
    if (gameManager && typeof gameManager.removeTournamentRoomsForRound === 'function') {
      gameManager.removeTournamentRoomsForRound(null, true);
    }

    const settingsDoc = await db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global');
    const settings = { ...DEFAULT_SETTINGS, ...(settingsDoc || {}) };
    const capacity = calcInstantCapacity(humanPeople.length);
    const aiNeeded = Math.max(0, capacity - humanPeople.length);
    const shuffledAI = [...AI_NAMES].sort(() => Math.random() - 0.5);
    const aiParticipants = [];
    for (let i = 0; i < aiNeeded; i++) {
      const base = shuffledAI[i % shuffledAI.length];
      const aiName = i < shuffledAI.length ? base : `${base} #${Math.floor(i / shuffledAI.length) + 1}`;
      aiParticipants.push({
        id: `inst-ai-${i + 1}`,
        name: aiName,
        nickname: aiName,
        memberId: null,
        isAI: true,
      });
    }

    const participants = [...humanPeople, ...aiParticipants];
    instantTournament.active = true;
    instantTournament.id = `inst-${Date.now()}`;
    instantTournament.title = `토너먼트 (${capacity}강)`;
    instantTournament.starterId = starterPerson ? starterPerson.id : null;
    instantTournament.starterName = starterPerson ? starterPerson.name : null;
    instantTournament.startedAt = new Date().toISOString();
    instantTournament.finishedAt = null;
    instantTournament.capacity = capacity;
    instantTournament.humanCount = humanPeople.length;
    instantTournament.aiCount = aiParticipants.length;
    instantTournament.round1Games = Number(settings.round1Games || 4);
    instantTournament.round2Games = Number(settings.round2Games || 4);
    instantTournament.finalGames = Number(settings.finalGames || 1);
    instantTournament.currentRound = 1;
    instantTournament.participants = participants;
    instantTournament.matches = [];
    instantTournament.standings = computeInstantStandings(participants, []);
    instantTournament.champion = null;

    startInstantRound(1);
    await broadcastInstantUpdate();
    return { capacity, humanCount: humanPeople.length, aiCount: aiParticipants.length };
  }

  async function finalizeInstantProposal() {
    const prop = instantProposal;
    if (!prop) return;
    if (prop.timer) {
      clearTimeout(prop.timer);
      prop.timer = null;
    }
    instantProposal = null;
    const acceptedPeople = (prop.targets || []).filter((t) => prop.responses[t.id] === 'accepted');
    if (acceptedPeople.length === 0) {
      if (io) {
        io.to('lobby').emit('tournament:instantProposalEnded', {
          started: false,
          message: '수락한 참가자가 없어 토너먼트가 취소되었습니다.',
        });
      }
      await broadcastInstantUpdate();
      return;
    }
    try {
      const result = await startInstantTournamentWithPlayers(acceptedPeople, {
        id: prop.proposerId,
        name: prop.proposerName,
      });
      if (io) {
        io.to('lobby').emit('tournament:instantProposalEnded', {
          started: true,
          count: result.humanCount,
          capacity: result.capacity,
          message: `🏆 토너먼트 ${result.capacity}강이 시작되었습니다! (수락 ${result.humanCount}명)`,
        });
      }
    } catch (err) {
      console.error('[InstantProposalStartError]', err);
      await broadcastInstantUpdate();
    }
  }

  router.get('/instant/state', async (_req, res) => {
    try {
      res.json(await getInstantPublicPayload());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/instant/propose', async (req, res) => {
    try {
      if (instantTournament.active) {
        return res.status(400).json({ error: '이미 진행 중인 토너먼트가 있습니다.' });
      }
      if (instantProposal) {
        return res.status(400).json({ error: '이미 토너먼트 참가 투표가 진행 중입니다.' });
      }
      const lobbyPeople = getLobbyConnectedPeople();
      if (lobbyPeople.length === 0) {
        return res.status(400).json({ error: '현재 접속 중인 플레이어가 없습니다.' });
      }
      const proposer = await findCallerLobbyPerson(req, lobbyPeople);
      if (!proposer) {
        return res.status(401).json({ error: '로비에 접속한 플레이어만 제안할 수 있습니다.' });
      }
      if (!lobbyPeople.some((p) => p.id === proposer.id)) {
        lobbyPeople.unshift(proposer);
      }
      const responses = { [proposer.id]: 'accepted' };
      const prop = {
        id: `prop-${Date.now()}`,
        proposerId: proposer.id,
        proposerName: proposer.name,
        createdAt: Date.now(),
        deadline: Date.now() + 30 * 1000,
        targets: lobbyPeople,
        responses,
        timer: null,
      };
      instantProposal = prop;
      const serialized = serializeInstantProposal(prop);
      if (io) {
        io.to('lobby').emit('tournament:instantProposal', serialized);
      }
      await broadcastInstantUpdate();

      if (lobbyPeople.every((p) => Boolean(responses[p.id]))) {
        prop.timer = setTimeout(() => { finalizeInstantProposal(); }, 250);
      } else {
        prop.timer = setTimeout(() => { finalizeInstantProposal(); }, 30 * 1000);
      }
      res.json({ ok: true, proposal: serialized });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/instant/propose/respond', async (req, res) => {
    try {
      if (!instantProposal) {
        return res.status(400).json({ error: '현재 진행 중인 토너먼트 제안이 없습니다.' });
      }
      const { proposalId, decision } = req.body || {};
      if (proposalId && instantProposal.id !== proposalId) {
        return res.status(400).json({ error: '이미 종료된 제안입니다.' });
      }
      const lobbyPeople = getLobbyConnectedPeople();
      const responder = await findCallerLobbyPerson(req, lobbyPeople);
      if (!responder) {
        return res.status(401).json({ error: '응답자 정보를 확인할 수 없습니다.' });
      }
      if (!instantProposal.targets.some((t) => t.id === responder.id)) {
        instantProposal.targets.push(responder);
      }
      instantProposal.responses[responder.id] = decision === 'accept' ? 'accepted' : 'declined';
      const serialized = serializeInstantProposal(instantProposal);
      if (io) {
        io.to('lobby').emit('tournament:instantProposal', serialized);
      }
      await broadcastInstantUpdate();

      const allAnswered = instantProposal.targets.every((t) => Boolean(instantProposal.responses[t.id]));
      if (allAnswered) {
        await finalizeInstantProposal();
        return res.json({ ok: true, ended: true, proposal: null });
      }
      res.json({ ok: true, ended: false, proposal: serialized });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/instant/start', requireAdmin, async (_req, res) => {
    try {
      const lobbyPeople = getLobbyConnectedPeople();
      if (lobbyPeople.length === 0) {
        return res.status(400).json({ error: '현재 대화방에 접속 중인 플레이어가 없습니다.' });
      }
      if (instantProposal && instantProposal.timer) {
        clearTimeout(instantProposal.timer);
      }
      instantProposal = null;
      const result = await startInstantTournamentWithPlayers(lobbyPeople);
      res.json({
        ok: true,
        message: `⚡ 토너먼트 ${result.capacity}강이 시작되었습니다! (대화방 ${result.humanCount}명 + AI ${result.aiCount}명)`,
        instant: await getInstantPublicPayload(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  async function resetInstantTournamentState(clearHistory = true) {
    if (instantProposal && instantProposal.timer) {
      clearTimeout(instantProposal.timer);
    }
    instantProposal = null;
    if (instantNextRoundTimer) {
      clearTimeout(instantNextRoundTimer);
      instantNextRoundTimer = null;
    }
    if (gameManager && typeof gameManager.removeTournamentRoomsForRound === 'function') {
      gameManager.removeTournamentRoomsForRound(null, true);
    }
    instantTournament.active = false;
    instantTournament.id = null;
    instantTournament.starterId = null;
    instantTournament.starterName = null;
    instantTournament.currentRound = 0;
    instantTournament.participants = [];
    instantTournament.matches = [];
    instantTournament.standings = [];
    instantTournament.champion = null;
    if (clearHistory) {
      await db.deleteDocsByField(COLLECTIONS.TOURNAMENT_HISTORY, 'type', 'instant_result');
      await db.deleteDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'instant_latest').catch(() => {});
    }
    await broadcastInstantUpdate();
  }

  router.post('/instant/reset', async (req, res) => {
    try {
      const lobbyPeople = getLobbyConnectedPeople();
      const caller = await findCallerLobbyPerson(req, lobbyPeople);
      const isStarter = Boolean(
        caller &&
        instantTournament.active &&
        instantTournament.starterName &&
        (
          (instantTournament.starterId && caller.id === instantTournament.starterId) ||
          (caller.memberId && instantTournament.starterId === `inst-u-${caller.memberId}`) ||
          (caller.name && String(caller.name).trim().toLowerCase() === String(instantTournament.starterName).trim().toLowerCase())
        )
      );
      if (!isStarter && !isAdminRequest(req)) {
        return res.status(403).json({ error: '토너먼트를 시작한 사람만 초기화할 수 있습니다.' });
      }
      await resetInstantTournamentState(false);
      res.json({ ok: true, message: '토너먼트가 초기화되었습니다.' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/instant/reset', requireAdmin, async (_req, res) => {
    try {
      await resetInstantTournamentState(true);
      res.json({ ok: true, message: '토너먼트 및 최근 결과가 모두 초기화되었습니다.' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = createTournamentRouter;
