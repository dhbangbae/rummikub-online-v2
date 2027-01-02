'use strict';

const crypto = require('crypto');
const express = require('express');
const db = require('../services/firebase');
const solapi = require('../services/solapi');
const {
  TOURNAMENT_ADMIN_PASSWORD,
  INITIAL_COINS,
  INITIAL_GOLD,
  INITIAL_LEVEL,
} = require('../config/constants');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

const { COLLECTIONS } = db;

function createAdminRouter(_io = null, gameManager = null) {
  const router = express.Router();

  function requireAdmin(req, res, next) {
    const pwd = String(req.headers['x-admin-password'] || '');
    if (pwd !== TOURNAMENT_ADMIN_PASSWORD) {
      return res.status(403).json({ error: '관리자 인증이 필요합니다.' });
    }
    next();
  }

  router.post('/verify', (req, res) => {
    const pwd = String(req.body?.password || '');
    if (pwd === TOURNAMENT_ADMIN_PASSWORD) {
      return res.json({ ok: true, dbStatus: db.getDbStatus() });
    }
    res.status(401).json({ error: '관리자 비밀번호가 일치하지 않습니다.' });
  });

  // ==================== 회원 명단 관리 ====================
  router.get('/members', requireAdmin, async (_req, res) => {
    try {
      const list = await db.listDocs(COLLECTIONS.MEMBERS);
      const members = list
        .filter((m) => !m.isAI && !String(m.id || '').startsWith('ai_'))
        .map((m) => ({
          id: m.id,
          nickname: m.nickname || '',
          realName: m.realName || '',
          phone: m.phone || '',
          isAI: false,
          level: Number(m.level || INITIAL_LEVEL),
          rating: Math.round(Number(m.rating ?? 1000)),
          hasEloPlayed: typeof m.eloGamesPlayed === 'number'
            ? m.eloGamesPlayed > 0
            : (m.rating !== undefined && m.rating !== null && Number(m.gamesPlayed || 0) > 0),
          coins: Math.max(0, Number(m.coins ?? INITIAL_COINS)),
          gold: Math.max(0, Math.round(Number(m.gold ?? INITIAL_GOLD))),
          wins: Number(m.wins || 0),
          gamesPlayed: Number(m.gamesPlayed || 0),
          createdAt: m.createdAt || null,
          lastLoginAt: m.lastLoginAt || null,
        }))
        .sort((a, b) => (b.coins - a.coins) || (b.level - a.level));
      const tSettings = await db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global').catch(() => null);
      const dalnimHintEnabled = tSettings ? tSettings.dalnimHintEnabled !== false : true;
      res.json({ ok: true, members, dalnimHintEnabled, dbStatus: db.getDbStatus() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 수동 회원 추가
  router.post('/members', requireAdmin, async (req, res) => {
    try {
      const cleanNick = String(req.body?.nickname || '').trim().slice(0, 14);
      const cleanPhone = solapi.normalizePhone(req.body?.phone || '');
      const rawPwd = String(req.body?.password || '').trim() || '1234';
      const level = Math.max(1, parseInt(req.body?.level, 10) || INITIAL_LEVEL);
      const coins = Math.max(0, req.body?.coins !== undefined && req.body?.coins !== '' ? (parseInt(req.body.coins, 10) || 0) : INITIAL_COINS);
      const gold = Math.max(0, req.body?.gold !== undefined && req.body?.gold !== '' ? (parseInt(req.body.gold, 10) || 0) : INITIAL_GOLD);
      const wins = Math.max(0, parseInt(req.body?.wins, 10) || 0);
      const gamesPlayed = Math.max(0, parseInt(req.body?.gamesPlayed, 10) || 0);

      if (cleanNick.length < 2) {
        return res.status(400).json({ error: '닉네임은 2~14자로 입력해 주세요.' });
      }
      const lower = cleanNick.toLowerCase();
      const dupNick = await db.findOneByField(COLLECTIONS.MEMBERS, 'nicknameLower', lower);
      if (dupNick) {
        return res.status(409).json({ error: '이미 사용 중인 닉네임입니다.' });
      }
      if (cleanPhone) {
        if (cleanPhone.length !== 11) {
          return res.status(400).json({ error: '전화번호는 숫자 11자리로 입력해 주세요.' });
        }
        const dupPhone = await db.findOneByField(COLLECTIONS.MEMBERS, 'phone', cleanPhone);
        if (dupPhone) {
          return res.status(409).json({ error: '이미 등록된 전화번호입니다.' });
        }
      }

      const created = await db.createDoc(COLLECTIONS.MEMBERS, {
        nickname: cleanNick,
        nicknameLower: lower,
        phone: cleanPhone,
        passwordHash: hashPassword(rawPwd),
        level,
        coins,
        gold,
        wins,
        gamesPlayed,
      });

      res.status(201).json({ ok: true, member: created, message: `[${cleanNick}] 회원이 추가되었습니다.` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/members/:id', requireAdmin, async (req, res) => {
    try {
      const existing = await db.getDocById(COLLECTIONS.MEMBERS, req.params.id);
      if (!existing) return res.status(404).json({ error: '회원을 찾을 수 없습니다.' });

      const patch = {};
      if (req.body.nickname !== undefined) {
        const cleanNick = String(req.body.nickname).trim().slice(0, 14);
        if (cleanNick.length < 2) return res.status(400).json({ error: '닉네임은 2자 이상이어야 합니다.' });
        const lower = cleanNick.toLowerCase();
        if (lower !== existing.nicknameLower) {
          const dup = await db.findOneByField(COLLECTIONS.MEMBERS, 'nicknameLower', lower);
          if (dup && dup.id !== existing.id) {
            return res.status(409).json({ error: '이미 사용 중인 닉네임입니다.' });
          }
        }
        patch.nickname = cleanNick;
        patch.nicknameLower = lower;
      }
      if (req.body.realName !== undefined) {
        patch.realName = String(req.body.realName || '').trim().slice(0, 20);
      }
      if (req.body.phone !== undefined) {
        patch.phone = solapi.normalizePhone(req.body.phone || '');
      }
      if (req.body.coins !== undefined) {
        patch.coins = Math.max(0, parseInt(req.body.coins, 10) || 0);
      }
      if (req.body.gold !== undefined) {
        patch.gold = Math.max(0, parseInt(req.body.gold, 10) || 0);
      }
      if (req.body.level !== undefined) {
        patch.level = Math.max(1, parseInt(req.body.level, 10) || 1);
      }
      if (req.body.rating !== undefined) {
        patch.rating = Math.max(100, parseInt(req.body.rating, 10) || 1000);
      }
      if (req.body.wins !== undefined) {
        patch.wins = Math.max(0, parseInt(req.body.wins, 10) || 0);
      }
      if (req.body.gamesPlayed !== undefined) {
        patch.gamesPlayed = Math.max(0, parseInt(req.body.gamesPlayed, 10) || 0);
      }

      const updated = await db.updateDocById(COLLECTIONS.MEMBERS, req.params.id, patch);
      res.json({ ok: true, member: updated });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/members/:id', requireAdmin, async (req, res) => {
    try {
      await db.deleteDocById(COLLECTIONS.MEMBERS, req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ==================== 랭킹 / 코인 전체 초기화 ====================
  router.post('/ranking/reset', requireAdmin, async (_req, res) => {
    try {
      const members = await db.listDocs(COLLECTIONS.MEMBERS);
      let count = 0;
      for (const m of members) {
        await db.updateDocById(COLLECTIONS.MEMBERS, m.id, {
          coins: INITIAL_COINS,
          gold: INITIAL_GOLD,
          level: INITIAL_LEVEL,
          wins: 0,
          gamesPlayed: 0,
        });
        count++;
      }
      res.json({ ok: true, count, message: `총 ${count}명의 코인(10,000)·레벨(1)·전적이 초기화되었습니다.` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ==================== 4연승 챌린지 당첨자 관리 ====================
  router.get('/challenge/winners', requireAdmin, async (_req, res) => {
    try {
      const list = await db.listDocs(COLLECTIONS.CHALLENGE_WINNERS);
      list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({ ok: true, winners: list });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 4연승 챌린지 당첨자 수동 추가
  router.post('/challenge/winners', requireAdmin, async (req, res) => {
    try {
      const playerName = String(req.body?.playerName || '').trim().slice(0, 20);
      const cleanPhone = solapi.normalizePhone(req.body?.phone || '');
      const reward = String(req.body?.reward || '').trim() || '스타벅스 커피 기프티콘';
      const rewarded = Boolean(req.body?.rewarded);

      if (!playerName) {
        return res.status(400).json({ error: '당첨자 닉네임을 입력해 주세요.' });
      }
      if (cleanPhone && cleanPhone.length !== 11) {
        return res.status(400).json({ error: '전화번호는 숫자 11자리로 입력해 주세요.' });
      }

      const created = await db.createDoc(COLLECTIONS.CHALLENGE_WINNERS, {
        playerName,
        memberId: null,
        phone: cleanPhone,
        streak: 4,
        reward,
        rewarded,
        isManual: true,
      });

      res.status(201).json({ ok: true, winner: created, message: `[${playerName}] 당첨자가 추가되었습니다.` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/challenge/winners/:id', requireAdmin, async (req, res) => {
    try {
      const updated = await db.updateDocById(COLLECTIONS.CHALLENGE_WINNERS, req.params.id, {
        rewarded: Boolean(req.body?.rewarded),
      });
      res.json({ ok: true, winner: updated });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/challenge/winners/:id', requireAdmin, async (req, res) => {
    try {
      await db.deleteDocById(COLLECTIONS.CHALLENGE_WINNERS, req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 달님 전용 AI 힌트 ON/OFF 설정
  router.post('/hint-setting', requireAdmin, async (req, res) => {
    try {
      const enabled = Boolean(req.body && req.body.enabled);
      const existing = await db.getDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global').catch(() => null);
      if (existing) {
        await db.updateDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global', { dalnimHintEnabled: enabled });
      } else {
        await db.setDocById(COLLECTIONS.TOURNAMENT_SETTINGS, 'global', { dalnimHintEnabled: enabled });
      }
      if (gameManager && typeof gameManager.setDalnimHintEnabled === 'function') {
        gameManager.setDalnimHintEnabled(enabled);
      }
      res.json({ ok: true, dalnimHintEnabled: enabled });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = createAdminRouter;
