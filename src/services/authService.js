'use strict';

const crypto = require('crypto');
const {
  AI_NAMES,
  INITIAL_COINS,
  INITIAL_GOLD,
  DAILY_ATTENDANCE_GOLD,
  INITIAL_LEVEL,
  INITIAL_XP,
  XP_LEVEL_BASE,
  XP_BY_RANK,
  LEVEL_COIN_STEP,
  INITIAL_RATING,
  ELO_K_FACTOR,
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

function getAIMemberId(aiName) {
  const clean = String(aiName || '').trim().toLowerCase().replace(/[^a-z0-9가-힣_-]/g, '');
  return clean ? `ai_${clean}` : null;
}

async function ensureAIProfiles() {
  const activeAIIds = new Set(AI_NAMES.map((n) => getAIMemberId(n)).filter(Boolean));
  for (const staleId of ['ai_atlas', 'ai_nova']) {
    if (!activeAIIds.has(staleId)) {
      await db.deleteDocById(COLLECTIONS.MEMBERS, staleId).catch(() => {});
    }
  }
  for (const name of AI_NAMES) {
    const id = getAIMemberId(name);
    if (!id) continue;
    const existing = await db.getDocById(COLLECTIONS.MEMBERS, id);
    if (!existing) {
      await db.setDocMerge(COLLECTIONS.MEMBERS, id, {
        nickname: name,
        nicknameLower: nicknameKey(name),
        isAI: true,
        rating: INITIAL_RATING,
        coins: 0,
        wins: 0,
        gamesPlayed: 0,
        eloGamesPlayed: 0,
        createdAt: new Date().toISOString(),
      });
    } else if (existing.rating === undefined || existing.rating === null || !existing.isAI) {
      await db.updateDocById(COLLECTIONS.MEMBERS, id, {
        isAI: true,
        rating: Math.round(Number(existing.rating ?? INITIAL_RATING)),
      });
    }
  }
}

const VALID_AVATAR_SET = new Set(
  Array.from({ length: 28 }, (_, i) => `avatar_${String(i + 1).padStart(2, '0')}`)
);

function normalizeAvatarId(raw) {
  const s = String(raw || '').trim();
  return VALID_AVATAR_SET.has(s) ? s : null;
}

const SPECIAL_AVATAR_BY_NICK = {
  별님: 'avatar_byeolnim',
  달님: 'avatar_dalnim',
};

function toPublicMember(member) {
  if (!member) return null;
  const cleanNick = String(member.nickname || '').trim();
  const specialAvatar = !member.isAI ? SPECIAL_AVATAR_BY_NICK[cleanNick] : null;
  return {
    id: member.id,
    nickname: member.nickname,
    realName: member.realName || '',
    isAI: Boolean(member.isAI),
    avatarId: specialAvatar || normalizeAvatarId(member.avatarId),
    phoneMasked: member.phone ? member.phone.replace(/(\d{3})\d{4}(\d{4})/, '$1-****-$2') : '',
    phone: member.phone || '',
    rating: Math.round(Number(member.rating ?? INITIAL_RATING)),
    coins: Math.max(0, Number(member.coins ?? INITIAL_COINS)),
    gold: Math.max(0, Math.round(Number(member.gold ?? INITIAL_GOLD))),
    level: Math.max(INITIAL_LEVEL, Math.round(Number(member.level || INITIAL_LEVEL))),
    xp: Math.max(0, Math.round(Number(member.xp || INITIAL_XP))),
    nextLevelXp: Math.max(INITIAL_LEVEL, Math.round(Number(member.level || INITIAL_LEVEL))) * XP_LEVEL_BASE,
    lastAttendanceDate: member.lastAttendanceDate || '',
    wins: Number(member.wins || 0),
    gamesPlayed: Number(member.gamesPlayed || 0),
    createdAt: member.createdAt || null,
    lastLoginAt: member.lastLoginAt || null,
  };
}

const LAST_LOGIN_THROTTLE_MS = 15 * 60 * 1000;
async function touchMemberLastLogin(member, force = false) {
  if (!member || member.isAI || !member.id) return member;
  const nowMs = Date.now();
  const prevMs = member.lastLoginAt ? Date.parse(member.lastLoginAt) : 0;
  if (!force && prevMs && nowMs - prevMs < LAST_LOGIN_THROTTLE_MS) {
    return member;
  }
  const nowIso = new Date(nowMs).toISOString();
  try {
    const updated = await db.updateDocById(COLLECTIONS.MEMBERS, member.id, { lastLoginAt: nowIso });
    return updated || { ...member, lastLoginAt: nowIso };
  } catch (_err) {
    return { ...member, lastLoginAt: nowIso };
  }
}

/**
 * 1만 코인 시작(Lv.1) -> 2만 이상 Lv.2, 3만 이상 Lv.3 ...
 * 코인이 하락해도 최고 도달 레벨 유지!
 */
function getNextLevelXp(level) {
  return Math.max(INITIAL_LEVEL, Math.round(Number(level || INITIAL_LEVEL))) * XP_LEVEL_BASE;
}

function applyXpAndComputeLevel(prevLevel, prevXp, gainedXp) {
  let level = Math.max(INITIAL_LEVEL, Math.round(Number(prevLevel || INITIAL_LEVEL)));
  let xp = Math.max(0, Math.round(Number(prevXp || INITIAL_XP))) + Math.max(0, Math.round(Number(gainedXp || 0)));
  while (xp >= getNextLevelXp(level)) {
    xp -= getNextLevelXp(level);
    level += 1;
  }
  return { level, xp, nextLevelXp: getNextLevelXp(level) };
}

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
    isAI: false,
    rating: INITIAL_RATING,
    coins: INITIAL_COINS,
    gold: INITIAL_GOLD,
    wins: 0,
    gamesPlayed: 0,
    eloGamesPlayed: 0,
    lastLoginAt: new Date().toISOString(),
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

  if (!member || member.isAI || !verifyPassword(cleanPwd, member.passwordHash)) {
    throw new Error('닉네임(전화번호) 또는 비밀번호가 일치하지 않습니다.');
  }

  const touched = await touchMemberLastLogin(member, true);
  const token = createAuthToken(touched);
  return {
    token,
    member: toPublicMember(touched),
  };
}

