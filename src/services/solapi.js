'use strict';

const crypto = require('crypto');
const { SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_FROM_NUMBER } = require('../config/constants');

const CODE_TTL_MS = 3 * 60 * 1000; // 3분
const VERIFIED_TTL_MS = 15 * 60 * 1000; // 인증 완료 후 15분 유효
const RESEND_COOLDOWN_MS = 15 * 1000; // 15초 재발송 제한

// phone -> { code, expiresAt, sentAt, verified, verifiedUntil, purpose }
const verificationStore = new Map();

function normalizePhone(phone) {
  return String(phone || '').replace(/[^0-9]/g, '');
}

function isSolapiConfigured() {
  return Boolean(SOLAPI_API_KEY && SOLAPI_API_SECRET && SOLAPI_FROM_NUMBER);
}

function buildSolapiAuthHeader() {
  const date = new Date().toISOString();
  const salt = crypto.randomBytes(12).toString('hex');
  const signature = crypto
    .createHmac('sha256', SOLAPI_API_SECRET)
    .update(date + salt)
    .digest('hex');
  return `HMAC-SHA256 apiKey=${SOLAPI_API_KEY}, date=${date}, salt=${salt}, signature=${signature}`;
}

async function sendSolapiMessage(to, text) {
  const cleanTo = normalizePhone(to);
  if (cleanTo.length !== 11) {
    throw new Error('전화번호 11자리를 정확히 입력해 주세요.');
  }

  if (!isSolapiConfigured()) {
    console.warn(`[Solapi DEV] SMS 미설정(환경변수 없음) -> 수신:${cleanTo} | 내용: ${text}`);
    return { devMode: true, mock: true };
  }

  const res = await fetch('https://api.solapi.com/messages/v4/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: buildSolapiAuthHeader(),
    },
    body: JSON.stringify({
      message: {
        to: cleanTo,
        from: normalizePhone(SOLAPI_FROM_NUMBER),
        text,
        autoTypeDetect: true,
      },
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.errorMessage || data.message || '문자 발송에 실패했습니다.');
  }
  return data;
}

async function sendSolapiBulk(phoneNumbers, text) {
  const cleanList = (phoneNumbers || [])
    .map(normalizePhone)
    .filter((p) => p.length === 11);

  if (cleanList.length === 0) {
    throw new Error('발송 대상 전화번호가 없습니다.');
  }

  if (!isSolapiConfigured()) {
    console.warn(`[Solapi DEV] 단체 SMS 미설정 -> ${cleanList.length}명 | 내용: ${text}`);
    return { devMode: true, count: cleanList.length };
  }

  const from = normalizePhone(SOLAPI_FROM_NUMBER);
  const messages = cleanList.map((to) => ({
    to,
    from,
    text,
    autoTypeDetect: true,
  }));

  const res = await fetch('https://api.solapi.com/messages/v4/send-many/detail', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: buildSolapiAuthHeader(),
    },
    body: JSON.stringify({ messages }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.errorMessage || data.message || '단체 문자 발송에 실패했습니다.');
  }
  return data;
}

async function sendVerificationCode(rawPhone, purpose = 'signup') {
  const phone = normalizePhone(rawPhone);
  if (phone.length !== 11 || !phone.startsWith('01')) {
    throw new Error('휴대폰 번호 11자리(010...)를 정확히 입력해 주세요.');
  }

  const now = Date.now();
  const prev = verificationStore.get(phone);
  if (prev && now - prev.sentAt < RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((RESEND_COOLDOWN_MS - (now - prev.sentAt)) / 1000);
    throw new Error(`${waitSec}초 후에 다시 요청해 주세요.`);
  }

  const code = String(Math.floor(100000 + Math.random() * 900000));
  const label = purpose === 'tournament'
    ? '대회 참가신청'
    : (purpose === 'reset' ? '비밀번호 초기화' : '루미큐브 회원가입');
  const msg = `[루미큐브] ${label} 인증번호는 [${code}] 입니다. (3분 이내 입력)`;

  const result = await sendSolapiMessage(phone, msg);

  verificationStore.set(phone, {
    code,
    purpose,
    sentAt: now,
    expiresAt: now + CODE_TTL_MS,
    verified: false,
    verifiedUntil: 0,
  });

  return {
    ok: true,
    expiresInSeconds: Math.floor(CODE_TTL_MS / 1000),
    devMode: Boolean(result && result.devMode),
    // 개발/테스트 환경(SOLAPI 키 미설정 시)에서만 안내용 코드 반환
    devCode: result && result.devMode ? code : undefined,
  };
}

function verifyCode(rawPhone, inputCode) {
  const phone = normalizePhone(rawPhone);
  const code = String(inputCode || '').trim();
  const record = verificationStore.get(phone);

  if (!record) {
    throw new Error('인증번호를 먼저 요청해 주세요.');
  }
  if (Date.now() > record.expiresAt) {
    verificationStore.delete(phone);
    throw new Error('인증 시간이 초과되었습니다. 인증번호를 다시 요청해 주세요.');
  }
  if (record.code !== code) {
    throw new Error('인증번호가 일치하지 않습니다.');
  }

  record.verified = true;
  record.verifiedUntil = Date.now() + VERIFIED_TTL_MS;
  return { ok: true, phone };
}

function isPhoneVerified(rawPhone) {
  const phone = normalizePhone(rawPhone);
  const record = verificationStore.get(phone);
  if (!record || !record.verified) return false;
  if (Date.now() > record.verifiedUntil) {
    verificationStore.delete(phone);
    return false;
  }
  return true;
}

function consumePhoneVerification(rawPhone) {
  const phone = normalizePhone(rawPhone);
  verificationStore.delete(phone);
}

// 주기적 만료 정리
setInterval(() => {
  const now = Date.now();
  for (const [phone, rec] of verificationStore.entries()) {
    const limit = rec.verified ? rec.verifiedUntil : rec.expiresAt;
    if (now > limit) verificationStore.delete(phone);
  }
}, 60 * 1000).unref();

module.exports = {
  normalizePhone,
  isSolapiConfigured,
  sendSolapiMessage,
  sendSolapiBulk,
  sendVerificationCode,
  verifyCode,
  isPhoneVerified,
  consumePhoneVerification,
};
