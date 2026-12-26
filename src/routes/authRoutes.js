'use strict';

const express = require('express');
const authService = require('../services/authService');
const solapi = require('../services/solapi');
const db = require('../services/firebase');
const {
  KAKAO_REST_API_KEY,
  KAKAO_CLIENT_SECRET,
  KAKAO_REDIRECT_URI,
} = require('../config/constants');

function resolveKakaoRedirectUri(req) {
  if (KAKAO_REDIRECT_URI) return KAKAO_REDIRECT_URI;
  const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${protoHeader}://${host}/api/auth/kakao/callback`;
}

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
      } else if (purpose === 'reset') {
        const member = await db.findOneByField(db.COLLECTIONS.MEMBERS, 'phone', cleanPhone);
        if (!member || member.isAI) {
          return res.status(404).json({ error: '해당 전화번호로 가입된 회원이 없습니다.' });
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

  // 휴대폰 문자 인증을 통한 비밀번호 초기화
  router.post('/reset-password', async (req, res) => {
    try {
      const { phone, code, newPassword } = req.body || {};
      const cleanPhone = solapi.normalizePhone(phone);
      if (!solapi.isPhoneVerified(cleanPhone) && code) {
        solapi.verifyCode(cleanPhone, code);
      }
      const result = await authService.resetMemberPasswordByPhone({
        phone: cleanPhone,
        newPassword,
      });
      res.json({
        ok: true,
        nickname: result.nickname,
        message: `[${result.nickname}]님의 비밀번호가 초기화되었습니다. 새 비밀번호로 로그인해 주세요.`,
      });
    } catch (err) {
      res.status(400).json({ error: err.message || '비밀번호 초기화에 실패했습니다.' });
    }
  });

  // 카카오 로그인 설정 여부 확인
  router.get('/kakao/status', (_req, res) => {
    res.json({ ok: true, configured: Boolean(KAKAO_REST_API_KEY) });
  });

  // 카카오 로그인 시작 (인가 페이지로 리다이렉트)
  router.get('/kakao/start', (req, res) => {
    if (!KAKAO_REST_API_KEY) {
      return res.redirect('/?kakao_error=' + encodeURIComponent('카카오 로그인 REST API 키(KAKAO_REST_API_KEY)가 서버에 설정되지 않았습니다.'));
    }
    const redirectUri = resolveKakaoRedirectUri(req);
    const authUrl = new URL('https://kauth.kakao.com/oauth/authorize');
    authUrl.searchParams.set('client_id', KAKAO_REST_API_KEY);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    return res.redirect(authUrl.toString());
  });

  // 카카오 로그인 콜백 (토큰 교환 -> 프로필 조회 -> 자동 가입/로그인)
  router.get('/kakao/callback', async (req, res) => {
    try {
      if (req.query.error) {
        const desc = req.query.error_description || '카카오 로그인이 취소되었습니다.';
        return res.redirect('/?kakao_error=' + encodeURIComponent(String(desc)));
      }
      const code = String(req.query.code || '').trim();
      if (!code || !KAKAO_REST_API_KEY) {
        return res.redirect('/?kakao_error=' + encodeURIComponent('카카오 인증 코드가 올바르지 않습니다.'));
      }

      const redirectUri = resolveKakaoRedirectUri(req);
      const tokenParams = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: KAKAO_REST_API_KEY,
        redirect_uri: redirectUri,
        code,
      });
      if (KAKAO_CLIENT_SECRET) {
        tokenParams.set('client_secret', KAKAO_CLIENT_SECRET);
      }

      const tokenRes = await fetch('https://kauth.kakao.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
        body: tokenParams.toString(),
      });
      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenData.access_token) {
        console.error('[KakaoTokenError]', tokenRes.status, tokenData);
        const errCode = tokenData.error_code ? `[${tokenData.error_code}] ` : '';
        const msg = `${errCode}${tokenData.error_description || tokenData.error || '카카오 토큰 발급에 실패했습니다.'}`;
        return res.redirect('/?kakao_error=' + encodeURIComponent(msg));
      }

      const meRes = await fetch('https://kapi.kakao.com/v2/user/me', {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
        },
      });
      const meData = await meRes.json().catch(() => ({}));
      if (!meRes.ok || !meData.id) {
        return res.redirect('/?kakao_error=' + encodeURIComponent('카카오 프로필 정보를 가져오지 못했습니다.'));
      }

      const existingKakao = await authService.findMemberByKakaoId(String(meData.id));
      if (existingKakao) {
        return res.redirect(
          `/?kakao_token=${encodeURIComponent(existingKakao.token)}&kakao_new=0`
        );
      }

      // 신규 카카오 유저: 실명 대신 원하는 닉네임을 직접 입력받기 위해 설정 토큰 발급
      const setupToken = authService.createKakaoSetupToken(String(meData.id));
      return res.redirect(`/?kakao_setup=${encodeURIComponent(setupToken)}`);
    } catch (err) {
      console.error('[KakaoAuthError]', err);
      return res.redirect('/?kakao_error=' + encodeURIComponent(err.message || '카카오 로그인 처리 중 오류가 발생했습니다.'));
    }
  });

  // 신규 카카오 유저 닉네임 설정 완료 (가입 확정)
  router.post('/kakao/complete-signup', async (req, res) => {
    try {
      const { setupToken, nickname } = req.body || {};
      const result = await authService.completeKakaoSignup({ setupToken, nickname });
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message || '닉네임 설정에 실패했습니다.' });
    }
  });

  // 카카오 계정을 기존 회원 계정과 연동 (기존 전적·레이팅·코인 100% 유지)
  router.post('/kakao/link-existing', async (req, res) => {
    try {
      const { setupToken, identifier, password } = req.body || {};
      const result = await authService.linkKakaoToExistingMember({ setupToken, identifier, password });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message || '기존 계정 연동에 실패했습니다.' });
    }
  });

  // 로그인 회원 프로필 변경 (닉네임 · 본인 이름 · 전화번호)
  router.post('/profile', async (req, res) => {
    try {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const member = await authService.getMemberFromToken(token);
      if (!member) return res.status(401).json({ error: '로그인이 필요합니다.' });
      const result = await authService.updateMemberProfile(member.id, req.body || {});
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // 로그인 회원 닉네임 변경 (전적·레이팅·포인트 100% 유지)
  router.post('/nickname', async (req, res) => {
    try {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const member = await authService.getMemberFromToken(token);
      if (!member) return res.status(401).json({ error: '로그인이 필요합니다.' });

      const { nickname } = req.body || {};
      const result = await authService.updateMemberNickname(member.id, nickname);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message || '닉네임 변경에 실패했습니다.' });
    }
  });

  // 로그인 회원 아바타 변경
  router.post('/avatar', async (req, res) => {
    try {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const member = await authService.getMemberFromToken(token);
      if (!member) return res.status(401).json({ error: '로그인이 필요합니다.' });

      const { avatarId } = req.body || {};
      const result = await authService.updateMemberAvatar(member.id, avatarId);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message || '아바타 변경에 실패했습니다.' });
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

  // 엘로(Elo) 레이팅 통합 랭킹 (회원 + AI 3명)
  router.get('/leaderboard', async (_req, res) => {
    try {
      const list = await authService.getLeaderboard(50);
      res.json({
        ok: true,
        leaderboard: list,
        formula: '엘로(Elo) 레이팅 · 기본 1000점 (유저 및 AI 3명 통합)',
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
      const defaultLimit = (!queryMemberId && scope === 'mine') ? 10 : 100;
      const limit = Number(req.query.limit || defaultLimit);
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

  // 경기 리플레이 데이터 조회
  router.get('/history/:id/replay', async (req, res) => {
    try {
      const replay = await authService.getGameReplay(req.params.id);
      if (!replay || !Array.isArray(replay.frames) || replay.frames.length === 0) {
        return res.status(404).json({ error: '이 경기의 리플레이 데이터가 없습니다.' });
      }
      res.json({ ok: true, replay });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = createAuthRouter;
