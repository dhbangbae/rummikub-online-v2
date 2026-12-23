'use strict';

const {
  COLORS,
  COLOR_ORDER,
  GRID_COLS,
  GRID_ROWS,
  AI_PERSONA_BY_NAME,
  AI_STYLES,
  JOKER_TYPE,
} = require('../config/constants');

// ==================== DECK & BOARD HELPERS ====================
function createDeck() {
  const tiles = [];
  let id = 1;
  for (let copy = 0; copy < 2; copy++) {
    for (const color of COLORS) {
      for (let num = 1; num <= 13; num++) {
        tiles.push({ id: id++, color, num, isJoker: false });
      }
    }
  }
  tiles.push({ id: id++, color: 'red', num: 0, isJoker: true });
  tiles.push({ id: id++, color: 'black', num: 0, isJoker: true });

  for (let i = tiles.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  return tiles;
}

function createEmptyBoard() {
  return Array.from({ length: GRID_ROWS }, () => Array(GRID_COLS).fill(null));
}

function cloneBoard(b) {
  return b.map((row) => row.map((t) => (t ? { ...t } : null)));
}

function cloneRack(r) {
  return r.map((t) => (t ? { ...t } : null));
}

function getRackTiles(player) {
  return player.rack.filter(Boolean);
}

function ensureRackCapacity(player) {
  const minSlots = 20;
  const count = getRackTiles(player).length;
  const neededPerRow = Math.max(10, Math.ceil(count / 2) + 2);
  const targetLen = Math.max(minSlots, neededPerRow * 2);
  while (player.rack.length < targetLen) player.rack.push(null);
  if (player.rack.length % 2 !== 0) player.rack.push(null);
}

function addTileToRack(player, tile) {
  ensureRackCapacity(player);
  const emptyIdx = player.rack.indexOf(null);
  if (emptyIdx !== -1) player.rack[emptyIdx] = tile;
  else player.rack.push(tile);
}

function drawTileFromPool(room, player) {
  if (room.pool.length === 0) return null;
  const tile = room.pool.pop();
  addTileToRack(player, tile);
  if (room.pool.length === 0 && room.finalRoundTurnsLeft === null && !room.finalRoundJustTriggered) {
    room.finalRoundJustTriggered = true;
    room.finalRoundTriggerName = player.name;
    room.finalRoundTriggerSessionId = player.sessionId;
  }
  return tile;
}

function generateRoomCode(rooms) {
  for (let tries = 0; tries < 200; tries++) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    if (!rooms.has(code)) return code;
  }
  const start = Math.floor(Math.random() * 9000);
  for (let offset = 0; offset < 9000; offset++) {
    const code = String(1000 + ((start + offset) % 9000));
    if (!rooms.has(code)) return code;
  }
  return String(Math.floor(1000 + Math.random() * 9000));
}

function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function rotatePlayersToWinner(players, winnerSessionId) {
  if (!winnerSessionId || !Array.isArray(players) || players.length === 0) return players;
  const winIdx = players.findIndex((p) => p.sessionId === winnerSessionId);
  if (winIdx <= 0) return players;
  return [...players.slice(winIdx), ...players.slice(0, winIdx)];
}

function pickAIPersona(player) {
  if (player.isAI && AI_PERSONA_BY_NAME[player.name] && Math.random() < 0.75) {
    return AI_PERSONA_BY_NAME[player.name];
  }
  return AI_STYLES[Math.floor(Math.random() * AI_STYLES.length)];
}