function createKakaoSetupToken(kakaoId) {
  const payload = {
    type: 'kakao_setup',
    kakaoId: String(kakaoId),
    exp: Date.now() + 1000 * 60 * 15, // 15분 유효
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_TOKEN_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyKakaoSetupToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', AUTH_TOKEN_SECRET).update(encoded).digest('base64url');
  if (sig !== expected) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.type !== 'kakao_setup' || !payload.kakaoId || Date.now() > payload.exp) return null;
    return payload;
  } catch (_err) {
    return null;
  }
}

async function findMemberByKakaoId(kakaoId) {
  const cleanKakaoId = String(kakaoId || '').trim();
  if (!cleanKakaoId) return null;
  const existing = await db.findOneByField(COLLECTIONS.MEMBERS, 'kakaoId', cleanKakaoId);
  if (!existing || existing.isAI) return null;
  return {
    token: createAuthToken(existing),
    member: toPublicMember(existing),
  };
}

async function completeKakaoSignup({ setupToken, nickname }) {
  const decoded = verifyKakaoSetupToken(setupToken);
  if (!decoded) {
    throw new Error('카카오 인증 세션이 만료되었습니다. 다시 카카오 로그인을 눌러주세요.');
  }
  const cleanKakaoId = String(decoded.kakaoId);
  const existing = await db.findOneByField(COLLECTIONS.MEMBERS, 'kakaoId', cleanKakaoId);
  if (existing && !existing.isAI) {
    return {
      token: createAuthToken(existing),
      member: toPublicMember(existing),
      isNewUser: false,
    };
  }

  const cleanNick = normalizeNickname(nickname);
  if (cleanNick.length < 2 || cleanNick.length > 14) {
    throw new Error('닉네임은 2~14자로 입력해 주세요.');
  }
  const taken = await isNicknameTaken(cleanNick);
  if (taken) {
    throw new Error('이미 사용 중인 닉네임입니다. 다른 닉네임을 입력해 주세요.');
  }

  const member = await db.createDoc(COLLECTIONS.MEMBERS, {
    kakaoId: cleanKakaoId,
    authProvider: 'kakao',
    nickname: cleanNick,
    nicknameLower: nicknameKey(cleanNick),
    phone: '',
    passwordHash: '',
    isAI: false,
    rating: INITIAL_RATING,
    coins: INITIAL_COINS,
    gold: INITIAL_GOLD,
    wins: 0,
    gamesPlayed: 0,
    eloGamesPlayed: 0,
    lastLoginAt: new Date().toISOString(),
  });

  return {
    token: createAuthToken(member),
    member: toPublicMember(member),
    isNewUser: true,
  };
}

