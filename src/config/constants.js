'use strict';

const COLORS = ['black', 'red', 'blue', 'orange'];
const COLOR_ORDER = { black: 0, red: 1, blue: 2, orange: 3 };
const GRID_COLS = 22;
const GRID_ROWS = 8;
const TURN_SECONDS = 40;
const REDEAL_DECISION_SECONDS = 15;
const MAX_CONSECUTIVE_REDEALS = 15;
const AI_NAMES = [
  'Congo',
  'Daphne',
  'Vera',
  'Bruno',
  'Chloe',
  'Felix',
  'Luna',
  'Marco',
  'Sora',
];
const AI_PERSONA_BY_NAME = {
  Congo: 'tempo',
  Daphne: 'balanced',
  Vera: 'master',
  Bruno: 'tempo',
  Chloe: 'balanced',
  Felix: 'sniper',
  Luna: 'tempo',
  Marco: 'master',
  Sora: 'sniper',
};
const AI_AVATAR_BY_NAME = {
  Congo: 'avatar_15',
  Daphne: 'avatar_12',
  Vera: 'avatar_27',
  Bruno: 'avatar_01',
  Chloe: 'avatar_08',
  Felix: 'avatar_05',
  Luna: 'avatar_11',
  Marco: 'avatar_03',
  Sora: 'avatar_18',
};
const AI_LEVEL_BY_NAME = {
  Congo: 24,
  Daphne: 19,
  Vera: 31,
  Bruno: 27,
  Chloe: 16,
  Felix: 22,
  Luna: 29,
  Marco: 34,
  Sora: 25,
};
const AI_STYLES = ['tempo', 'balanced', 'sniper', 'master'];
const JOKER_TYPE = 52;
const ROTATION_PATTERNS = [
  { indices: [0, 1, 2, 3], label: '1·2·3·4' },
  { indices: [0, 3, 2, 1], label: '1·4·3·2' },
  { indices: [0, 2, 1, 3], label: '1·3·2·4' },
  { indices: [0, 2, 3, 1], label: '1·3·4·2' },
];

const INITIAL_COINS = 10000;
const INITIAL_GOLD = 10000;
const DAILY_ATTENDANCE_GOLD = 1000;
const GOLD_STAKES = [100, 500, 1000, 2500, 5000];
const TOURNAMENT_WIN_GOLD_BONUS = 10000;
const CHALLENGE_WIN_GOLD_BONUS = 10000;
const INITIAL_LEVEL = 1;
const INITIAL_XP = 0;
const XP_LEVEL_BASE = 200;
const XP_BY_RANK = { 1: 100, 2: 50, 3: 30, 4: 20 };
const LEVEL_COIN_STEP = 10000;
const INITIAL_RATING = 1000;
const ELO_K_FACTOR = 32;

const PORT = process.env.PORT || 3000;
const AUTH_TOKEN_SECRET = process.env.AUTH_TOKEN_SECRET || 'rummikub-online-secret-change-in-production';
const TOURNAMENT_ADMIN_PASSWORD = process.env.TOURNAMENT_ADMIN_PASSWORD || '2368';

const SOLAPI_API_KEY = process.env.SOLAPI_API_KEY || '';
const SOLAPI_API_SECRET = process.env.SOLAPI_API_SECRET || '';
const SOLAPI_FROM_NUMBER = process.env.SOLAPI_FROM_NUMBER || '';

const KAKAO_REST_API_KEY = process.env.KAKAO_REST_API_KEY || '';
const KAKAO_CLIENT_SECRET = process.env.KAKAO_CLIENT_SECRET || '';
const KAKAO_REDIRECT_URI = process.env.KAKAO_REDIRECT_URI || '';

module.exports = {
  COLORS,
  COLOR_ORDER,
  GRID_COLS,
  GRID_ROWS,
  TURN_SECONDS,
  REDEAL_DECISION_SECONDS,
  MAX_CONSECUTIVE_REDEALS,
  AI_NAMES,
  AI_PERSONA_BY_NAME,
  AI_AVATAR_BY_NAME,
  AI_LEVEL_BY_NAME,
  AI_STYLES,
  JOKER_TYPE,
  ROTATION_PATTERNS,
  INITIAL_COINS,
  INITIAL_GOLD,
  DAILY_ATTENDANCE_GOLD,
  GOLD_STAKES,
  TOURNAMENT_WIN_GOLD_BONUS,
  CHALLENGE_WIN_GOLD_BONUS,
  INITIAL_LEVEL,
  INITIAL_XP,
  XP_LEVEL_BASE,
  XP_BY_RANK,
  LEVEL_COIN_STEP,
  INITIAL_RATING,
  ELO_K_FACTOR,
  PORT,
  AUTH_TOKEN_SECRET,
  TOURNAMENT_ADMIN_PASSWORD,
  SOLAPI_API_KEY,
  SOLAPI_API_SECRET,
  SOLAPI_FROM_NUMBER,
  KAKAO_REST_API_KEY,
  KAKAO_CLIENT_SECRET,
  KAKAO_REDIRECT_URI,
};