// ==================== RUMMIKUB VALIDATION ====================
function validateSet(tiles) {
  if (!tiles || tiles.length < 3) return { valid: false, type: null, points: 0 };
  const nonJokers = tiles.filter((t) => !t.isJoker);
  if (nonJokers.length === 0) return { valid: false, type: null, points: 0 };

  if (tiles.length <= 4) {
    const num = nonJokers[0].num;
    const allSameNum = nonJokers.every((t) => t.num === num);
    const colorSet = new Set(nonJokers.map((t) => t.color));
    if (allSameNum && colorSet.size === nonJokers.length) {
      return { valid: true, type: 'group', points: num * tiles.length };
    }
  }

  if (tiles.length <= 13) {
    const color = nonJokers[0].color;
    if (nonJokers.every((t) => t.color === color)) {
      const firstIdx = tiles.findIndex((t) => !t.isJoker);
      const startNum = tiles[firstIdx].num - firstIdx;
      if (startNum >= 1 && startNum + tiles.length - 1 <= 13) {
        let ok = true;
        let pts = 0;
        for (let i = 0; i < tiles.length; i++) {
          const expected = startNum + i;
          if (!tiles[i].isJoker && tiles[i].num !== expected) {
            ok = false;
            break;
          }
          pts += expected;
        }
        if (ok) return { valid: true, type: 'run', points: pts };
      }
    }
  }
  return { valid: false, type: null, points: 0 };
}

function getBoardGroups(board) {
  const groups = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    const rowArr = board[r];
    if (!rowArr) continue;
    let c = 0;
    while (c < GRID_COLS) {
      if (rowArr[c]) {
        const startCol = c;
        const tiles = [];
        while (c < GRID_COLS && rowArr[c]) {
          tiles.push(rowArr[c]);
          c++;
        }
        const check = validateSet(tiles);
        groups.push({ row: r, startCol, endCol: c - 1, tiles, ...check });
      } else {
        c++;
      }
    }
  }
  return groups;
}

function hasBoardChangedFromSnapshot(room) {
  if (!room.turnSnapshot) return false;
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const a = room.board[r][c];
      const b = room.turnSnapshot.board[r][c];
      if ((a ? a.id : null) !== (b ? b.id : null)) return true;
    }
  }
  return false;
}

function evaluateTurnState(room) {
  const player = room.players[room.currentPlayerIndex];
  if (!player || !room.turnSnapshot) {
    return { canConfirm: false, playedCount: 0, allValid: true, meldPoints: 0, reason: '' };
  }

  const currentBoardIds = new Set();
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (room.board[r][c]) currentBoardIds.add(room.board[r][c].id);
    }
  }

  let playedCount = 0;
  for (const id of room.playedFromRackIds) {
    if (currentBoardIds.has(id)) playedCount++;
  }

  const snapBoardIds = new Set();
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (room.turnSnapshot.board[r][c]) snapBoardIds.add(room.turnSnapshot.board[r][c].id);
    }
  }

  for (const id of snapBoardIds) {
    if (!currentBoardIds.has(id)) {
      return { canConfirm: false, playedCount, allValid: false, meldPoints: 0, reason: '바닥 타일이 누락되었습니다.' };
    }
  }

  const groups = getBoardGroups(room.board);
  const allValid = groups.every((g) => g.valid);

  if (playedCount === 0) {
    return {
      canConfirm: false,
      playedCount: 0,
      allValid,
      meldPoints: 0,
      reason: allValid ? '내 패를 내려놓거나 우측 + 로 뽑으세요.' : '빨간 테두리 세트를 수정하세요.',
    };
  }

  if (!player.hasMelded) {
    let meldPoints = 0;
    let touchedOldBoard = false;

    const snapGroups = getBoardGroups(room.turnSnapshot.board);
    const currentOldSigs = new Set(
      groups
        .filter((g) => g.tiles.every((t) => snapBoardIds.has(t.id)))
        .map((g) => g.tiles.map((t) => t.id).sort((a, b) => a - b).join(','))
    );
    for (const sg of snapGroups) {
      const sig = sg.tiles.map((t) => t.id).sort((a, b) => a - b).join(',');
      if (!currentOldSigs.has(sig)) {
        touchedOldBoard = true;
        break;
      }
    }

    for (const g of groups) {
      const hasNew = g.tiles.some((t) => room.playedFromRackIds.has(t.id));
      const hasOld = g.tiles.some((t) => snapBoardIds.has(t.id));
      if (hasNew && hasOld) touchedOldBoard = true;
      if (hasNew && !hasOld && g.valid) meldPoints += g.points;
    }

    if (touchedOldBoard) {
      return { canConfirm: false, playedCount, allValid, meldPoints, reason: '첫 등록 전에는 기존 바닥 패를 조합할 수 없습니다.' };
    }
    if (!allValid) {
      return { canConfirm: false, playedCount, allValid: false, meldPoints, reason: '유효하지 않은 세트가 있습니다.' };
    }
    if (meldPoints < 30) {
      return { canConfirm: false, playedCount, allValid: true, meldPoints, reason: `첫 등록 30점 이상 필요 (현재 ${meldPoints}점)` };
    }
    return { canConfirm: true, playedCount, allValid: true, meldPoints, reason: `첫 등록 가능 (${meldPoints}점)!` };
  }

  if (!allValid) {
    return { canConfirm: false, playedCount, allValid: false, meldPoints: 0, reason: '빨간 테두리 세트를 수정하세요.' };
  }
  return { canConfirm: true, playedCount, allValid: true, meldPoints: 0, reason: '유효한 배치입니다! ✓ 를 누르세요.' };
}