async function linkKakaoToExistingMember({ setupToken, identifier, password }) {
  const decoded = verifyKakaoSetupToken(setupToken);
  if (!decoded) {
    throw new Error('카카오 인증 세션이 만료되었습니다. 다시 카카오 로그인을 눌러주세요.');
  }
  const cleanKakaoId = String(decoded.kakaoId);

  const alreadyLinked = await db.findOneByField(COLLECTIONS.MEMBERS, 'kakaoId', cleanKakaoId);
  if (alreadyLinked && !alreadyLinked.isAI) {
    return {
      token: createAuthToken(alreadyLinked),
      member: toPublicMember(alreadyLinked),
    };
  }

  const raw = String(identifier || '').trim();
  const cleanPwd = String(password || '');
  if (!raw || !cleanPwd) {
    throw new Error('기존 닉네임(또는 전화번호)과 비밀번호를 입력해 주세요.');
  }

  let member = null;
  const digits = solapi.normalizePhone(raw);
  if (digits.length === 11 && digits.startsWith('01')) {
    member = await db.findOneByField(COLLECTIONS.MEMBERS, 'phone', digits);
  }
  if (!member) {
    member = await db.findOneByField(COLLECTIONS.MEMBERS, 'nicknameLower', nicknameKey(raw));
  }

  if (!member || member.isAI || !verifyPassword(cleanPwd, member.passwordHash)) {
    throw new Error('기존 닉네임(전화번호) 또는 비밀번호가 일치하지 않습니다.');
  }

  if (member.kakaoId && member.kakaoId !== cleanKakaoId) {
    throw new Error('이미 다른 카카오 계정과 연동된 회원입니다.');
  }

  const updated = await db.updateDocById(COLLECTIONS.MEMBERS, member.id, {
    kakaoId: cleanKakaoId,
    authProvider: 'kakao',
  });

  return {
    token: createAuthToken(updated || { ...member, kakaoId: cleanKakaoId }),
    member: toPublicMember(updated || { ...member, kakaoId: cleanKakaoId }),
  };
}

async function updateMemberNickname(memberId, rawNickname) {
  if (!memberId) throw new Error('로그인이 필요합니다.');
  const member = await db.getDocById(COLLECTIONS.MEMBERS, memberId);
  if (!member || member.isAI) throw new Error('회원 정보를 찾을 수 없습니다.');

  const cleanNick = normalizeNickname(rawNickname);
  if (cleanNick.length < 2 || cleanNick.length > 14) {
    throw new Error('닉네임은 2~14자로 입력해 주세요.');
  }
  const nextKey = nicknameKey(cleanNick);
  const existing = await db.findOneByField(COLLECTIONS.MEMBERS, 'nicknameLower', nextKey);
  if (existing && existing.id !== member.id) {
    throw new Error('이미 사용 중인 닉네임입니다. 다른 닉네임을 입력해 주세요.');
  }

  const updated = await db.updateDocById(COLLECTIONS.MEMBERS, member.id, {
    nickname: cleanNick,
    nicknameLower: nextKey,
  });
  return {
    token: createAuthToken(updated || { ...member, nickname: cleanNick }),
    member: toPublicMember(updated || { ...member, nickname: cleanNick }),
  };
}

async function updateMemberProfile(memberId, { nickname, realName, phone } = {}) {
  if (!memberId) throw new Error('로그인이 필요합니다.');
  const member = await db.getDocById(COLLECTIONS.MEMBERS, memberId);
  if (!member || member.isAI) throw new Error('회원 정보를 찾을 수 없습니다.');

  const patch = {};
  if (nickname !== undefined) {
    const cleanNick = normalizeNickname(nickname);
    if (cleanNick.length < 2 || cleanNick.length > 14) {
      throw new Error('닉네임은 2~14자로 입력해 주세요.');
    }
    const nextKey = nicknameKey(cleanNick);
    if (nextKey !== member.nicknameLower) {
      const existing = await db.findOneByField(COLLECTIONS.MEMBERS, 'nicknameLower', nextKey);
      if (existing && existing.id !== member.id) {
        throw new Error('이미 사용 중인 닉네임입니다. 다른 닉네임을 입력해 주세요.');
      }
    }
    patch.nickname = cleanNick;
    patch.nicknameLower = nextKey;
  }

  if (realName !== undefined) {
    patch.realName = String(realName || '').trim().slice(0, 20);
  }

  if (phone !== undefined) {
    const cleanPhone = solapi.normalizePhone(phone || '');
    if (cleanPhone && (cleanPhone.length < 10 || cleanPhone.length > 11)) {
      throw new Error('전화번호는 숫자 10~11자리로 입력해 주세요.');
    }
    patch.phone = cleanPhone;
  }

  const updated = await db.updateDocById(COLLECTIONS.MEMBERS, member.id, patch);
  const finalMember = updated || { ...member, ...patch };
  return {
    token: createAuthToken(finalMember),
    member: toPublicMember(finalMember),
  };
}

