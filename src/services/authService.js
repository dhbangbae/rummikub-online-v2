'use strict';

const crypto = require('crypto');
const {
  INITIAL_COINS,
  INITIAL_LEVEL,
  LEVEL_COIN_STEP,
  AUTH_TOKEN_SECRET,
} = require('../config/constants');
const db = require('./firebase');
const solapi = require('./solapi');

const { COLLECTIONS } = db;

function normalizeNickname(raw) {
  return String(raw || '').trim().slice(0, 14);
}

function nicknameKey(raw) {
  return normalizeNickname(raw).toLowerCase();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, expectedHex] = stored.split(':');
  const actualBuf = crypto.scryptSync(String(password), salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function createAuthToken(member) {
  const payload = {
    id: member.id,
    nickname: member.nickname,
    iat: Date.now(),
    exp: Date.now() + 1000 * 60 * 60 * 24 * 30, // 30일
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', AUTH_TOKEN_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyAuthToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expectedSig = crypto
    .createHmac('sha256', AUTH_TOKEN_SECRET)
    .update(encoded)
    .digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload.id || Date.now() > payload.exp) return null;
    return payload;
  } catch (_err) {
    return null;
  }
}

function toPublicMember(member) {
  if (!member) return null;
  return {
    id: member.id,
    nickname: member.nickname,
    phoneMasked: member.phone ? member.phone.replace(/(\d{3})\d{4}(\d{4})/, '$1-****-$2') : '',
    phone: member.phone || '',
    level: Number(member.level || INITIAL_LEVEL),
    coins: Math.max(0, Number(member.coins ?? INITIAL_COINS)),
    wins: Number(member.wins || 0),
    gamesPlayed: Number(member.gamesPlayed || 0),
    createdAt: member.createdAt || null,
  };
}

/**
 * 1만 코인 시작(Lv.1) -> 2만 이상 Lv.2, 3만 이상 Lv.3 ...
 * 코인이 하락해도 최고 도달 레벨 유지!
 */
function calculateNextLevel(currentLevel, newCoins) {
  const safeCoins = Math.max(0, Number(newCoins) || 0);
  const byCoins = Math.max(INITIAL_LEVEL, Math.floor(safeCoins / LEVEL_COIN_STEP));
  return Math.max(Number(currentLevel) || INITIAL_LEVEL, byCoins);
}

async function isNicknameTaken(rawNickname) {
  const key = nicknameKey(rawNickname);
  if (!key) return false;
  const existing = await db.findOneByField(COLLECTIONS.MEMBERS, 'nicknameLower', key);
  return Boolean(existing);
}

async function registerMember({ nickname, phone, password }) {
  const cleanNick = normalizeNickname(nickname);
  const cleanPhone = solapi.normalizePhone(phone);
  const cleanPwd = String(password || '');

  if (cleanNick.length < 2 || cleanNick.length > 14) {
    throw new Error('닉네임은 2~14자로 입력해 주세요.');
  }
  if (cleanPhone.length !== 11 || !cleanPhone.startsWith('01')) {
    throw new Error('휴대폰 번호 11자리를 정확히 입력해 주세요.');
  }
  if (cleanPwd.length < 4 || cleanPwd.length > 32) {
    throw new Error('비밀번호는 4자 이상으로 입력해 주세요.');
  }
  if (!solapi.isPhoneVerified(cleanPhone)) {
    throw new Error('휴대폰 인증번호 확인을 먼저 완료해 주세요.');
  }

  const dupNick = await db.findOneByField(COLLECTIONS.MEMBERS, 'nicknameLower', nicknameKey(cleanNick));
  if (dupNick) {
    throw new Error('이미 사용 중인 닉네임입니다. 다른 닉네임을 입력해 주세요.');
  }

  const dupPhone = await db.findOneByField(COLLECTIONS.MEMBERS, 'phone', cleanPhone);
  if (dupPhone) {
    throw new Error('이미 가입된 전화번호입니다. 로그인해 주세요.');
  }

  const member = await db.createDoc(COLLECTIONS.MEMBERS, {
    nickname: cleanNick,
    nicknameLower: nicknameKey(cleanNick),
    phone: cleanPhone,
    passwordHash: hashPassword(cleanPwd),
    level: INITIAL_LEVEL,
    coins: INITIAL_COINS,
    wins: 0,
    gamesPlayed: 0,
  });

  solapi.consumePhoneVerification(cleanPhone);

  const token = createAuthToken(member);
  return {
    token,
    member: toPublicMember(member),
  };
}