function tileToType(tile) {
  if (tile.isJoker) return JOKER_TYPE;
  return COLOR_ORDER[tile.color] * 13 + (tile.num - 1);
}

function canMakeInitialMeld30(rackTiles) {
  if (!rackTiles || rackTiles.length < 3) return false;

  const opt = new Int8Array(53);
  let maxPossiblePoints = 0;
  for (const t of rackTiles) {
    if (t.isJoker) {
      opt[JOKER_TYPE]++;
      maxPossiblePoints += 13;
    } else {
      opt[tileToType(t)]++;
      maxPossiblePoints += t.num;
    }
  }
  if (maxPossiblePoints < 30) return false;

  const availJokers = opt[JOKER_TYPE];
  const candMap = new Map();

  function addCand(setObj) {
    const key = setObj.kind === 'run'
      ? `R:${setObj.colorIdx}:${setObj.start}:${setObj.types.join(',')}`
      : `G:${setObj.num}:${[...setObj.types].sort((a, b) => a - b).join(',')}`;
    if (!candMap.has(key)) candMap.set(key, setObj);
  }

  for (let num = 1; num <= 13; num++) {
    const colorTypes = [0, 1, 2, 3].map((c) => c * 13 + (num - 1));
    const present = colorTypes.filter((tp) => opt[tp] > 0);
    if (present.length === 0) continue;

    for (const targetSize of [4, 3]) {
      const minK = Math.max(1, targetSize - availJokers);
      const maxK = Math.min(targetSize, present.length);
      for (let k = minK; k <= maxK; k++) {
        const combos = [];
        const combine = (startIdx, chosen) => {
          if (chosen.length === k) {
            combos.push([...chosen]);
            return;
          }
          for (let i = startIdx; i < present.length; i++) {
            chosen.push(present[i]);
            combine(i + 1, chosen);
            chosen.pop();
          }
        };
        combine(0, []);

        const jNeed = targetSize - k;
        for (const c of combos) {
          const types = [...c];
          for (let j = 0; j < jNeed; j++) types.push(JOKER_TYPE);
          addCand({ kind: 'group', num, types, points: num * targetSize, jokers: jNeed });
        }
      }
    }
  }

  for (let colorIdx = 0; colorIdx < 4; colorIdx++) {
    for (let len = 3; len <= 6; len++) {
      for (let start = 1; start <= 13 - len + 1; start++) {
        const types = [];
        let jokersNeeded = 0;
        let pts = 0;
        let nonJokers = 0;
        for (let k = 0; k < len; k++) {
          const nVal = start + k;
          const tp = colorIdx * 13 + (nVal - 1);
          pts += nVal;
          if (opt[tp] > 0) {
            types.push(tp);
            nonJokers++;
          } else {
            jokersNeeded++;
            types.push(JOKER_TYPE);
          }
        }
        if (nonJokers >= 1 && jokersNeeded <= availJokers) {
          addCand({ kind: 'run', colorIdx, start, len, types, points: pts, jokers: jokersNeeded });

          if (jokersNeeded < availJokers && nonJokers >= 2) {
            for (let i = 0; i < len; i++) {
              if (types[i] === JOKER_TYPE) continue;
              const sub1 = [...types];
              sub1[i] = JOKER_TYPE;
              addCand({ kind: 'run', colorIdx, start, len, types: sub1, points: pts, jokers: jokersNeeded + 1 });

              if (jokersNeeded + 1 < availJokers && nonJokers >= 3) {
                for (let j = i + 1; j < len; j++) {
                  if (types[j] === JOKER_TYPE) continue;
                  const sub2 = [...sub1];
                  sub2[j] = JOKER_TYPE;
                  addCand({ kind: 'run', colorIdx, start, len, types: sub2, points: pts, jokers: jokersNeeded + 2 });
                }
              }
            }
          }
        }
      }
    }
  }

  const candidates = Array.from(candMap.values());
  if (candidates.length === 0) return false;

  candidates.sort((a, b) => (a.points !== b.points ? b.points - a.points : a.jokers - b.jokers));
  if (candidates[0].points >= 30) return true;

  const deadline = Date.now() + 120;

  function canUse(set) {
    let jNeed = 0;
    for (const tp of set.types) {
      if (tp === JOKER_TYPE) jNeed++;
      else if (opt[tp] <= 0) return false;
    }
    return opt[JOKER_TYPE] >= jNeed;
  }

  function applySet(set, delta) {
    for (const tp of set.types) opt[tp] += delta;
  }

  function dfs(idx, curPoints) {
    if (curPoints >= 30) return true;
    if (idx >= candidates.length || Date.now() > deadline) return false;

    for (let i = idx; i < candidates.length; i++) {
      if (Date.now() > deadline) return false;
      const s = candidates[i];
      if (!canUse(s)) continue;
      applySet(s, -1);
      const found = dfs(i, curPoints + s.points);
      applySet(s, 1);
      if (found) return true;
    }
    return false;
  }

  return dfs(0, 0);
}