async function resetMemberPasswordByPhone({ phone, newPassword }) {
  const cleanPhone = solapi.normalizePhone(phone);
  const cleanPwd = String(newPassword || '');
  if (cleanPhone.length !== 11 || !cleanPhone.startsWith('01')) {
    throw new Error('휴대폰 번호 11자리(010...)를 정확히 입력해 주세요.');
  }
  if (cleanPwd.length < 4 || cleanPwd.length > 32) {
    throw new Error('새 비밀번호는 4~32자로 입력해 주세요.');
  }
  if (!solapi.isPhoneVerified(cleanPhone)) {
    throw new Error('휴대폰 인증번호 확인을 먼저 완료해 주세요.');
  }
  const member = await db.findOneByField(COLLECTIONS.MEMBERS, 'phone', cleanPhone);
  if (!member || member.isAI) {
    throw new Error('해당 휴대폰 번호로 가입된 회원을 찾을 수 없습니다.');
  }
  await db.updateDocById(COLLECTIONS.MEMBERS, member.id, {
    passwordHash: hashPassword(cleanPwd),
  });
  solapi.consumePhoneVerification(cleanPhone);
  return {
    ok: true,
    nickname: member.nickname,
  };
}

async function updateMemberAvatar(memberId, rawAvatarId) {
  if (!memberId) throw new Error('로그인이 필요합니다.');
  const member = await db.getDocById(COLLECTIONS.MEMBERS, memberId);
  if (!member || member.isAI) throw new Error('회원 정보를 찾을 수 없습니다.');

  const cleanAvatar = normalizeAvatarId(rawAvatarId);
  if (!cleanAvatar) throw new Error('올바른 아바타를 선택해 주세요.');

  const updated = await db.updateDocById(COLLECTIONS.MEMBERS, member.id, {
    avatarId: cleanAvatar,
  });
  return {
    member: toPublicMember(updated || { ...member, avatarId: cleanAvatar }),
  };
}

async function loginOrRegisterWithKakao({ kakaoId, nickname }) {
  const cleanKakaoId = String(kakaoId || '').trim();
  if (!cleanKakaoId) {
    throw new Error('카카오 계정 식별자(ID)를 확인할 수 없습니다.');
  }

  const existing = await db.findOneByField(COLLECTIONS.MEMBERS, 'kakaoId', cleanKakaoId);
  if (existing && !existing.isAI) {
    const touched = await touchMemberLastLogin(existing, true);
    const token = createAuthToken(touched);
    return {
      token,
      member: toPublicMember(touched),
      isNewUser: false,
    };
  }

  let baseNick = normalizeNickname(nickname || '플레이어');
  if (baseNick.length < 2) baseNick = '플레이어';
  let finalNick = baseNick;

  for (let suffix = 1; suffix <= 99; suffix++) {
    const taken = await isNicknameTaken(finalNick);
    if (!taken) break;
    const tag = String(suffix === 1 ? Math.floor(10 + Math.random() * 89) : suffix);
    finalNick = `${baseNick.slice(0, Math.max(2, 14 - tag.length))}${tag}`;
  }

  const member = await db.createDoc(COLLECTIONS.MEMBERS, {
    kakaoId: cleanKakaoId,
    authProvider: 'kakao',
    nickname: finalNick,
    nicknameLower: nicknameKey(finalNick),
    phone: '',
    passwordHash: '',
    isAI: false,
    rating: INITIAL_RATING,
    coins: INITIAL_COINS,
    gold: INITIAL_GOLD,
    wins: 0,
    gamesPlayed: 0,
    eloGamesPlayed: 0,
    lastLoginAt: new Date().toISOString(),
  });

  const token = createAuthToken(member);
  return {
    token,
    member: toPublicMember(member),
    isNewUser: true,
  };
}

