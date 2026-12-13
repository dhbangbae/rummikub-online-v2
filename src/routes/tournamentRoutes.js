'use strict';

const express = require('express');
const db = require('../services/firebase');
const solapi = require('../services/solapi');
const authService = require('../services/authService');
const { TOURNAMENT_ADMIN_PASSWORD } = require('../config/constants');

const { COLLECTIONS } = db;

const DEFAULT_SETTINGS = {
  round1Games: 4,
  round2Games: 4,
  finalGames: 1,
  maxParticipants: 32,
  showPopup: false,
  popupTitle: '루미큐브 토너먼트 대회',
  popupDate: '',
  popupLocation: '',
  popupFee: '',
  popupContent: '',
  smsText: '',
};

function maskName(name) {
  if (!name) return '';
  const str = String(name).trim();
  if (str.length <= 1) return str;
  if (str.length === 2) return str[0] + '*';
  return str[0] + '*'.repeat(str.length - 2) + str[str.length - 1];
}

function maskPhone(phone) {
  const clean = solapi.normalizePhone(phone);
  if (clean.length !== 11) return '***';
  return clean.replace(/(\d{3})\d{4}(\d{4})/, '$1-****-$2');
}

async function getTournamentFullState() {
  const [settingsDoc, applications, users, matches] = await Promise.all([
    db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global'),
    db.listDocs(COLLECTIONS.TOURNAMENT_APPS),
    db.listDocs(COLLECTIONS.TOURNAMENT_USERS),
    db.listDocs(COLLECTIONS.TOURNAMENT_MATCHES),
  ]);

  const settings = { ...DEFAULT_SETTINGS, ...(settingsDoc || {}) };
  applications.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  users.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  matches.sort((a, b) => (a.round - b.round) || (a.tableNumber - b.tableNumber));

  return { settings, applications, users, matches };
}

function sanitizeStateForPublic(full, isAdmin = false, isLoggedIn = false) {
  if (isAdmin) return full;

  return {
    settings: {
      ...full.settings,
      smsText: undefined,
    },
    applications: full.applications.map((a) => ({
      id: a.id,
      name: isLoggedIn ? a.name : maskName(a.name),
      nickname: a.nickname || '',
      phoneMasked: maskPhone(a.phone),
      status: a.status,
      isVerified: Boolean(a.isVerified),
      isWaitlist: Boolean(a.isWaitlist),
      memberId: a.memberId || null,
      createdAt: a.createdAt || null,
    })),
    users: full.users.map((u) => ({
      id: u.id,
      name: isLoggedIn ? u.name : maskName(u.name),
      nickname: u.nickname || '',
      phoneMasked: maskPhone(u.phone),
      memberId: u.memberId || null,
      createdAt: u.createdAt || null,
    })),
    matches: full.matches.map((m) => ({
      id: m.id,
      round: m.round,
      tableNumber: m.tableNumber,
      players: (m.players || []).map((p) => ({
        id: p.id,
        name: isLoggedIn ? p.name : maskName(p.name),
        nickname: p.nickname || '',
        memberId: p.memberId || null,
      })),
      results: m.results || {},
    })),
  };
}