function calcRackPenalty(player) {
  const tiles = getRackTiles(player);
  if (!player.hasMelded) {
    return canMakeInitialMeld30(tiles) ? 200 : 100;
  }
  return tiles.reduce((acc, t) => acc + (t.isJoker ? 50 : t.num), 0);
}

// ==================== INITIAL RACK SORT & HUMAN-LIKE AI RACK ORGANIZER ====================
const GROUP_COLOR_ORDER = { black: 0, blue: 1, orange: 2, red: 3 };

function compareTileByRun(a, b) {
  if (a.isJoker !== b.isJoker) return a.isJoker ? 1 : -1;
  if (a.color !== b.color) return COLOR_ORDER[a.color] - COLOR_ORDER[b.color];
  if (a.num !== b.num) return a.num - b.num;
  return a.id - b.id;
}

function compareTileByGroup(a, b) {
  if (a.isJoker !== b.isJoker) return a.isJoker ? 1 : -1;
  if (a.num !== b.num) return a.num - b.num;
  if (a.color !== b.color) return GROUP_COLOR_ORDER[a.color] - GROUP_COLOR_ORDER[b.color];
  return a.id - b.id;
}

function extractPureRuns(tiles) {
  const used = new Set();
  const runs = [];
  for (const color of COLORS) {
    let found = true;
    while (found) {
      found = false;
      const byNum = new Map();
      for (const t of tiles) {
        if (!t.isJoker && !used.has(t.id) && t.color === color && !byNum.has(t.num)) {
          byNum.set(t.num, t);
        }
      }
      let n = 1;
      while (n <= 13) {
        if (byNum.has(n)) {
          const seq = [];
          while (n <= 13 && byNum.has(n)) {
            seq.push(byNum.get(n));
            n++;
          }
          if (seq.length >= 3) {
            seq.forEach((t) => used.add(t.id));
            runs.push(seq);
            found = true;
            break;
          }
        } else {
          n++;
        }
      }
    }
  }
  runs.sort((a, b) => (COLOR_ORDER[a[0].color] - COLOR_ORDER[b[0].color]) || (a[0].num - b[0].num));
  return { sets: runs, remaining: tiles.filter((t) => !used.has(t.id)) };
}