async function getMemberFromToken(token) {
  const decoded = verifyAuthToken(token);
  if (!decoded) return null;
  const member = await db.getDocById(COLLECTIONS.MEMBERS, decoded.id);
  if (!member) return null;
  const touched = await touchMemberLastLogin(member, false);
  return toPublicMember(touched);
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
 * 다인전 쌍대(Pairwise) 엘로(Elo) 레이팅 변동량 계산
 * - 한 판에 참가한 각 플레이어(유저 + AI) 쌍 (i, j) 간의 승/무/패 결과만 반영
 * - E_ij = 1 / (1 + 10^((R_j - R_i) / 400))
 * - Delta_i = round((K / (N - 1)) * sum_{j != i}(S_ij - E_ij))
 */
function computeMultiplayerEloDeltas(participants) {
  const n = participants.length;
  const deltaByKey = new Map();
  if (n < 2) {
    participants.forEach((p) => deltaByKey.set(p.key, 0));
    return deltaByKey;
  }

  const kPerOpponent = ELO_K_FACTOR / (n - 1);
  for (let i = 0; i < n; i++) {
    const pi = participants[i];
    let sumDiff = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const pj = participants[j];
      const expected = 1 / (1 + Math.pow(10, (pj.rating - pi.rating) / 400));
      let actual = 0.5;
      if (pi.isWinner && !pj.isWinner) actual = 1;
      else if (!pi.isWinner && pj.isWinner) actual = 0;
      else if (pi.adjustedScore > pj.adjustedScore) actual = 1;
      else if (pi.adjustedScore < pj.adjustedScore) actual = 0;
      sumDiff += (actual - expected);
    }
    deltaByKey.set(pi.key, Math.round(kPerOpponent * sumDiff));
  }
  return deltaByKey;
}

/**
 * 게임 종료 시 모든 참가자(회원 + 3명 AI)의 엘로 레이팅, 승/전적, 루미코인 일괄 정산
 */
