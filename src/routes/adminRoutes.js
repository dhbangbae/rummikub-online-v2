'use strict';

const express = require('express');
const db = require('../services/firebase');
const {
  TOURNAMENT_ADMIN_PASSWORD,
  INITIAL_COINS,
  INITIAL_LEVEL,
} = require('../config/constants');

const { COLLECTIONS } = db;

function createAdminRouter() {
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
        .map((m) => ({
          id: m.id,
          nickname: m.nickname || '',
          phone: m.phone || '',
          level: Number(m.level || INITIAL_LEVEL),
          coins: Math.max(0, Number(m.coins ?? INITIAL_COINS)),
          wins: Number(m.wins || 0),
          gamesPlayed: Number(m.gamesPlayed || 0),
          createdAt: m.createdAt || null,
        }))
        .sort((a, b) => (b.coins - a.coins) || (b.level - a.level));
      res.json({ ok: true, members, dbStatus: db.getDbStatus() });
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
      if (req.body.coins !== undefined) {
        patch.coins = Math.max(0, parseInt(req.body.coins, 10) || 0);
      }
      if (req.body.level !== undefined) {
        patch.level = Math.max(1, parseInt(req.body.level, 10) || 1);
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

  return router;
}

module.exports = createAdminRouter;
