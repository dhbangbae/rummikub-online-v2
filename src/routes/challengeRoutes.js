'use strict';

const crypto = require('crypto');
const express = require('express');
const db = require('../services/firebase');
const solapi = require('../services/solapi');

const { COLLECTIONS } = db;
const CHALLENGE_NOTIFY_PHONE = process.env.CHALLENGE_NOTIFY_PHONE || '01065269788';
const TOKEN_TTL_MS = 1000 * 60 * 30; // 30분 내 번호 입력 유효

// claimToken -> { playerName, memberId, streak, createdAt, expiresAt, claimed }
const validWinTokens = new Map();

function issueChallengeWinToken({ playerName, memberId = null, streak = 4 }) {
  const token = crypto.randomBytes(16).toString('hex');
  validWinTokens.set(token, {
    playerName: String(playerName || '플레이어'),
    memberId: memberId || null,
    streak: Number(streak) || 4,
    createdAt: Date.now(),
    expiresAt: Date.now() + TOKEN_TTL_MS,
    claimed: false,
  });
  return token;
}

setInterval(() => {
  const now = Date.now();
  for (const [tok, rec] of validWinTokens.entries()) {
    if (now > rec.expiresAt) validWinTokens.delete(tok);
  }
}, 60 * 1000).unref();

function formatPhoneDash(phone) {
  const clean = solapi.normalizePhone(phone);
  if (clean.length === 11) return clean.replace(/(\d{3})(\d{4})(\d{4})/, '$1-$2-$3');
  return clean;
}

function maskPhone(phone) {
  const clean = solapi.normalizePhone(phone);
  if (clean.length !== 11) return '***';
  return clean.replace(/(\d{3})\d{4}(\d{4})/, '$1-****-$2');
}

function createChallengeRouter() {
  const router = express.Router();

  // 최근 4연승 당첨자(공개용 - 번호 마스킹)
  router.get('/winners/recent', async (_req, res) => {
    try {
      const list = await db.listDocs(COLLECTIONS.CHALLENGE_WINNERS);
      list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({
        ok: true,
        winners: list.slice(0, 10).map((w) => ({
          id: w.id,
          playerName: w.playerName,
          phoneMasked: maskPhone(w.phone),
          createdAt: w.createdAt,
          rewarded: Boolean(w.rewarded),
        })),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 4연승 달성 후 핸드폰 번호 제출 -> DB 저장 + 010-6526-9788로 Solapi SMS 우승 통보!
  router.post('/claim', async (req, res) => {
    try {
      const { claimToken, phone } = req.body || {};
      const cleanPhone = solapi.normalizePhone(phone);

      if (!claimToken || !validWinTokens.has(claimToken)) {
        return res.status(400).json({ error: '유효하지 않거나 만료된 4연승 우승 인증입니다.' });
      }
      const record = validWinTokens.get(claimToken);
      if (record.claimed) {
        return res.status(409).json({ error: '이미 사은품 수령 신청이 완료되었습니다.' });
      }
      if (Date.now() > record.expiresAt) {
        validWinTokens.delete(claimToken);
        return res.status(400).json({ error: '우승 신청 시간이 만료되었습니다.' });
      }
      if (cleanPhone.length !== 11 || !cleanPhone.startsWith('01')) {
        return res.status(400).json({ error: '휴대폰 번호 11자리(010...)를 정확히 입력해 주세요.' });
      }

      record.claimed = true;

      const saved = await db.createDoc(COLLECTIONS.CHALLENGE_WINNERS, {
        playerName: record.playerName,
        memberId: record.memberId,
        phone: cleanPhone,
        streak: record.streak,
        reward: '스타벅스 커피 기프티콘',
        rewarded: false,
        notifiedTo: CHALLENGE_NOTIFY_PHONE,
      });

      const formattedWinnerPhone = formatPhoneDash(cleanPhone);
      const smsMsg = `[루미큐브 4연승 챌린지 우승!]\n닉네임: ${record.playerName}\n우승자 번호: ${formattedWinnerPhone}\nAI 4연승 달성! 스타벅스 커피 사은품 대상자입니다.`;

      let smsSent = false;
      let smsError = null;
      try {
        await solapi.sendSolapiMessage(CHALLENGE_NOTIFY_PHONE, smsMsg);
        smsSent = true;
      } catch (err) {
        smsError = err.message;
        console.error('[ChallengeNotifySMSError]', err.message);
      }

      validWinTokens.delete(claimToken);

      res.json({
        ok: true,
        winner: saved,
        smsSent,
        smsError,
        message: '🎉 축하합니다! 스타벅스 커피 사은품 신청이 접수되었으며 관리자에게 우승 통보가 전송되었습니다!',
      });
    } catch (err) {
      res.status(500).json({ error: err.message || '우승 신청 처리 중 오류가 발생했습니다.' });
    }
  });

  return router;
}

module.exports = {
  createChallengeRouter,
  issueChallengeWinToken,
};