async function settleMatchRatingsAndCoins(entries, options = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return new Map();
  await ensureAIProfiles();
  const goldStake = Math.max(0, Math.round(Number(options.goldStake || 0)));

  const resolved = [];
  for (const e of entries) {
    const docId = e.isAI ? getAIMemberId(e.name) : (e.memberId || null);
    let doc = null;
    if (docId) {
      doc = await db.getDocById(COLLECTIONS.MEMBERS, docId);
    }
    const prevRating = doc ? Math.round(Number(doc.rating ?? INITIAL_RATING)) : INITIAL_RATING;
    resolved.push({
      ...e,
      key: e.sessionId,
      docId,
      doc,
      rating: prevRating,
    });
  }

  const eloDeltas = computeMultiplayerEloDeltas(resolved);
  const settlementBySid = new Map();

  for (const item of resolved) {
    const ratingDelta = eloDeltas.get(item.key) || 0;
    const prevRating = item.rating;
    const nextRating = Math.max(100, prevRating + ratingDelta);
    const actualRatingDelta = nextRating - prevRating;

    if (!item.docId || !item.doc) continue;

    const prevCoins = item.isAI ? 0 : Math.max(0, Number(item.doc.coins ?? INITIAL_COINS));
    const coinReq = item.isAI ? 0 : Math.round(Number(item.coinDelta) || 0);
    const nextCoins = item.isAI ? 0 : Math.max(0, prevCoins + coinReq);
    const actualCoinDelta = item.isAI ? 0 : (nextCoins - prevCoins);

    const prevGold = item.isAI ? 0 : Math.max(0, Math.round(Number(item.doc.gold ?? INITIAL_GOLD)));
    let nextGold = prevGold;
    let actualGoldDelta = 0;
    if (!item.isAI && goldStake > 0 && resolved.length >= 2) {
      if (item.isWinner) {
        const winGold = goldStake * (resolved.length - 1);
        nextGold = prevGold + winGold;
        actualGoldDelta = winGold;
      } else {
        const loseGold = Math.min(prevGold, goldStake);
        nextGold = Math.max(0, prevGold - loseGold);
        actualGoldDelta = nextGold - prevGold;
      }
    }

    const nextWins = Number(item.doc.wins || 0) + (item.isWinner ? 1 : 0);
    const nextGames = Number(item.doc.gamesPlayed || 0) + 1;
    const prevEloGames = typeof item.doc.eloGamesPlayed === 'number'
      ? item.doc.eloGamesPlayed
      : ((item.isAI || (item.doc.rating !== undefined && item.doc.rating !== null)) && Number(item.doc.gamesPlayed || 0) > 0 ? Number(item.doc.gamesPlayed || 0) : 0);
    const nextEloGames = prevEloGames + 1;

    const prevRawLevel = Math.max(
      INITIAL_LEVEL,
      Math.round(Number(item.isAI ? (item.doc.rawLevel || item.doc.level || INITIAL_LEVEL) : (item.doc.level || INITIAL_LEVEL)))
    );
    const prevXp = Math.max(0, Math.round(Number(item.doc.xp || INITIAL_XP)));
    const xpGain = XP_BY_RANK[Number(item.rank)] || (item.isWinner ? 100 : 25);
    const xpRes = applyXpAndComputeLevel(prevRawLevel, prevXp, xpGain);
    const nextDisplayLevel = xpRes.level;
    const prevDisplayLevel = Math.max(INITIAL_LEVEL, Math.round(Number(item.doc.level || INITIAL_LEVEL)));
    const leveledUp = !item.isAI && nextDisplayLevel > prevDisplayLevel;

    const patch = {
      rating: nextRating,
      coins: nextCoins,
      wins: nextWins,
      gamesPlayed: nextGames,
      eloGamesPlayed: nextEloGames,
      level: nextDisplayLevel,
      xp: xpRes.xp,
      xpBackfilledV1: true,
    };
    if (item.isAI) {
      patch.rawLevel = xpRes.level;
      aiLevelCache.set(String(item.doc.nickname || item.name || '').trim(), nextDisplayLevel);
    } else {
      patch.gold = nextGold;
    }

    const updated = await db.updateDocById(COLLECTIONS.MEMBERS, item.docId, patch);

    settlementBySid.set(item.sessionId, {
      docId: item.docId,
      isAI: Boolean(item.isAI),
      member: toPublicMember(updated || { ...item.doc, rating: nextRating, coins: nextCoins, gold: nextGold, level: nextDisplayLevel, xp: xpRes.xp, wins: nextWins, gamesPlayed: nextGames }),
      prevRating,
      nextRating,
      ratingDelta: actualRatingDelta,
      prevCoins,
      nextCoins,
      prevGold,
      nextGold,
      goldDelta: actualGoldDelta,
      prevLevel: prevDisplayLevel,
      nextLevel: nextDisplayLevel,
      xpDelta: xpGain,
      leveledUp,
      requestedDelta: coinReq,
      actualDelta: actualCoinDelta,
    });
  }

  return settlementBySid;
}

/**
 * 엘로(Elo) 레이팅 통합 랭킹 (모든 회원 + AI 3명 동일 기준)
 */
async function getLeaderboard(limit = 50) {
  await ensureAIProfiles();
  const members = await db.listDocs(COLLECTIONS.MEMBERS);
  return members
    .filter((m) => !m.isAI && !String(m.id || '').startsWith('ai_'))
    .map((m) => {
      const gamesPlayed = Math.max(0, Number(m.gamesPlayed || 0));
      const hasEloPlayed = typeof m.eloGamesPlayed === 'number'
        ? m.eloGamesPlayed > 0
        : (m.isAI ? gamesPlayed > 0 : (m.rating !== undefined && m.rating !== null && gamesPlayed > 0));
      return {
        id: m.id,
        nickname: m.nickname,
        isAI: Boolean(m.isAI),
        rating: Math.round(Number(m.rating ?? INITIAL_RATING)),
        coins: m.isAI ? 0 : Math.max(0, Number(m.coins ?? INITIAL_COINS)),
        gold: m.isAI ? 0 : Math.max(0, Math.round(Number(m.gold ?? INITIAL_GOLD))),
        level: Math.max(INITIAL_LEVEL, Math.round(Number(m.level || INITIAL_LEVEL))),
        wins: Math.max(0, Number(m.wins || 0)),
        gamesPlayed,
        hasEloPlayed,
      };
    })
    .sort((a, b) => {
      const aPlayed = a.hasEloPlayed ? 1 : 0;
      const bPlayed = b.hasEloPlayed ? 1 : 0;
      if (bPlayed !== aPlayed) return bPlayed - aPlayed;
      if (b.rating !== a.rating) return b.rating - a.rating;
      if (b.wins !== a.wins) return b.wins - a.wins;
      return b.coins - a.coins;
    })
    .slice(0, limit);
}