async function loginMember({ identifier, password }) {
  const raw = String(identifier || '').trim();
  const cleanPwd = String(password || '');
  if (!raw || !cleanPwd) {
    throw new Error('닉네임(또는 전화번호)과 비밀번호를 입력해 주세요.');
  }

  let member = null;
  const digits = solapi.normalizePhone(raw);
  if (digits.length === 11 && digits.startsWith('01')) {
    member = await db.findOneByField(COLLECTIONS.MEMBERS, 'phone', digits);
  }
  if (!member) {
    member = await db.findOneByField(COLLECTIONS.MEMBERS, 'nicknameLower', nicknameKey(raw));
  }

  if (!member || !verifyPassword(cleanPwd, member.passwordHash)) {
    throw new Error('닉네임(전화번호) 또는 비밀번호가 일치하지 않습니다.');
  }

  const token = createAuthToken(member);
  return {
    token,
    member: toPublicMember(member),
  };
}

async function getMemberFromToken(token) {
  const decoded = verifyAuthToken(token);
  if (!decoded) return null;
  const member = await db.getDocById(COLLECTIONS.MEMBERS, decoded.id);
  return member ? toPublicMember(member) : null;
}

async function getMemberById(memberId) {
  if (!memberId) return null;
  const member = await db.getDocById(COLLECTIONS.MEMBERS, memberId);
  return member ? toPublicMember(member) : null;
}

/**
 * 게임 종료 시 획득/손실 포인트만큼 루미코인 증감 & 레벨업 처리
 * - 아무리 많이 져도 코인은 0 이하로 떨어지지 않음
 * - 1만 코인 시작 Lv.1 -> 2만 이상 Lv.2, 3만 이상 Lv.3... (최고 레벨 유지)
 */
async function applyGamePointsToMember(memberId, deltaPoints, isWinner = false) {
  if (!memberId) return null;
  const member = await db.getDocById(COLLECTIONS.MEMBERS, memberId);
  if (!member) return null;

  const prevCoins = Math.max(0, Number(member.coins ?? INITIAL_COINS));
  const prevLevel = Math.max(INITIAL_LEVEL, Number(member.level || INITIAL_LEVEL));
  const delta = Math.round(Number(deltaPoints) || 0);

  const nextCoins = Math.max(0, prevCoins + delta);
  const actualDelta = nextCoins - prevCoins;
  const nextLevel = calculateNextLevel(prevLevel, nextCoins);
  const leveledUp = nextLevel > prevLevel;

  const updated = await db.updateDocById(COLLECTIONS.MEMBERS, memberId, {
    coins: nextCoins,
    level: nextLevel,
    wins: Number(member.wins || 0) + (isWinner ? 1 : 0),
    gamesPlayed: Number(member.gamesPlayed || 0) + 1,
  });

  return {
    member: toPublicMember(updated || { ...member, coins: nextCoins, level: nextLevel }),
    prevCoins,
    nextCoins,
    requestedDelta: delta,
    actualDelta,
    prevLevel,
    nextLevel,
    leveledUp,
  };
}

/**
 * 종합 랭킹 계산 (승수 50% + 포인트(루미코인) 50% = 100점 만점 정규화)
 * - 최다 승수 기준 (wins / maxWins) * 50
 * - 최다 포인트 기준 (coins / maxCoins) * 50
 */