function createTournamentRouter(io) {
  const router = express.Router();

  async function broadcastTournamentUpdate() {
    if (!io) return;
    try {
      const full = await getTournamentFullState();
      io.emit('tournament:update', { updatedAt: Date.now(), counts: {
        applications: full.applications.length,
        users: full.users.length,
        matches: full.matches.length,
      }});
    } catch (err) {
      console.error('[TournamentBroadcastError]', err.message);
    }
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
      const member = await getRequestMember(req);
      const full = await getTournamentFullState();
      const payload = sanitizeStateForPublic(full, adminOk, Boolean(member || req.query.checkedIn === '1'));
      res.json({ ok: true, isAdmin: adminOk, ...payload });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 대회 참가 신청 (회원 토큰이 있으면 가입된 전화번호로 바로 신청, 비회원은 Solapi SMS 인증 후 신청)
  router.post('/apply', async (req, res) => {
    try {
      const member = await getRequestMember(req);
      const { name, phone } = req.body || {};

      const cleanName = String(name || (member ? member.nickname : '')).trim().slice(0, 20);
      const cleanPhone = solapi.normalizePhone(phone || (member ? member.phone : ''));

      if (!cleanName) return res.status(400).json({ error: '이름(또는 닉네임)을 입력해 주세요.' });
      if (cleanPhone.length !== 11) return res.status(400).json({ error: '전화번호 11자리를 정확히 입력해 주세요.' });

      const verifiedByMember = Boolean(member && member.phone === cleanPhone);
      const verifiedBySms = solapi.isPhoneVerified(cleanPhone);

      if (!verifiedByMember && !verifiedBySms) {
        return res.status(400).json({ error: '휴대폰 본인인증을 완료하거나 회원 로그인 후 신청해 주세요.' });
      }

      const full = await getTournamentFullState();
      const dup = full.applications.find((a) => a.phone === cleanPhone && a.name === cleanName);
      if (dup) {
        return res.status(409).json({ error: '이미 참가 신청 내역이 존재합니다.' });
      }

      const maxCapacity = Number(full.settings.maxParticipants) || 32;
      const activeCount = full.applications.filter(
        (a) => a.status === 'accepted' || (a.status === 'pending' && !a.isWaitlist)
      ).length;
      const isWaitlist = activeCount >= maxCapacity;

      const created = await db.createDoc(COLLECTIONS.TOURNAMENT_APPS, {
        name: cleanName,
        nickname: member ? member.nickname : '',
        phone: cleanPhone,
        memberId: member ? member.id : null,
        status: 'pending',
        isVerified: true,
        isWaitlist,
      });

      if (verifiedBySms) solapi.consumePhoneVerification(cleanPhone);

      await broadcastTournamentUpdate();
      res.status(201).json({
        ok: true,
        isWaitlist,
        maxCapacity,
        application: created,
        message: isWaitlist
          ? `정원(${maxCapacity}명)이 초과되어 예비 명단으로 신청되었습니다.`
          : '대회 참가 신청이 완료되었습니다! 관리자 승인 후 출석 체크가 가능합니다.',
      });
    } catch (err) {
      res.status(400).json({ error: err.message || '참가 신청에 실패했습니다.' });
    }
  });

  // 대회 당일 출석체크 (로그인 = 출석)
  router.post('/checkin', async (req, res) => {
    try {
      const member = await getRequestMember(req);
      const { name, phone } = req.body || {};
      const cleanName = String(name || (member ? member.nickname : '')).trim();
      const cleanPhone = solapi.normalizePhone(phone || (member ? member.phone : ''));

      if (!cleanName || cleanPhone.length !== 11) {
        return res.status(400).json({ error: '이름과 전화번호 11자리를 입력해 주세요.' });
      }

      const full = await getTournamentFullState();
      const appObj = full.applications.find(
        (a) => a.phone === cleanPhone && (a.name === cleanName || (member && a.memberId === member.id))
      );

      if (!appObj) {
        return res.status(404).json({ error: '대회 참가 신청 내역이 없습니다. 먼저 참가 신청을 진행해 주세요.' });
      }
      if (appObj.status === 'pending') {
        return res.status(403).json({ error: '참가 신청이 아직 승인 대기 중입니다. 관리자 승인 후 출석이 가능합니다.' });
      }

      let attended = full.users.find((u) => u.phone === appObj.phone && u.name === appObj.name);
      if (!attended) {
        attended = await db.createDoc(COLLECTIONS.TOURNAMENT_USERS, {
          name: appObj.name,
          nickname: appObj.nickname || '',
          phone: appObj.phone,
          memberId: appObj.memberId || (member ? member.id : null),
        });
        await broadcastTournamentUpdate();
      }

      res.json({
        ok: true,
        participant: {
          id: attended.id,
          name: attended.name,
          phone: attended.phone,
          memberId: attended.memberId || null,
        },
        message: `${attended.name}님 출석 체크가 완료되었습니다!`,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 참가자 경기 결과 보고
  router.post('/report', async (req, res) => {
    try {
      const { matchId, participantId, wins, score } = req.body || {};
      if (!matchId || !participantId) {
        return res.status(400).json({ error: '대진 정보와 참가자 정보가 필요합니다.' });
      }

      const match = await db.getDocById(COLLECTIONS.TOURNAMENT_MATCHES, matchId);
      if (!match) return res.status(404).json({ error: '해당 대진을 찾을 수 없습니다.' });

      const player = (match.players || []).find((p) => p.id === participantId);
      if (!player) return res.status(403).json({ error: '해당 테이블 참가자만 결과를 보고할 수 있습니다.' });

      const results = { ...(match.results || {}) };
      results[participantId] = {
        name: player.name,
        wins: Math.max(0, parseInt(wins, 10) || 0),
        score: parseInt(score, 10) || 0,
        updatedAt: new Date().toISOString(),
      };

      await db.updateDocById(COLLECTIONS.TOURNAMENT_MATCHES, matchId, { results });
      await broadcastTournamentUpdate();
      res.json({ ok: true, message: '경기 결과가 보고되었습니다!' });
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
      await broadcastTournamentUpdate();
      res.json({ ok: true, settings: { ...DEFAULT_SETTINGS, ...(updated || {}) } });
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
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/admin/applications/:id', requireAdmin, async (req, res) => {
    try {
      const appObj = await db.getDocById(COLLECTIONS.TOURNAMENT_APPS, req.params.id);
      if (appObj) {
        await db.deleteDocById(COLLECTIONS.TOURNAMENT_APPS, req.params.id);
        const users = await db.listDocs(COLLECTIONS.TOURNAMENT_USERS);
        const attended = users.find((u) => u.phone === appObj.phone && u.name === appObj.name);
        if (attended) {
          await db.deleteDocById(COLLECTIONS.TOURNAMENT_USERS, attended.id);
        }
      }
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/attendance/toggle', requireAdmin, async (req, res) => {
    try {
      const { appId } = req.body || {};
      const appObj = await db.getDocById(COLLECTIONS.TOURNAMENT_APPS, appId);
      if (!appObj) return res.status(404).json({ error: '신청 내역을 찾을 수 없습니다.' });

      const users = await db.listDocs(COLLECTIONS.TOURNAMENT_USERS);
      const attended = users.find((u) => u.phone === appObj.phone && u.name === appObj.name);

      if (attended) {
        await db.deleteDocById(COLLECTIONS.TOURNAMENT_USERS, attended.id);
        await broadcastTournamentUpdate();
        return res.json({ ok: true, attended: false });
      }

      await db.createDoc(COLLECTIONS.TOURNAMENT_USERS, {
        name: appObj.name,
        nickname: appObj.nickname || '',
        phone: appObj.phone,
        memberId: appObj.memberId || null,
      });
      await broadcastTournamentUpdate();
      res.json({ ok: true, attended: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 대진 추첨 (1라운드 랜덤 / 2라운드 중복 방지 / 3라운드 결승 상위 4명)
  router.post('/admin/draw/:round', requireAdmin, async (req, res) => {
    try {
      const roundNum = parseInt(req.params.round, 10);
      if (![1, 2, 3].includes(roundNum)) {
        return res.status(400).json({ error: '유효하지 않은 라운드입니다.' });
      }

      const full = await getTournamentFullState();
      const { users, matches } = full;

      if (users.length < 2) {
        return res.status(400).json({ error: '대진 추첨을 위해 출석한 인원이 최소 2명 이상 필요합니다.' });
      }

      if (roundNum === 3) {
        const stats = {};
        users.forEach((u) => {
          stats[u.id] = { id: u.id, name: u.name, wins: 0, score: 0 };
        });
        matches.forEach((m) => {
          if (m.round !== 3 && m.results) {
            Object.entries(m.results).forEach(([uid, r]) => {
              if (stats[uid]) {
                stats[uid].wins += parseInt(r.wins, 10) || 0;
                stats[uid].score += parseInt(r.score, 10) || 0;
              }
            });
          }
        });
        const top4 = Object.values(stats)
          .sort((a, b) => b.wins - a.wins || b.score - a.score)
          .slice(0, 4)
          .map((s) => users.find((u) => u.id === s.id))
          .filter(Boolean);

        if (top4.length < 2) {
          return res.status(400).json({ error: '결승전을 진행할 참가자가 부족합니다.' });
        }

        await db.deleteDocsByField(COLLECTIONS.TOURNAMENT_MATCHES, 'round', 3);
        await db.createDoc(COLLECTIONS.TOURNAMENT_MATCHES, {
          round: 3,
          tableNumber: 1,
          players: top4,
          results: {},
        });
        await broadcastTournamentUpdate();
        return res.json({ ok: true, message: '결승전 대진 추첨 완료!' });
      }

      let playersPool = [...users].sort(() => Math.random() - 0.5);
      const N = users.length;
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
        users.forEach((u) => { history[u.id] = new Set(); });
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

      const tables = [];
      let pIdx = 0;
      for (const size of tableSizes) {
        tables.push(playersPool.slice(pIdx, pIdx + size));
        pIdx += size;
      }

      await db.deleteDocsByField(COLLECTIONS.TOURNAMENT_MATCHES, 'round', roundNum);
      for (let i = 0; i < tables.length; i++) {
        await db.createDoc(COLLECTIONS.TOURNAMENT_MATCHES, {
          round: roundNum,
          tableNumber: i + 1,
          players: tables[i],
          results: {},
        });
      }

      await broadcastTournamentUpdate();
      res.json({ ok: true, message: `${roundNum}라운드 대진 추첨 완료! (${tables.length}개 테이블)` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/admin/matches/:id/scores', requireAdmin, async (req, res) => {
    try {
      const match = await db.getDocById(COLLECTIONS.TOURNAMENT_MATCHES, req.params.id);
      if (!match) return res.status(404).json({ error: '대진을 찾을 수 없습니다.' });

      const scores = req.body?.scores || {};
      const results = { ...(match.results || {}) };
      Object.entries(scores).forEach(([uid, data]) => {
        const player = (match.players || []).find((p) => p.id === uid);
        results[uid] = {
          name: player?.name || '',
          wins: parseInt(data.wins, 10) || 0,
          score: parseInt(data.score, 10) || 0,
          updatedAt: new Date().toISOString(),
        };
      });

      await db.updateDocById(COLLECTIONS.TOURNAMENT_MATCHES, req.params.id, { results });
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/admin/matches/round/:round', requireAdmin, async (req, res) => {
    try {
      const roundNum = parseInt(req.params.round, 10);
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
      const targets = apps.filter((a) => a.status === targetType);
      if (targets.length === 0) {
        return res.status(400).json({ error: '발송 대상자가 없습니다.' });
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
      const doc = await db.createDoc(COLLECTIONS.TOURNAMENT_HISTORY, {
        savedAt: new Date().toISOString(),
        userCount: full.users.length,
        matchCount: full.matches.length,
        snapshot: JSON.stringify({ users: full.users, matches: full.matches }),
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
      await db.clearCollection(COLLECTIONS.TOURNAMENT_MATCHES);
      await broadcastTournamentUpdate();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/reset/all', requireAdmin, async (_req, res) => {
    try {
      await Promise.all([
        db.clearCollection(COLLECTIONS.TOURNAMENT_USERS),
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