/**
 * 모든 게임(챌린지, 연습모드, 대회모드) 결과 및 점수 기록 저장
 */
async function recordGameHistory(entry) {
  if (!entry) return null;
  const now = new Date();
  const replay = entry.replay && Array.isArray(entry.replay.frames) && entry.replay.frames.length > 0
    ? entry.replay
    : null;
  let replayFramesJson = null;
  if (replay) {
    try {
      const serialized = JSON.stringify(replay.frames);
      if (serialized.length <= 750000) {
        replayFramesJson = serialized;
      }
    } catch (_e) {
      replayFramesJson = null;
    }
  }
  const hasReplay = Boolean(replay && replayFramesJson);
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
    hasReplay,
  };
  const created = await db.createDoc(COLLECTIONS.GAME_HISTORY, payload);
  if (hasReplay && created && created.id) {
    try {
      await db.createDoc(
        COLLECTIONS.GAME_REPLAYS,
        {
          historyId: created.id,
          roomCode: payload.roomCode,
          gameMode: payload.gameMode,
          setNumber: payload.setNumber,
          playedAt: payload.playedAt,
          winnerName: payload.winnerName,
          players: Array.isArray(replay.players) ? replay.players : [],
          frameCount: replay.frames.length,
          framesJson: replayFramesJson,
        },
        created.id
      );
    } catch (repErr) {
      console.error('[GameReplaySaveError]', repErr);
    }
  }
  return created;
}

async function getGameReplay(historyId) {
  if (!historyId) return null;
  const doc = await db.getDocById(COLLECTIONS.GAME_REPLAYS, String(historyId));
  if (!doc) return null;
  let frames = [];
  if (typeof doc.framesJson === 'string') {
    try {
      frames = JSON.parse(doc.framesJson);
    } catch (_e) {
      frames = [];
    }
  }
  return {
    id: doc.id,
    roomCode: doc.roomCode || '----',
    gameMode: doc.gameMode || 'practice',
    setNumber: Number(doc.setNumber || 1),
    playedAt: doc.playedAt || null,
    winnerName: doc.winnerName || '',
    players: Array.isArray(doc.players) ? doc.players : [],
    frames: Array.isArray(frames) ? frames : [],
  };
}

/**
 * 게임 결과 및 점수 기록 조회
 */
async function getGameHistory({ mode = 'all', memberId = null, limit = 100 } = {}) {
  const allDocs = await db.listDocs(COLLECTIONS.GAME_HISTORY);
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 100));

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

async function claimDailyAttendance(memberId) {
  if (!memberId) return { awarded: false, member: null };
  const doc = await db.getDocById(COLLECTIONS.MEMBERS, memberId);
  if (!doc || doc.isAI) return { awarded: false, member: null };
  const todayKst = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (doc.lastAttendanceDate === todayKst) {
    return { awarded: false, amount: 0, member: toPublicMember(doc) };
  }
  const prevGold = Math.max(0, Math.round(Number(doc.gold ?? INITIAL_GOLD)));
  const nextGold = prevGold + DAILY_ATTENDANCE_GOLD;
  const updated = await db.updateDocById(COLLECTIONS.MEMBERS, memberId, {
    gold: nextGold,
    lastAttendanceDate: todayKst,
  });
  return {
    awarded: true,
    amount: DAILY_ATTENDANCE_GOLD,
    member: toPublicMember(updated || { ...doc, gold: nextGold, lastAttendanceDate: todayKst }),
  };
}

async function awardBonusGold(memberId, amount) {
  if (!memberId || !amount || amount <= 0) return null;
  const doc = await db.getDocById(COLLECTIONS.MEMBERS, memberId);
  if (!doc || doc.isAI) return null;
  const prevGold = Math.max(0, Math.round(Number(doc.gold ?? INITIAL_GOLD)));
  const nextGold = prevGold + Math.round(Number(amount));
  const updated = await db.updateDocById(COLLECTIONS.MEMBERS, memberId, { gold: nextGold });
  return toPublicMember(updated || { ...doc, gold: nextGold });
}