async function getLeaderboard(limit = 30) {
  const members = await db.listDocs(COLLECTIONS.MEMBERS);
  const normalized = members.map((m) => ({
    id: m.id,
    nickname: m.nickname,
    level: Number(m.level || INITIAL_LEVEL),
    coins: Math.max(0, Number(m.coins ?? INITIAL_COINS)),
    wins: Math.max(0, Number(m.wins || 0)),
    gamesPlayed: Math.max(0, Number(m.gamesPlayed || 0)),
  }));

  const maxWins = Math.max(1, ...normalized.map((m) => m.wins));
  const maxCoins = Math.max(1, ...normalized.map((m) => m.coins));

  return normalized
    .map((m) => {
      const winScore = Number(((m.wins / maxWins) * 50).toFixed(1));
      const pointScore = Number(((m.coins / maxCoins) * 50).toFixed(1));
      const rankScore = Number((winScore + pointScore).toFixed(1));
      return {
        ...m,
        winScore,
        pointScore,
        rankScore,
      };
    })
    .sort((a, b) => {
      if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (b.coins !== a.coins) return b.coins - a.coins;
      return b.level - a.level;
    })
    .slice(0, limit);
}

/**
 * 모든 게임(챌린지, 연습모드, 대회모드) 결과 및 점수 기록 저장
 */
async function recordGameHistory(entry) {
  if (!entry) return null;
  const now = new Date();
  const payload = {
    roomCode: String(entry.roomCode || '----'),
    gameMode: entry.gameMode || 'practice', // 'challenge' | 'practice' | 'tournament'
    setNumber: Number(entry.setNumber || 1),
    playedAt: now.toISOString(),
    playedAtMs: now.getTime(),
    winnerName: String(entry.winnerName || ''),
    winnerMemberId: entry.winnerMemberId || null,
    winnerIsAI: Boolean(entry.winnerIsAI),
    totalWinnerGain: Number(entry.totalWinnerGain || 0),
    challengeStreak: entry.gameMode === 'challenge' ? Number(entry.challengeStreak || 0) : null,
    participantMemberIds: Array.isArray(entry.participantMemberIds) ? entry.participantMemberIds : [],
    rows: Array.isArray(entry.rows) ? entry.rows : [],
  };
  return db.createDoc(COLLECTIONS.GAME_HISTORY, payload);
}

/**
 * 게임 결과 및 점수 기록 조회
 */
async function getGameHistory({ mode = 'all', memberId = null, limit = 50 } = {}) {
  const allDocs = await db.listDocs(COLLECTIONS.GAME_HISTORY);
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));

  const sorted = allDocs
    .map((d) => ({
      ...d,
      playedAtMs: Number(d.playedAtMs || (d.playedAt ? Date.parse(d.playedAt) : 0) || 0),
    }))
    .sort((a, b) => b.playedAtMs - a.playedAtMs);

  const byMode = { all: 0, challenge: 0, practice: 0, tournament: 0 };
  const scoped = memberId
    ? sorted.filter((d) => Array.isArray(d.participantMemberIds) && d.participantMemberIds.includes(memberId))
    : sorted;

  for (const d of scoped) {
    byMode.all += 1;
    if (d.gameMode === 'challenge') byMode.challenge += 1;
    else if (d.gameMode === 'tournament') byMode.tournament += 1;
    else byMode.practice += 1;
  }

  const filtered = mode && mode !== 'all'
    ? scoped.filter((d) => d.gameMode === mode)
    : scoped;

  return {
    records: filtered.slice(0, safeLimit),
    counts: byMode,
  };
}

module.exports = {
  normalizeNickname,
  nicknameKey,
  calculateNextLevel,
  isNicknameTaken,
  registerMember,
  loginMember,
  getMemberFromToken,
  getMemberById,
  verifyAuthToken,
  applyGamePointsToMember,
  getLeaderboard,
  recordGameHistory,
  getGameHistory,
};