function extractPureGroups(tiles) {
  const used = new Set();
  const groups = [];
  const groupColors = ['black', 'blue', 'orange', 'red'];
  for (let num = 1; num <= 13; num++) {
    let found = true;
    while (found) {
      found = false;
      const picked = [];
      const seen = new Set();
      for (const color of groupColors) {
        const m = tiles.find((t) => !t.isJoker && !used.has(t.id) && t.num === num && t.color === color && !seen.has(color));
        if (m) {
          seen.add(color);
          picked.push(m);
        }
      }
      if (picked.length >= 3) {
        picked.forEach((t) => used.add(t.id));
        groups.push(picked);
        found = true;
      }
    }
  }
  return { sets: groups, remaining: tiles.filter((t) => !used.has(t.id)) };
}

function extractTwoTileNearSets(tiles, preferGroupMode = false) {
  const used = new Set();
  const pairs = [];
  const nonJokers = tiles.filter((t) => !t.isJoker);

  const takeSameNumPairs = () => {
    for (let num = 13; num >= 1; num--) {
      while (true) {
        const cands = [];
        const seenColors = new Set();
        for (const t of nonJokers) {
          if (!used.has(t.id) && t.num === num && !seenColors.has(t.color)) {
            seenColors.add(t.color);
            cands.push(t);
            if (cands.length === 2) break;
          }
        }
        if (cands.length === 2) {
          cands.sort(compareTileByGroup);
          cands.forEach((t) => used.add(t.id));
          pairs.push(cands);
        } else {
          break;
        }
      }
    }
  };

  const takeAdjRunPairs = () => {
    for (const color of COLORS) {
      const cTiles = nonJokers.filter((t) => !used.has(t.id) && t.color === color).sort(compareTileByRun);
      for (let i = 0; i < cTiles.length; i++) {
        const a = cTiles[i];
        if (used.has(a.id)) continue;
        const bAdj = cTiles.find((x) => !used.has(x.id) && x.id !== a.id && x.num === a.num + 1);
        if (bAdj) {
          used.add(a.id);
          used.add(bAdj.id);
          pairs.push([a, bAdj]);
        }
      }
    }
  };

  const takeGapRunPairs = () => {
    for (const color of COLORS) {
      const cTiles = nonJokers.filter((t) => !used.has(t.id) && t.color === color).sort(compareTileByRun);
      for (let i = 0; i < cTiles.length; i++) {
        const a = cTiles[i];
        if (used.has(a.id)) continue;
        const bGap = cTiles.find((x) => !used.has(x.id) && x.id !== a.id && x.num === a.num + 2);
        if (bGap) {
          used.add(a.id);
          used.add(bGap.id);
          pairs.push([a, bGap]);
        }
      }
    }
  };

  if (preferGroupMode) {
    takeSameNumPairs();
    takeAdjRunPairs();
    takeGapRunPairs();
  } else {
    takeAdjRunPairs();
    takeSameNumPairs();
    takeGapRunPairs();
  }

  return {
    pairs,
    remaining: tiles.filter((t) => !used.has(t.id)),
  };
}