const aiLevelCache = new Map();

function getAILevel(name) {
  const clean = String(name || '').trim().replace(/\s*#\d+$/, '');
  return aiLevelCache.get(clean) || 1;
}

async function backfillLevelsFromHistory() {
  await ensureAIProfiles();
  const [members, historyDocs] = await Promise.all([
    db.listDocs(COLLECTIONS.MEMBERS),
    db.listDocs(COLLECTIONS.HISTORY),
  ]);

  const nickToId = new Map();
  for (const m of members) {
    if (m.nickname) nickToId.set(nicknameKey(m.nickname), m.id);
  }

  const xpByMemberId = new Map();
  for (const h of historyDocs) {
    const rows = Array.isArray(h.rows) ? h.rows : [];
    for (const r of rows) {
      let mid = r.memberId || null;
      if (!mid && r.isAI && r.name) mid = getAIMemberId(r.name);
      if (!mid && r.name) mid = nickToId.get(nicknameKey(r.name)) || null;
      if (!mid) continue;
      const xpGain = XP_BY_RANK[Number(r.rank)] || (r.isWinner ? 100 : 25);
      xpByMemberId.set(mid, (xpByMemberId.get(mid) || 0) + xpGain);
    }
  }

  for (const m of members) {
    const isAI = Boolean(m.isAI || String(m.id || '').startsWith('ai_'));
    if (m.xpBackfilledV1) {
      if (isAI && m.nickname) {
        const fullAiLevel = !m.aiFullLevelSyncedV1
          ? Math.max(1, Math.round(Number(m.rawLevel || m.level || 1)))
          : Math.max(1, Math.round(Number(m.level || 1)));
        aiLevelCache.set(String(m.nickname).trim(), fullAiLevel);
        if (!m.aiFullLevelSyncedV1) {
          await db.updateDocById(COLLECTIONS.MEMBERS, m.id, {
            level: fullAiLevel,
            rawLevel: fullAiLevel,
            aiFullLevelSyncedV1: true,
          }).catch(() => {});
        }
      }
      continue;
    }

    const histXp = xpByMemberId.get(m.id) || 0;
    const wins = Math.max(0, Number(m.wins || 0));
    const games = Math.max(wins, Number(m.gamesPlayed || 0));
    const fallbackXp = wins * 100 + Math.max(0, games - wins) * 35;
    const totalXp = Math.max(histXp, fallbackXp);
    const xpRes = applyXpAndComputeLevel(1, 0, totalXp);

    if (isAI) {
      const aiDisplayLevel = xpRes.level;
      aiLevelCache.set(String(m.nickname || '').trim(), aiDisplayLevel);
      await db.updateDocById(COLLECTIONS.MEMBERS, m.id, {
        rawLevel: xpRes.level,
        xp: xpRes.xp,
        level: aiDisplayLevel,
        xpBackfilledV1: true,
        aiFullLevelSyncedV1: true,
      }).catch(() => {});
    } else {
      const nextLevel = Math.max(Number(m.level || 1), xpRes.level);
      await db.updateDocById(COLLECTIONS.MEMBERS, m.id, {
        level: nextLevel,
        xp: xpRes.xp,
        xpBackfilledV1: true,
      }).catch(() => {});
    }
  }
}

setTimeout(() => {
  backfillLevelsFromHistory().catch((err) => {
    console.error('[LevelBackfillError]', err);
  });
}, 1500);

module.exports = {
  normalizeNickname,
  nicknameKey,
  getAIMemberId,
  getAILevel,
  backfillLevelsFromHistory,
  ensureAIProfiles,
  claimDailyAttendance,
  awardBonusGold,
  calculateNextLevel,
  computeMultiplayerEloDeltas,
  settleMatchRatingsAndCoins,
  isNicknameTaken,
  registerMember,
  loginMember,
  resetMemberPasswordByPhone,
  createKakaoSetupToken,
  verifyKakaoSetupToken,
  findMemberByKakaoId,
  completeKakaoSignup,
  linkKakaoToExistingMember,
  updateMemberNickname,
  updateMemberProfile,
  updateMemberAvatar,
  normalizeAvatarId,
  loginOrRegisterWithKakao,
  getMemberFromToken,
  getMemberById,
  verifyAuthToken,
  applyGamePointsToMember,
  getLeaderboard,
  recordGameHistory,
  getGameHistory,
  getGameReplay,
};
