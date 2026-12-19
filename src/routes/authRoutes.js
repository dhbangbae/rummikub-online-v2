'use strict';

const express = require('express');
const authService = require('../services/authService');
const solapi = require('../services/solapi');
const db = require('../services/firebase');

function createAuthRouter() {
  const router = express.Router();

  // Solapi 인증번호 발송
  router.post('/send-code', async (req, res) => {
    try {
      const { phone, purpose = 'signup' } = req.body || {};
      const cleanPhone = solapi.normalizePhone(phone);

      if (purpose === 'signup') {
        const dup = await db.findOneByField(db.COLLECTIONS.MEMBERS, 'phone', cleanPhone);
        if (dup) {
          return res.status(409).json({ error: '이미 가입된 전화번호입니다. 로그인해 주세요.' });
        }
      }

      const result = await solapi.sendVerificationCode(cleanPhone, purpose);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message || '인증번호 발송에 실패했습니다.' });
    }
  });

  // 인증번호 검증
  router.post('/verify-code', (req, res) => {
    try {
      const { phone, code } = req.body || {};
      const result = solapi.verifyCode(phone, code);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message || '인증번호 확인에 실패했습니다.' });
    }
  });

  // 닉네임 중복 확인
  router.get('/check-nickname', async (req, res) => {
    try {
      const nickname = authService.normalizeNickname(req.query.nickname || '');
      if (nickname.length < 2) {
        return res.json({ available: false, message: '닉네임은 2자 이상이어야 합니다.' });
      }
      const taken = await authService.isNicknameTaken(nickname);
      res.json({
        available: !taken,
        message: taken ? '이미 사용 중인 닉네임입니다.' : '사용 가능한 닉네임입니다!',
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 회원가입
  router.post('/register', async (req, res) => {
    try {
      const { nickname, phone, password } = req.body || {};
      const result = await authService.registerMember({ nickname, phone, password });
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message || '회원가입에 실패했습니다.' });
    }
  });

  // 로그인
  router.post('/login', async (req, res) => {
    try {
      const { identifier, password } = req.body || {};
      const result = await authService.loginMember({ identifier, password });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(401).json({ error: err.message || '로그인에 실패했습니다.' });
    }
  });

  // 내 정보 조회 (토큰 기반)
  router.get('/me', async (req, res) => {
    try {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const member = await authService.getMemberFromToken(token);
      if (!member) return res.status(401).json({ error: '로그인이 필요합니다.' });
      res.json({ ok: true, member, dbStatus: db.getDbStatus() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 엘로(Elo) 레이팅 통합 랭킹 (회원 + AI 5명)
  router.get('/leaderboard', async (_req, res) => {
    try {
      const list = await authService.getLeaderboard(50);
      res.json({
        ok: true,
        leaderboard: list,
        formula: '엘로(Elo) 레이팅 · 기본 1000점 (유저 및 AI 5명 통합)',
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 전체 / 내 / 특정 회원 게임 결과 및 점수 기록 조회 (챌린지 · 연습 · 대회)
  router.get('/history', async (req, res) => {
    try {
      const mode = String(req.query.mode || 'all');
      const scope = String(req.query.scope || 'all');
      const queryMemberId = req.query.memberId ? String(req.query.memberId).trim() : '';
      const limit = Number(req.query.limit || 50);
      let memberId = queryMemberId || null;

      if (!memberId && scope === 'mine') {
        const header = req.headers.authorization || '';
        const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
        const member = await authService.getMemberFromToken(token);
        if (!member) {
          return res.json({
            ok: true,
            records: [],
            counts: { all: 0, challenge: 0, practice: 0, tournament: 0 },
            requiresLogin: true,
          });
        }
        memberId = member.id;
      }

      const data = await authService.getGameHistory({ mode, memberId, limit });
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = createAuthRouter;