function organizeAIRackHumanLike(player) {
  if (!player || !Array.isArray(player.rack)) return;
  const allTiles = getRackTiles(player);
  if (allTiles.length === 0) {
    player.rack = Array(20).fill(null);
    return;
  }

  const jokers = allTiles.filter((t) => t.isJoker);
  const nonJokers = allTiles.filter((t) => !t.isJoker);

  // AI 이름/성향에 따라 선호 정렬(789 연속 우선 vs 777 숫자 우선) 결정하되, 완성 세트가 더 많이 나오는 쪽을 우선 선택
  const nameSeed = String(player.name || '').split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const defaultPreferGroup = player.aiStyle === 'sniper' || (nameSeed % 2 === 1);

  // Plan A: 789 -> 777
  const rFirst = extractPureRuns(nonJokers);
  const rThenG = extractPureGroups(rFirst.remaining);
  const planASets = [...rFirst.sets, ...rThenG.sets];
  const planATiles = planASets.reduce((s, arr) => s + arr.length, 0);

  // Plan B: 777 -> 789
  const gFirst = extractPureGroups(nonJokers);
  const gThenR = extractPureRuns(gFirst.remaining);
  const planBSets = [...gFirst.sets, ...gThenR.sets];
  const planBTiles = planBSets.reduce((s, arr) => s + arr.length, 0);

  const useGroupPlan = planBTiles > planATiles || (planBTiles === planATiles && defaultPreferGroup);
  const madeSets = useGroupPlan ? planBSets : planASets;
  const afterMade = useGroupPlan ? gThenR.remaining : rThenG.remaining;

  // 2장짜리 예비 조합 추출 (사람이 미리 2장씩 짝지어 두는 습관 재현)
  const nearRes = extractTwoTileNearSets(afterMade, useGroupPlan);
  const twoTilePairs = nearRes.pairs;
  const remainingJokers = [...jokers];

  // 아직 첫 등록 전이고 조커가 있으면 가장 높은 점수의 2장 조합 옆에 조커를 붙여 3장 메이드를 만들어 둠
  if (!player.hasMelded && remainingJokers.length > 0 && twoTilePairs.length > 0) {
    let bestIdx = 0;
    let bestSum = -1;
    twoTilePairs.forEach((pair, idx) => {
      const s = pair.reduce((acc, t) => acc + t.num, 0);
      if (s > bestSum) { bestSum = s; bestIdx = idx; }
    });
    const promoted = [...twoTilePairs.splice(bestIdx, 1)[0], remainingJokers.shift()];
    madeSets.push(promoted);
  }

  const singles = [...nearRes.remaining].sort(useGroupPlan ? compareTileByGroup : compareTileByRun);
  const blocks = [
    ...madeSets,
    ...twoTilePairs,
  ];
  if (singles.length > 0 || remainingJokers.length > 0) {
    blocks.push([...singles, ...remainingJokers]);
  }

  const totalTiles = allTiles.length;
  const gapAllowance = Math.max(0, blocks.length - 1);
  const slotsPerRow = Math.max(10, Math.ceil((totalTiles + gapAllowance + 1) / 2) + 1);
  const rack = Array(slotsPerRow * 2).fill(null);

  let row = 0;
  let col = 0;
  blocks.forEach((block, bIdx) => {
    const isSetOrPair = bIdx < madeSets.length + twoTilePairs.length;
    // 3~4장 세트나 2장 페어가 윗줄 끝에서 잘리지 않도록 다음 줄로 깔끔하게 줄바꿈
    if (isSetOrPair && row === 0 && col > 0 && col + block.length > slotsPerRow) {
      row = 1;
      col = 0;
    }
    for (const t of block) {
      if (col >= slotsPerRow && row === 0) {
        row = 1;
        col = 0;
      }
      const idx = row * slotsPerRow + col;
      if (idx < rack.length) rack[idx] = t;
      else rack.push(t);
      col++;
    }
    if (bIdx < blocks.length - 1) {
      col++; // 블록 사이 1칸 띄어쓰기
      if (col >= slotsPerRow && row === 0) {
        row = 1;
        col = 0;
      }
    }
  });

  if (rack.length % 2 !== 0) rack.push(null);
  player.rack = rack;
}

function sortInitialRack(player) {
  if (player && player.isAI) {
    organizeAIRackHumanLike(player);
    return;
  }
  const tiles = getRackTiles(player);
  tiles.sort(compareTileByRun);
  const rack = Array(20).fill(null);
  tiles.forEach((t, idx) => {
    rack[idx] = t;
  });
  player.rack = rack;
}


// ==================== INITIAL DEAL & 3-DUPLICATE-PAIRS REDEAL ====================
function getIdenticalDuplicatePairs(tiles) {
  const counts = new Map();
  for (const t of tiles) {
    if (!t || t.isJoker) continue;
    const key = `${t.color}:${t.num}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const pairs = [];
  for (const [key, cnt] of counts.entries()) {
    if (cnt >= 2) {
      const [color, numStr] = key.split(':');
      pairs.push({ color, num: Number(numStr) });
    }
  }
  pairs.sort((a, b) => (COLOR_ORDER[a.color] - COLOR_ORDER[b.color]) || (a.num - b.num));
  return pairs;
}

// ==================== ANTI-CHEAT CONSERVATION CHECKS ====================
function verifyRackOrderOnly(oldRack, newRack) {
  if (!Array.isArray(newRack) || newRack.length < 20 || newRack.length > 120) return null;
  const oldMap = new Map();
  for (const t of oldRack) {
    if (t) oldMap.set(t.id, t);
  }
  const seen = new Set();
  const sanitized = newRack.map((t) => {
    if (!t) return null;
    if (!oldMap.has(t.id) || seen.has(t.id)) return undefined;
    seen.add(t.id);
    return oldMap.get(t.id);
  });
  if (sanitized.includes(undefined) || seen.size !== oldMap.size) return null;
  return sanitized;
}

function verifyBoardAndRackMove(room, player, newBoard, newRack) {
  if (!Array.isArray(newBoard) || newBoard.length !== GRID_ROWS) return null;
  if (!Array.isArray(newRack) || newRack.length < 20 || newRack.length > 120) return null;

  const allowedMap = new Map();
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (room.board[r][c]) allowedMap.set(room.board[r][c].id, room.board[r][c]);
    }
  }
  for (const t of player.rack) {
    if (t) allowedMap.set(t.id, t);
  }

  const seen = new Set();
  const cleanBoard = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    if (!Array.isArray(newBoard[r]) || newBoard[r].length !== GRID_COLS) return null;
    const row = [];
    for (let c = 0; c < GRID_COLS; c++) {
      const cell = newBoard[r][c];
      if (!cell) {
        row.push(null);
      } else {
        if (!allowedMap.has(cell.id) || seen.has(cell.id)) return null;
        seen.add(cell.id);
        row.push(allowedMap.get(cell.id));
      }
    }
    cleanBoard.push(row);
  }

  const cleanRack = [];
  for (const cell of newRack) {
    if (!cell) {
      cleanRack.push(null);
    } else {
      if (!allowedMap.has(cell.id) || seen.has(cell.id)) return null;
      if (!room.playedFromRackIds.has(cell.id)) return null;
      seen.add(cell.id);
      cleanRack.push(allowedMap.get(cell.id));
    }
  }

  if (seen.size !== allowedMap.size) return null;
  return { board: cleanBoard, rack: cleanRack };
}


module.exports = {
  createDeck,
  createEmptyBoard,
  cloneBoard,
  cloneRack,
  getRackTiles,
  ensureRackCapacity,
  addTileToRack,
  drawTileFromPool,
  generateRoomCode,
  shuffleArray,
  rotatePlayersToWinner,
  pickAIPersona,
  validateSet,
  getBoardGroups,
  hasBoardChangedFromSnapshot,
  evaluateTurnState,
  tileToType,
  canMakeInitialMeld30,
  calcRackPenalty,
  sortInitialRack,
  organizeAIRackHumanLike,
  getIdenticalDuplicatePairs,
  verifyRackOrderOnly,
  verifyBoardAndRackMove,
};
