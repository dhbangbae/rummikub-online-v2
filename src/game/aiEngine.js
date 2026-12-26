'use strict';

const {
  COLORS,
  COLOR_ORDER,
  GRID_COLS,
  GRID_ROWS,
  TURN_SECONDS,
  JOKER_TYPE,
} = require('../config/constants');
const {
  createEmptyBoard,
  cloneBoard,
  cloneRack,
  getRackTiles,
  ensureRackCapacity,
  addTileToRack,
  drawTileFromPool,
  organizeAIRackHumanLike,
  validateSet,
  getBoardGroups,
  evaluateTurnState,
  tileToType,
  canMakeInitialMeld30,
  calcRackPenalty,
  verifyBoardAndRackMove,
} = require('./rules');

function createAIEngine({ broadcastRoom, advanceToNextPlayer, triggerGameOver }) {
// ==================== BOARD PLACEMENT & LOCAL COMPACTION ====================
function isAreaFreeWithGap(board, row, col, len) {
  if (row < 0 || row >= GRID_ROWS || col < 0 || col + len > GRID_COLS) return false;
  if (col > 0 && board[row][col - 1]) return false;
  if (col + len < GRID_COLS && board[row][col + len]) return false;
  for (let i = 0; i < len; i++) {
    if (board[row][col + i]) return false;
  }
  return true;
}

function getBoardBoundingBox(board) {
  let minR = GRID_ROWS;
  let maxR = -1;
  let minC = GRID_COLS;
  let maxC = -1;
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (board[r][c]) {
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
      }
    }
  }
  return maxR === -1 ? null : { minR, maxR, minC, maxC };
}

function findEmptySpotOnBoard(board, len, avoidOccupiedSet = null) {
  const prefRow = Math.floor((GRID_ROWS - 1) / 2);
  const prefCol = Math.floor((GRID_COLS - len) / 2);
  const bbox = getBoardBoundingBox(board);
  let bestSpot = null;
  let bestScore = Infinity;

  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c <= GRID_COLS - len; c++) {
      if (!isAreaFreeWithGap(board, r, c, len)) continue;
      let overlapPenalty = 0;
      if (avoidOccupiedSet) {
        for (let i = 0; i < len; i++) {
          if (avoidOccupiedSet.has(`${r},${c + i}`)) overlapPenalty += 600;
        }
      }
      let layoutPenalty = 0;
      if (bbox) {
        const nextMinR = Math.min(bbox.minR, r);
        const nextMaxR = Math.max(bbox.maxR, r);
        const nextMinC = Math.min(bbox.minC, c);
        const nextMaxC = Math.max(bbox.maxC, c + len - 1);
        const nextW = nextMaxC - nextMinC + 1;
        const nextH = nextMaxR - nextMinR + 1;
        const addedRows = nextH - (bbox.maxR - bbox.minR + 1);
        const addedCols = nextW - (bbox.maxC - bbox.minC + 1);
        // 가로 화면 비율(약 2.8:1)에 맞춰 불필요한 세로 줄 증가를 억제
        const landscapeScale = Math.max(nextW / 2.8, nextH);
        layoutPenalty = landscapeScale * 260 + addedRows * 140 + addedCols * 22;
      }
      const dist = Math.hypot(c - prefCol, (r - prefRow) * 2.4);
      const score = overlapPenalty + layoutPenalty + dist;
      if (score < bestScore) {
        bestScore = score;
        bestSpot = { row: r, col: c };
      }
    }
  }
  return bestSpot;
}

function getRowSegments(board, r) {
  const segs = [];
  let c = 0;
  while (c < GRID_COLS) {
    if (board[r][c]) {
      const startCol = c;
      const tiles = [];
      while (c < GRID_COLS && board[r][c]) {
        tiles.push(board[r][c]);
        c++;
      }
      segs.push({ row: r, startCol, endCol: c - 1, tiles });
    } else {
      c++;
    }
  }
  return segs;
}

/**
 * 전체 보드를 갈아엎기 전에 1개 행만 살짝 밀거나(Stage 1),
 * 작은 세트 1개만 여유 행으로 옮겨(Stage 2) 공간을 확보하는 국소 압축 함수
 */
function tryLocalCompactionForSet(board, newTiles) {
  const len = newTiles.length;
  let bestRow = -1;
  let bestMovedTiles = Infinity;
  let bestLayout = null;

  for (let r = 0; r < GRID_ROWS; r++) {
    const segs = getRowSegments(board, r);
    const totalNeeded = segs.reduce((acc, s) => acc + s.tiles.length, 0) + len + segs.length;
    if (totalNeeded > GRID_COLS) continue;

    const layouts = [];
    // Option A: 기존 세트 좌측 압축 + 끝에 newTiles
    {
      const cols = [];
      let cursor = 0;
      let moved = 0;
      for (const s of segs) {
        cols.push({ col: cursor, tiles: s.tiles });
        if (cursor !== s.startCol) moved += s.tiles.length;
        cursor += s.tiles.length + 1;
      }
      cols.push({ col: cursor, tiles: newTiles });
      layouts.push({ cols, moved });
    }
    // Option B: 기존 세트 우측 압축 + 앞에 newTiles
    {
      const cols = [];
      let cursor = GRID_COLS;
      let moved = 0;
      for (let i = segs.length - 1; i >= 0; i--) {
        const s = segs[i];
        cursor -= s.tiles.length;
        cols.unshift({ col: cursor, tiles: s.tiles });
        if (cursor !== s.startCol) moved += s.tiles.length;
        cursor -= 1;
      }
      const newCol = Math.max(0, cursor - len + 1);
      if (newCol >= 0 && (cols.length === 0 || newCol + len < cols[0].col)) {
        cols.unshift({ col: newCol, tiles: newTiles });
        layouts.push({ cols, moved });
      }
    }

    for (const lay of layouts) {
      if (lay.moved < bestMovedTiles) {
        bestMovedTiles = lay.moved;
        bestRow = r;
        bestLayout = lay.cols;
      }
    }
  }

  if (bestRow !== -1 && bestLayout) {
    board[bestRow] = Array(GRID_COLS).fill(null);
    for (const item of bestLayout) {
      for (let i = 0; i < item.tiles.length; i++) {
        board[bestRow][item.col + i] = item.tiles[i];
      }
    }
    return true;
  }

  // Stage 2: 작은 세트 1개만 다른 행 빈 공간으로 이동
  for (let r = 0; r < GRID_ROWS; r++) {
    const segs = getRowSegments(board, r);
    const sortedSegs = [...segs].sort((a, b) => a.tiles.length - b.tiles.length);
    for (const victim of sortedSegs) {
      const remainSegs = segs.filter((s) => s !== victim);
      const totalNeeded = remainSegs.reduce((acc, s) => acc + s.tiles.length, 0) + len + remainSegs.length;
      if (totalNeeded > GRID_COLS) continue;

      let targetSpot = null;
      for (let r2 = 0; r2 < GRID_ROWS; r2++) {
        if (r2 === r) continue;
        for (let c2 = 0; c2 <= GRID_COLS - victim.tiles.length; c2++) {
          if (isAreaFreeWithGap(board, r2, c2, victim.tiles.length)) {
            targetSpot = { row: r2, col: c2 };
            break;
          }
        }
        if (targetSpot) break;
      }
      if (!targetSpot) continue;

      for (let i = 0; i < victim.tiles.length; i++) {
        board[targetSpot.row][targetSpot.col + i] = victim.tiles[i];
      }
      board[r] = Array(GRID_COLS).fill(null);
      let cursor = 0;
      for (const s of remainSegs) {
        for (let i = 0; i < s.tiles.length; i++) board[r][cursor + i] = s.tiles[i];
        cursor += s.tiles.length + 1;
      }
      for (let i = 0; i < len; i++) board[r][cursor + i] = newTiles[i];
      return true;
    }
  }

  return false;
}

function packGroupsCleanlyOnBoard(groupsTilesList) {
  const board = createEmptyBoard();
  const sorted = [...groupsTilesList].sort((a, b) => b.length - a.length);
  const rowItems = Array.from({ length: GRID_ROWS }, () => []);
  const rowLens = Array(GRID_ROWS).fill(0);

  for (const g of sorted) {
    let placed = false;
    for (let r = 0; r < GRID_ROWS; r++) {
      const need = rowLens[r] === 0 ? g.length : g.length + 1;
      if (rowLens[r] + need <= GRID_COLS) {
        const startCol = rowLens[r] === 0 ? 0 : rowLens[r] + 1;
        rowItems[r].push({ col: startCol, tiles: g });
        rowLens[r] = startCol + g.length;
        placed = true;
        break;
      }
    }
    if (!placed) {
      const fallbackBoard = createEmptyBoard();
      for (const fg of sorted) {
        const spot = findEmptySpotOnBoard(fallbackBoard, fg.length);
        if (!spot) return null;
        for (let i = 0; i < fg.length; i++) fallbackBoard[spot.row][spot.col + i] = fg[i];
      }
      return fallbackBoard;
    }
  }

  const nonEmptyRows = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    if (rowItems[r].length > 0) nonEmptyRows.push({ items: rowItems[r], width: rowLens[r] });
  }
  const rowOffset = Math.max(0, Math.floor((GRID_ROWS - nonEmptyRows.length) / 2));
  nonEmptyRows.forEach((rowObj, idx) => {
    const r = rowOffset + idx;
    const colOffset = Math.max(0, Math.floor((GRID_COLS - rowObj.width) / 2));
    for (const item of rowObj.items) {
      for (let i = 0; i < item.tiles.length; i++) {
        board[r][colOffset + item.col + i] = item.tiles[i];
      }
    }
  });
  return board;
}

function alignGroupTilesToOrig(tiles, orig) {
  const origPosById = new Map();
  orig.tiles.forEach((t, idx) => origPosById.set(t.id, idx));

  const kept = tiles.filter((t) => origPosById.has(t.id));
  const added = tiles.filter((t) => !origPosById.has(t.id));
  if (kept.length === 0) return { aligned: tiles, targetCol: orig.startCol };

  kept.sort((a, b) => origPosById.get(a.id) - origPosById.get(b.id));

  if (tiles.length === orig.tiles.length && added.length > 0) {
    const aligned = [];
    const addedCopy = [...added];
    const keptIdSet = new Set(kept.map((t) => t.id));
    for (let i = 0; i < orig.tiles.length; i++) {
      if (keptIdSet.has(orig.tiles[i].id)) {
        aligned.push(orig.tiles[i]);
      } else if (addedCopy.length > 0) {
        aligned.push(addedCopy.shift());
      }
    }
    while (addedCopy.length > 0) aligned.push(addedCopy.shift());
    if (aligned.length === tiles.length) {
      return { aligned, targetCol: orig.startCol };
    }
  }

  const firstOrigIdx = origPosById.get(kept[0].id);
  const aligned = [...kept, ...added];
  return { aligned, targetCol: orig.startCol + firstOrigIdx };
}

function placeConcreteSetsPreservingBoard(boardGroups, concreteSets) {
  const newBoard = createEmptyBoard();

  const startOccupied = new Set();
  for (const g of boardGroups) {
    for (let c = g.startCol; c <= g.endCol; c++) {
      startOccupied.add(`${g.row},${c}`);
    }
  }

  const origEntries = boardGroups.map((g, idx) => ({
    idx,
    row: g.row,
    startCol: g.startCol,
    tiles: g.tiles,
    idSet: new Set(g.tiles.map((t) => t.id)),
    used: false,
  }));

  const tier1Exact = [];
  const tier2Anchored = [];
  const tier3New = [];

  for (const cs of concreteSets) {
    const csIdSet = new Set(cs.map((t) => t.id));

    const exactMatch = origEntries.find(
      (oe) => !oe.used && oe.tiles.length === cs.length && oe.tiles.every((t) => csIdSet.has(t.id))
    );
    if (exactMatch) {
      exactMatch.used = true;
      tier1Exact.push({ tiles: exactMatch.tiles, row: exactMatch.row, col: exactMatch.startCol });
      continue;
    }

    let bestMatch = null;
    let bestOverlap = 0;
    for (const oe of origEntries) {
      if (oe.used) continue;
      let overlap = 0;
      for (const t of oe.tiles) {
        if (csIdSet.has(t.id)) overlap++;
      }
      if (overlap >= 2 && overlap > bestOverlap) {
        bestOverlap = overlap;
        bestMatch = oe;
      }
    }

    if (bestMatch) {
      bestMatch.used = true;
      tier2Anchored.push({ tiles: cs, orig: bestMatch, isSplitSecondHalf: false });
    } else {
      let splitMatch = null;
      let splitOverlap = 0;
      for (const oe of origEntries) {
        if (!oe.used) continue;
        let overlap = 0;
        for (const t of oe.tiles) {
          if (csIdSet.has(t.id)) overlap++;
        }
        if (overlap >= 2 && overlap > splitOverlap) {
          splitOverlap = overlap;
          splitMatch = oe;
        }
      }
      if (splitMatch) {
        tier2Anchored.push({ tiles: cs, orig: splitMatch, isSplitSecondHalf: true });
      } else {
        tier3New.push(cs);
      }
    }
  }

  for (const item of tier1Exact) {
    if (isAreaFreeWithGap(newBoard, item.row, item.col, item.tiles.length)) {
      for (let i = 0; i < item.tiles.length; i++) {
        newBoard[item.row][item.col + i] = item.tiles[i];
      }
    } else {
      tier3New.push(item.tiles);
    }
  }

  for (const item of tier2Anchored) {
    let { tiles } = item;
    const { orig } = item;
    const csIdSet = new Set(tiles.map((t) => t.id));
    let targetCol = orig.startCol;

    const check = validateSet(tiles);
    if (check.type === 'run') {
      const firstOrigIdx = orig.tiles.findIndex((t) => csIdSet.has(t.id));
      if (firstOrigIdx !== -1) {
        const csIdx = tiles.findIndex((t) => t.id === orig.tiles[firstOrigIdx].id);
        if (csIdx !== -1) {
          targetCol = orig.startCol + firstOrigIdx - csIdx;
        }
      }
    } else if (check.type === 'group') {
      const res = alignGroupTilesToOrig(tiles, orig);
      tiles = res.aligned;
      targetCol = res.targetCol;
    }

    const candidateCols = [targetCol, targetCol + 1, targetCol - 1, orig.startCol];
    let placed = false;
    for (const c of candidateCols) {
      if (isAreaFreeWithGap(newBoard, orig.row, c, tiles.length)) {
        for (let i = 0; i < tiles.length; i++) {
          newBoard[orig.row][c + i] = tiles[i];
        }
        placed = true;
        break;
      }
    }
    if (!placed) {
      tier3New.push(tiles);
    }
  }

  for (const tiles of tier3New) {
    const spot = findEmptySpotOnBoard(newBoard, tiles.length, startOccupied);
    if (spot) {
      for (let i = 0; i < tiles.length; i++) {
        newBoard[spot.row][spot.col + i] = tiles[i];
      }
    } else if (!tryLocalCompactionForSet(newBoard, tiles)) {
      return packGroupsCleanlyOnBoard(concreteSets);
    }
  }

  return newBoard;
}

/**
 * startBoard와 targetBoard의 같은 좌표 (r, c)에 같은 색·숫자 타일이 있는데
 * ID만 엇갈려 배치된 경우, targetBoard 내부에서 두 타일 객체를 맞바꿔
 * 불필요한 크로스 이동 애니메이션을 원천 제거합니다.
 */
function eliminateRedundantIdSwaps(startBoard, targetBoard) {
  const targetPosById = new Map();
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const t = targetBoard[r][c];
      if (t) targetPosById.set(t.id, { r, c });
    }
  }

  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const st = startBoard[r][c];
      const tt = targetBoard[r][c];
      if (!st || !tt || st.id === tt.id) continue;
      if (tileToType(st) === tileToType(tt)) {
        const otherPos = targetPosById.get(st.id);
        if (otherPos) {
          targetBoard[otherPos.r][otherPos.c] = tt;
          targetBoard[r][c] = st;
          targetPosById.set(tt.id, otherPos);
          targetPosById.set(st.id, { r, c });
        }
      }
    }
  }
}

function getSetMetaFromTiles(tiles) {
  const check = validateSet(tiles);
  if (!check.valid) return null;
  const nonJokers = tiles.filter((t) => !t.isJoker);
  const jokers = tiles.length - nonJokers.length;
  if (check.type === 'group') {
    const num = nonJokers[0].num;
    return { kind: 'group', num, types: tiles.map(tileToType), points: check.points, jokers };
  }
  const colorIdx = COLOR_ORDER[nonJokers[0].color];
  const firstIdx = tiles.findIndex((t) => !t.isJoker);
  const start = tiles[firstIdx].num - firstIdx;
  return { kind: 'run', colorIdx, start, len: tiles.length, types: tiles.map(tileToType), points: check.points, jokers };
}

// ==================== PUBLIC INFO COUNTING & JOKER SECURITY ENGINE ====================
function buildSeenTileCounts(board, rackTiles) {
  const seen = new Int8Array(53);
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const t = board[r][c];
      if (t) seen[tileToType(t)]++;
    }
  }
  if (rackTiles) {
    for (const t of rackTiles) {
      if (t) seen[tileToType(t)]++;
    }
  }
  return seen;
}

function isJokerFreelyDetachableInSet(tiles) {
  if (!tiles || tiles.length < 4) return false;
  const check = validateSet(tiles);
  if (!check.valid) return false;

  for (let i = 0; i < tiles.length; i++) {
    if (!tiles[i].isJoker) continue;
    if (check.type === 'group') return true;
    if (check.type === 'run') {
      const left = tiles.slice(0, i);
      const right = tiles.slice(i + 1);
      const leftOk = left.length === 0 || validateSet(left).valid;
      const rightOk = right.length === 0 || validateSet(right).valid;
      if (leftOk && rightOk) return true;
    }
  }
  return false;
}

function isJokerFreelyDetachableInMeta(s) {
  if (!s || !s.types || s.types.length < 4 || !s.jokers) return false;
  if (s.kind === 'group') return true;
  for (let i = 0; i < s.types.length; i++) {
    if (s.types[i] !== JOKER_TYPE) continue;
    const leftLen = i;
    const rightLen = s.types.length - 1 - i;
    if ((leftLen === 0 || leftLen >= 3) && (rightLen === 0 || rightLen >= 3)) {
      return true;
    }
  }
  return false;
}

function countFreeDetachableJokersInMetas(setsList) {
  let count = 0;
  for (const s of setsList) {
    if (isJokerFreelyDetachableInMeta(s)) count++;
  }
  return count;
}

function countBoardJokers(board) {
  let cnt = 0;
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (board[r][c] && board[r][c].isJoker) cnt++;
    }
  }
  return cnt;
}

function getDirectJokerReplacementTypes(tiles) {
  const check = validateSet(tiles);
  if (!check.valid) return [];
  const res = [];
  if (check.type === 'group') {
    const nonJokers = tiles.filter((t) => !t.isJoker);
    if (nonJokers.length === 0) return [];
    const num = nonJokers[0].num;
    const presentColors = new Set(nonJokers.map((t) => COLOR_ORDER[t.color]));
    for (let c = 0; c < 4; c++) {
      if (!presentColors.has(c)) res.push(c * 13 + (num - 1));
    }
    return res;
  }
  if (check.type === 'run') {
    const nonJokers = tiles.filter((t) => !t.isJoker);
    if (nonJokers.length === 0) return [];
    const colorIdx = COLOR_ORDER[nonJokers[0].color];
    const firstIdx = tiles.findIndex((t) => !t.isJoker);
    const startNum = tiles[firstIdx].num - firstIdx;
    for (let i = 0; i < tiles.length; i++) {
      if (!tiles[i].isJoker) continue;
      const neededNum = startNum + i;
      if (neededNum >= 1 && neededNum <= 13) {
        res.push(colorIdx * 13 + (neededNum - 1));
      }
      if (tiles.length === 3) {
        if (i === 2 && startNum - 1 >= 1) res.push(colorIdx * 13 + (startNum - 2));
        if (i === 0 && startNum + 3 <= 13) res.push(colorIdx * 13 + (startNum + 2));
      }
    }
    return res;
  }
  return [];
}

function getDirectJokerReplacementTypesFromMeta(s) {
  if (!s || !s.jokers) return [];
  const res = [];
  if (s.kind === 'group') {
    const presentColors = new Set();
    for (const tp of s.types) {
      if (tp !== JOKER_TYPE) presentColors.add(Math.floor(tp / 13));
    }
    for (let c = 0; c < 4; c++) {
      if (!presentColors.has(c)) res.push(c * 13 + (s.num - 1));
    }
    return res;
  }
  if (s.kind === 'run') {
    for (let i = 0; i < s.types.length; i++) {
      if (s.types[i] !== JOKER_TYPE) continue;
      const neededNum = s.start + i;
      if (neededNum >= 1 && neededNum <= 13) {
        res.push(s.colorIdx * 13 + (neededNum - 1));
      }
      if (s.types.length === 3) {
        if (i === 2 && s.start - 1 >= 1) res.push(s.colorIdx * 13 + (s.start - 2));
        if (i === 0 && s.start + 3 <= 13) res.push(s.colorIdx * 13 + (s.start + 2));
      }
    }
    return res;
  }
  return [];
}

function calcJokerLockQuality(setsList, seenCounts) {
  if (!seenCounts) return 0;
  let bonus = 0;
  for (const s of setsList) {
    if (!s || !s.jokers) continue;
    const reps = getDirectJokerReplacementTypesFromMeta(s);
    if (reps.length === 0) continue;

    let unseenTotal = 0;
    for (const tp of reps) {
      unseenTotal += Math.max(0, 2 - seenCounts[tp]);
    }
    if (unseenTotal === 0) bonus += 320;
    else bonus -= unseenTotal * 45;

    if (s.kind === 'run' && s.types.length === 3 && s.jokers === 1 && s.types[1] === JOKER_TYPE) {
      bonus += 80;
    }
  }
  return bonus;
}

function countExtractableBoardJokers(board, timeBudgetMs = 20) {
  const groups = getBoardGroups(board);
  const jokerGroupIndices = [];
  let totalJokers = 0;
  for (let i = 0; i < groups.length; i++) {
    let gJ = 0;
    for (const t of groups[i].tiles) {
      if (t.isJoker) gJ++;
    }
    if (gJ > 0) {
      totalJokers += gJ;
      jokerGroupIndices.push(i);
    }
  }
  if (totalJokers === 0) return 0;

  const activeIndices = new Set(jokerGroupIndices);
  const reachedNums = new Set();
  const reachedByColor = Array.from({ length: 4 }, () => new Set());

  for (const idx of jokerGroupIndices) {
    for (const t of groups[idx].tiles) {
      if (t.isJoker) continue;
      reachedNums.add(t.num);
      reachedByColor[COLOR_ORDER[t.color]].add(t.num);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < groups.length; i++) {
      if (activeIndices.has(i)) continue;
      const g = groups[i];
      let touches = false;
      for (const t of g.tiles) {
        if (t.isJoker) { touches = true; break; }
        if (reachedNums.has(t.num)) { touches = true; break; }
        const cSet = reachedByColor[COLOR_ORDER[t.color]];
        if (cSet.has(t.num - 2) || cSet.has(t.num - 1) || cSet.has(t.num) || cSet.has(t.num + 1) || cSet.has(t.num + 2)) {
          touches = true;
          break;
        }
      }
      if (touches) {
        activeIndices.add(i);
        changed = true;
        for (const t of g.tiles) {
          if (t.isJoker) continue;
          reachedNums.add(t.num);
          reachedByColor[COLOR_ORDER[t.color]].add(t.num);
        }
      }
    }
  }

  const baseReq = new Int8Array(53);
  for (const idx of activeIndices) {
    for (const t of groups[idx].tiles) {
      baseReq[tileToType(t)]++;
    }
  }

  function canPartitionWithFewerJokers(removeCount, budgetMs) {
    if (removeCount > baseReq[JOKER_TYPE]) return false;
    const req = new Int8Array(baseReq);
    req[JOKER_TYPE] -= removeCount;
    const deadline = Date.now() + budgetMs;
    const chosen = [];

    function dfs() {
      if (Date.now() > deadline) return false;

      let targetTp = -1;
      let bestCands = null;
      let minLen = Infinity;
      const allowSub = req[JOKER_TYPE] > 0;

      for (let tp = 0; tp < 52; tp++) {
        if (req[tp] <= 0) continue;
        const cands = generateSetsContainingType(tp, req, allowSub, false);
        if (cands.length === 0) return false;
        if (cands.length < minLen) {
          minLen = cands.length;
          targetTp = tp;
          bestCands = cands;
          if (minLen === 1) break;
        }
      }

      if (targetTp === -1) {
        let jLeft = req[JOKER_TYPE];
        if (jLeft === 0) return true;
        const copy = chosen.map((s) => ({ ...s, types: [...s.types] }));
        return attachRequiredJokersToMetas(copy, null, jLeft) === jLeft;
      }

      for (const s of bestCands) {
        if (Date.now() > deadline) return false;
        let jNeed = 0;
        let ok = true;
        for (const tp of s.types) {
          if (tp === JOKER_TYPE) jNeed++;
          else if (req[tp] <= 0) { ok = false; break; }
        }
        if (!ok || req[JOKER_TYPE] < jNeed) continue;

        for (const tp of s.types) req[tp]--;
        chosen.push(s);
        if (dfs()) return true;
        chosen.pop();
        for (const tp of s.types) req[tp]++;
      }
      return false;
    }

    return dfs();
  }

  if (!canPartitionWithFewerJokers(1, timeBudgetMs)) return 0;
  if (totalJokers >= 2 && canPartitionWithFewerJokers(2, Math.max(6, Math.floor(timeBudgetMs / 2)))) {
    return 2;
  }
  return 1;
}

function isNewJokerHighStealRisk(room, ai, nextBoard, seenCountsAfter) {
  if (countBoardJokers(nextBoard) <= countBoardJokers(room.board)) return false;

  const anyMeldedOpp = room.players.some((p) => p.sessionId !== ai.sessionId && p.hasMelded);
  if (!anyMeldedOpp) return false;

  const curJokerSigs = new Set(
    getBoardGroups(room.board)
      .filter((g) => g.tiles.some((t) => t.isJoker))
      .map((g) => g.tiles.map((t) => t.id).sort((a, b) => a - b).join(','))
  );

  const nextGroups = getBoardGroups(nextBoard);
  for (const g of nextGroups) {
    if (!g.tiles.some((t) => t.isJoker)) continue;
    const sig = g.tiles.map((t) => t.id).sort((a, b) => a - b).join(',');
    if (curJokerSigs.has(sig)) continue;
    if (isJokerFreelyDetachableInSet(g.tiles)) return true;

    const reps = getDirectJokerReplacementTypes(g.tiles);
    let unseenRepCopies = 0;
    for (const tp of reps) {
      unseenRepCopies += Math.max(0, 2 - seenCountsAfter[tp]);
    }
    if (unseenRepCopies >= 2) return true;
  }
  return false;
}

function calcRackKeepSynergy(remOpt, allowJokerDump = false) {
  let score = 0;
  for (let c = 0; c < 4; c++) {
    const base = c * 13;
    for (let n = 0; n < 13; n++) {
      const cnt = remOpt[base + n];
      if (cnt === 0) continue;
      if (cnt >= 2) score -= 18 * (cnt - 1);
      if (n + 1 < 13 && remOpt[base + n + 1] > 0) score += 24;
      if (n + 2 < 13 && remOpt[base + n + 2] > 0) score += 12;
      if (n + 2 < 13 && remOpt[base + n + 1] > 0 && remOpt[base + n + 2] > 0) score += 60;
    }
  }
  for (let n = 0; n < 13; n++) {
    let distinctColors = 0;
    for (let c = 0; c < 4; c++) {
      if (remOpt[c * 13 + n] > 0) distinctColors++;
    }
    if (distinctColors === 2) score += 22;
    else if (distinctColors >= 3) score += 65;
  }
  score += remOpt[JOKER_TYPE] * (allowJokerDump ? -300 : 280);
  return score;
}

function buildPublicExposureMap(room, ai, seenCounts) {
  const exposure = new Int16Array(53);

  let pressure = 0;
  for (const p of room.players) {
    if (p.sessionId === ai.sessionId) continue;
    const oppCount = getRackTiles(p).length;
    if (p.hasMelded) {
      pressure += oppCount <= 4 ? 4 : oppCount <= 8 ? 2 : 1;
    } else {
      pressure += 1;
    }
  }

  for (let tp = 0; tp < 52; tp++) {
    const unseen = Math.max(0, 2 - seenCounts[tp]);
    if (unseen === 0) continue;
    const num = (tp % 13) + 1;
    const centrality = 7 - Math.abs(7 - num);
    exposure[tp] += unseen * centrality * pressure;
  }

  const boardGroups = getBoardGroups(room.board);
  for (const g of boardGroups) {
    if (!g.tiles.some((t) => t.isJoker)) continue;
    for (const repTp of getDirectJokerReplacementTypes(g.tiles)) {
      const unseen = Math.max(0, 2 - seenCounts[repTp]);
      exposure[repTp] += unseen > 0 ? 75 : 25;
    }
    for (const t of g.tiles) {
      if (t.isJoker) continue;
      const tp = tileToType(t);
      const colorIdx = Math.floor(tp / 13);
      const numIdx = tp % 13;
      if (numIdx > 0) exposure[colorIdx * 13 + numIdx - 1] += 28;
      if (numIdx < 12) exposure[colorIdx * 13 + numIdx + 1] += 28;
      for (let c = 0; c < 4; c++) {
        if (c !== colorIdx) exposure[c * 13 + numIdx] += 20;
      }
    }
  }

  return exposure;
}

// ==================== CORE SET GENERATOR & SOLVERS ====================
function generateSetsContainingType(t, avail, allowJokerSub = false, allowDoubleJoker = false) {
  const results = [];
  const seenKeys = new Set();
  const colorIdx = Math.floor(t / 13);
  const num = (t % 13) + 1;
  const availJokers = avail[JOKER_TYPE];
  const maxGroupJokers = allowDoubleJoker ? 2 : 1;

  function pushUnique(setObj) {
    const key = setObj.kind === 'run'
      ? `R:${setObj.colorIdx}:${setObj.start}:${setObj.types.join(',')}`
      : `G:${setObj.num}:${[...setObj.types].sort((a, b) => a - b).join(',')}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      results.push(setObj);
    }
  }

  const otherColors = [];
  for (let c = 0; c < 4; c++) {
    if (c !== colorIdx) otherColors.push(c * 13 + (num - 1));
  }

  {
    const slots = [t, ...otherColors];
    const types = [];
    let jokersNeeded = 0;
    for (const s of slots) {
      if (avail[s] > 0) types.push(s);
      else {
        jokersNeeded++;
        types.push(JOKER_TYPE);
      }
    }
    if (jokersNeeded <= availJokers && jokersNeeded <= maxGroupJokers) {
      pushUnique({ kind: 'group', num, types, points: num * 4, jokers: jokersNeeded });
    }
  }

  const pairs = [
    [otherColors[0], otherColors[1]],
    [otherColors[0], otherColors[2]],
    [otherColors[1], otherColors[2]],
  ];
  for (const [cA, cB] of pairs) {
    const slots = [t, cA, cB];
    const types = [];
    let jokersNeeded = 0;
    for (const s of slots) {
      if (avail[s] > 0) types.push(s);
      else {
        jokersNeeded++;
        types.push(JOKER_TYPE);
      }
    }
    if (jokersNeeded <= availJokers && jokersNeeded <= maxGroupJokers) {
      pushUnique({ kind: 'group', num, types, points: num * 3, jokers: jokersNeeded });
    }
    if (allowJokerSub && availJokers > 0 && jokersNeeded === 0) {
      pushUnique({ kind: 'group', num, types: [t, cA, JOKER_TYPE], points: num * 3, jokers: 1 });
      pushUnique({ kind: 'group', num, types: [t, JOKER_TYPE, cB], points: num * 3, jokers: 1 });
    }
  }
  if (allowDoubleJoker && availJokers >= 2) {
    pushUnique({ kind: 'group', num, types: [t, JOKER_TYPE, JOKER_TYPE], points: num * 3, jokers: 2 });
  }

  const minNonJokers = allowDoubleJoker ? 1 : 2;
  for (let len = 3; len <= 6; len++) {
    const minStart = Math.max(1, num - len + 1);
    const maxStart = Math.min(13 - len + 1, num);
    for (let start = minStart; start <= maxStart; start++) {
      const types = [];
      let jokersNeeded = 0;
      let pts = 0;
      let nonJokers = 0;
      for (let k = 0; k < len; k++) {
        const nVal = start + k;
        const tp = colorIdx * 13 + (nVal - 1);
        pts += nVal;
        if (tp === t || avail[tp] > 0) {
          types.push(tp);
          nonJokers++;
        } else {
          jokersNeeded++;
          types.push(JOKER_TYPE);
        }
      }
      const maxJ = len <= 5 ? 2 : 1;
      if (nonJokers >= minNonJokers && jokersNeeded <= availJokers && jokersNeeded <= maxJ) {
        pushUnique({ kind: 'run', colorIdx, start, len, types, points: pts, jokers: jokersNeeded });
      }
      if (allowJokerSub && availJokers > 0 && jokersNeeded === 0 && len <= 4) {
        for (let k = 0; k < len; k++) {
          if (types[k] === t) continue;
          const subTypes = [...types];
          subTypes[k] = JOKER_TYPE;
          pushUnique({ kind: 'run', colorIdx, start, len, types: subTypes, points: pts, jokers: 1 });
        }
      }
      if (allowDoubleJoker && availJokers >= 2 && len === 3 && jokersNeeded < 2) {
        const sub2 = [JOKER_TYPE, JOKER_TYPE, JOKER_TYPE];
        sub2[num - start] = t;
        pushUnique({ kind: 'run', colorIdx, start, len: 3, types: sub2, points: pts, jokers: 2 });
      }
    }
  }

  results.sort((a, b) => {
    if (a.jokers !== b.jokers) return a.jokers - b.jokers;
    if (a.types.length !== b.types.length) return b.types.length - a.types.length;
    return b.points - a.points;
  });

  return results;
}

function solveFullHandMeldWin(rackTiles, allowRackJoker, timeBudgetMs = 40) {
  if (!rackTiles || rackTiles.length < 3) return null;
  const opt = new Int8Array(53);
  for (const t of rackTiles) {
    if (t.isJoker && !allowRackJoker) return null;
    opt[tileToType(t)]++;
  }

  const deadline = Date.now() + timeBudgetMs;
  const chosen = [];
  const allowDoubleJoker = allowRackJoker && opt[JOKER_TYPE] >= 2;

  function attachLeftoverJokersAndVerify(jLeft) {
    if (jLeft === 0) {
      const totalPts = chosen.reduce((acc, s) => acc + s.points, 0);
      return totalPts >= 30 ? chosen.map((s) => ({ ...s, types: [...s.types] })) : null;
    }
    const copy = chosen.map((s) => ({ ...s, types: [...s.types] }));
    const attached = attachRequiredJokersToMetas(copy, null, jLeft);
    if (attached !== jLeft) return null;
    const totalPts = copy.reduce((acc, s) => acc + s.points, 0);
    return totalPts >= 30 ? copy : null;
  }

  function dfs() {
    if (Date.now() > deadline) return null;

    let targetTp = -1;
    let bestCands = null;
    let minLen = Infinity;
    const allowSub = opt[JOKER_TYPE] > 0;

    for (let tp = 0; tp < 52; tp++) {
      if (opt[tp] <= 0) continue;
      const cands = generateSetsContainingType(tp, opt, allowSub, allowDoubleJoker);
      if (cands.length === 0) return null;
      if (cands.length < minLen) {
        minLen = cands.length;
        targetTp = tp;
        bestCands = cands;
        if (minLen === 1) break;
      }
    }

    if (targetTp === -1) {
      return attachLeftoverJokersAndVerify(opt[JOKER_TYPE]);
    }

    for (const s of bestCands) {
      let jNeed = 0;
      let ok = true;
      for (const tp of s.types) {
        if (tp === JOKER_TYPE) jNeed++;
        else if (opt[tp] <= 0) { ok = false; break; }
      }
      if (!ok || opt[JOKER_TYPE] < jNeed) continue;

      for (const tp of s.types) opt[tp]--;
      chosen.push(s);
      const res = dfs();
      chosen.pop();
      for (const tp of s.types) opt[tp]++;
      if (res) return res;
    }
    return null;
  }

  const winSets = dfs();
  if (!winSets) return null;

  const pools = Array.from({ length: 53 }, () => []);
  for (const t of rackTiles) pools[tileToType(t)].push(t);
  const concreteSets = [];
  let totalPoints = 0;
  let jokersUsed = 0;
  for (const s of winSets) {
    const tiles = [];
    for (const tp of s.types) {
      const obj = pools[tp].pop();
      if (!obj) return null;
      if (obj.isJoker) jokersUsed++;
      tiles.push(obj);
    }
    const check = validateSet(tiles);
    if (!check.valid) return null;
    totalPoints += check.points;
    concreteSets.push(tiles);
  }
  if (totalPoints < 30) return null;

  return { sets: concreteSets, points: totalPoints, tilesUsed: rackTiles.length, jokersUsed, isWin: true };
}

function solveExactWinRecombination(boardGroups, rackTiles, allowRackJoker, timeBudgetMs = 55) {
  if (!rackTiles || rackTiles.length === 0) return null;
  const rackJokerCount = rackTiles.filter((t) => t.isJoker).length;
  if (!allowRackJoker && rackJokerCount > 0) return null;

  const nonJokerRack = rackTiles.filter((t) => !t.isJoker);
  const hasRackJoker = allowRackJoker && rackJokerCount > 0;

  const activeIndices = new Set();
  if (nonJokerRack.length > 0 && boardGroups.length > 0) {
    const reachedNums = new Set(nonJokerRack.map((t) => t.num));
    const reachedByColor = Array.from({ length: 4 }, () => new Set());
    for (const t of nonJokerRack) reachedByColor[COLOR_ORDER[t.color]].add(t.num);

    const maxDist = hasRackJoker ? 2 : 1;
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < boardGroups.length; i++) {
        if (activeIndices.has(i)) continue;
        const g = boardGroups[i];
        let touches = g.tiles.some((t) => t.isJoker);
        if (!touches) {
          for (const t of g.tiles) {
            if (t.isJoker) { touches = true; break; }
            if (reachedNums.has(t.num)) { touches = true; break; }
            const cSet = reachedByColor[COLOR_ORDER[t.color]];
            for (let d = -maxDist; d <= maxDist; d++) {
              if (cSet.has(t.num + d)) { touches = true; break; }
            }
            if (touches) break;
          }
        }
        if (touches) {
          activeIndices.add(i);
          changed = true;
          for (const t of g.tiles) {
            if (t.isJoker) continue;
            reachedNums.add(t.num);
            reachedByColor[COLOR_ORDER[t.color]].add(t.num);
          }
        }
      }
    }
  }

  if (activeIndices.size > 16) {
    const rackNums = new Set(nonJokerRack.map((t) => t.num));
    const rackTypeSet = new Set(nonJokerRack.map((t) => tileToType(t)));
    const ranked = Array.from(activeIndices).map((idx) => {
      const g = boardGroups[idx];
      let rel = g.tiles.some((t) => t.isJoker) ? 70 : 0;
      if (g.tiles.length >= 4) rel += 20;
      for (const t of g.tiles) {
        if (t.isJoker) continue;
        if (rackNums.has(t.num)) rel += 16;
        const tp = tileToType(t);
        const base = Math.floor(tp / 13) * 13;
        const nIdx = tp % 13;
        if (nIdx > 0 && rackTypeSet.has(base + nIdx - 1)) rel += 24;
        if (nIdx < 12 && rackTypeSet.has(base + nIdx + 1)) rel += 24;
        if (rackTypeSet.has(tp)) rel += 12;
      }
      return { idx, rel };
    });
    ranked.sort((a, b) => b.rel - a.rel);
    activeIndices.clear();
    for (let i = 0; i < 16; i++) activeIndices.add(ranked[i].idx);
  }

  const activeGroups = [];
  const untouchedGroups = [];
  boardGroups.forEach((g, idx) => {
    if (activeIndices.has(idx)) activeGroups.push(g);
    else untouchedGroups.push(g);
  });

  const untouchedMetas = untouchedGroups.map((g) => getSetMetaFromTiles(g.tiles));
  if (untouchedMetas.some((m) => !m)) return null;

  const req = new Int8Array(53);
  for (const g of activeGroups) {
    for (const t of g.tiles) req[tileToType(t)]++;
  }
  for (const t of rackTiles) {
    req[tileToType(t)]++;
  }

  const deadline = Date.now() + timeBudgetMs;
  const chosen = [];
  let foundSolution = null;
  const allowDoubleJoker = req[JOKER_TYPE] >= 2;

  function dfs() {
    if (Date.now() > deadline) return false;

    let targetTp = -1;
    let bestCands = null;
    let minLen = Infinity;
    const allowSub = req[JOKER_TYPE] > 0;

    for (let tp = 0; tp < 52; tp++) {
      if (req[tp] <= 0) continue;
      const cands = generateSetsContainingType(tp, req, allowSub, allowDoubleJoker);
      if (cands.length === 0) return false;
      if (cands.length < minLen) {
        minLen = cands.length;
        targetTp = tp;
        bestCands = cands;
        if (minLen === 1) break;
      }
    }

    if (targetTp === -1) {
      let jLeft = req[JOKER_TYPE];
      const activeCopy = chosen.map((s) => ({ ...s, types: [...s.types] }));
      const untouchedCopy = untouchedMetas.map((m) => ({ ...m, types: [...m.types] }));
      const untouchedExt = untouchedCopy.map(() => ({ left: [], right: [] }));

      if (jLeft > 0) {
        const a1 = attachRequiredJokersToMetas(activeCopy, null, jLeft);
        jLeft -= a1;
        if (jLeft > 0) {
          const a2 = attachRequiredJokersToMetas(untouchedCopy, untouchedExt, jLeft);
          jLeft -= a2;
        }
        if (jLeft > 0) return false;
      }

      foundSolution = { activeSets: activeCopy, untouchedExt };
      return true;
    }

    for (const s of bestCands) {
      if (Date.now() > deadline) return false;
      let jNeed = 0;
      let ok = true;
      for (const tp of s.types) {
        if (tp === JOKER_TYPE) jNeed++;
        else if (req[tp] <= 0) { ok = false; break; }
      }
      if (!ok || req[JOKER_TYPE] < jNeed) continue;

      for (const tp of s.types) req[tp]--;
      chosen.push(s);
      if (dfs()) return true;
      chosen.pop();
      for (const tp of s.types) req[tp]++;
    }
    return false;
  }

  if (!dfs() || !foundSolution) return null;

  const activeBoardPools = Array.from({ length: 53 }, () => []);
  const rackPools = Array.from({ length: 53 }, () => []);
  for (const g of activeGroups) {
    for (const t of g.tiles) activeBoardPools[tileToType(t)].push(t);
  }
  for (const t of rackTiles) {
    rackPools[tileToType(t)].push(t);
  }

  const usedRackIds = new Set();
  function popForType(tp) {
    let obj = activeBoardPools[tp].pop();
    if (!obj) {
      obj = rackPools[tp].pop();
      if (!obj) return null;
      usedRackIds.add(obj.id);
    }
    return obj;
  }

  const concreteSets = [];
  for (const s of foundSolution.activeSets) {
    const tiles = [];
    for (const tp of s.types) {
      const obj = popForType(tp);
      if (!obj) return null;
      tiles.push(obj);
    }
    if (!validateSet(tiles).valid) return null;
    concreteSets.push(tiles);
  }

  for (let i = 0; i < untouchedGroups.length; i++) {
    const ext = foundSolution.untouchedExt[i];
    const leftTiles = [];
    for (const tp of ext.left) {
      const obj = popForType(tp);
      if (!obj) return null;
      leftTiles.push(obj);
    }
    const rightTiles = [];
    for (const tp of ext.right) {
      const obj = popForType(tp);
      if (!obj) return null;
      rightTiles.push(obj);
    }
    const finalTiles = [...leftTiles, ...untouchedGroups[i].tiles, ...rightTiles];
    if (!validateSet(finalTiles).valid) return null;
    concreteSets.push(finalTiles);
  }

  for (let i = 0; i < 53; i++) {
    if (activeBoardPools[i].length > 0) return null;
  }
  if (usedRackIds.size !== rackTiles.length) return null;

  const nextBoard = placeConcreteSetsPreservingBoard(boardGroups, concreteSets);
  if (!nextBoard) return null;
  if (!getBoardGroups(nextBoard).every((g) => g.valid)) return null;

  const usedPoints = rackTiles.reduce((acc, t) => acc + (t.isJoker ? 0 : t.num), 0);
  return {
    nextBoard,
    usedRackIds,
    usedCount: rackTiles.length,
    usedPoints,
    usedRackJokers: rackJokerCount,
    isWin: true,
    recombined: activeGroups.length > 0,
    score: 2000000 - rackJokerCount * 50,
  };
}

function solveInitialMeldInternal(rackTiles, allowRackJoker, timeBudgetMs = 55, options = {}) {
  const {
    minimizeTiles = true,
    allowJokerDump = false,
    allowFreeJokerDump = false,
    oppExposure = null,
    seenCounts = null,
    allowDoubleJoker = false,
  } = options;

  const opt = new Int8Array(53);
  for (const t of rackTiles) {
    if (!allowRackJoker && t.isJoker) continue;
    opt[tileToType(t)]++;
  }

  const candMap = new Map();
  for (let tp = 0; tp < 52; tp++) {
    if (opt[tp] === 0) continue;
    const sets = generateSetsContainingType(tp, opt, false, allowDoubleJoker);
    for (const s of sets) {
      const key = s.kind === 'run'
        ? `R:${s.colorIdx}:${s.start}:${s.types.join(',')}`
        : `G:${s.num}:${[...s.types].sort((a, b) => a - b).join(',')}`;
      if (!candMap.has(key)) candMap.set(key, s);
    }
  }

  const candidates = Array.from(candMap.values());
  candidates.sort((a, b) => {
    if (a.jokers !== b.jokers) return a.jokers - b.jokers;
    if (a.points !== b.points) return b.points - a.points;
    return b.types.length - a.types.length;
  });

  const deadline = Date.now() + timeBudgetMs;
  const totalRack = rackTiles.length;
  let best = null;
  let bestScore = -Infinity;
  const chosen = [];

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

  function calcExposureCost(setsList) {
    if (!oppExposure) return 0;
    let cost = 0;
    for (const s of setsList) {
      for (const tp of s.types) cost += oppExposure[tp];
    }
    return cost;
  }

  function dfs(idx, curPoints, curTiles, curJokers) {
    if (curPoints >= 30) {
      const isWin = curTiles === totalRack;
      const keepSynergy = calcRackKeepSynergy(opt, allowJokerDump);
      const setCountPenalty = isWin ? 0 : chosen.length * 50000;
      const tileTerm = isWin
        ? curTiles * 200
        : (minimizeTiles ? -curTiles * 140 : curTiles * 180 + curPoints * 12);
      const jokerTerm = allowJokerDump ? curJokers * 200 : -curJokers * 450;
      const jokerLockTerm = !isWin ? calcJokerLockQuality(chosen, seenCounts) : 0;
      const exposurePenalty = isWin ? 0 : calcExposureCost(chosen) * 14;
      const freeJokerPenalty = (!isWin && !allowFreeJokerDump) ? countFreeDetachableJokersInMetas(chosen) * 200000 : 0;
      const score = (isWin ? 10000000 : 0) - setCountPenalty - freeJokerPenalty + tileTerm + keepSynergy + jokerTerm + jokerLockTerm - exposurePenalty;
      if (score > bestScore) {
        bestScore = score;
        best = { sets: chosen.map((s) => s), points: curPoints, tilesUsed: curTiles, jokersUsed: curJokers, isWin };
      }
      if (isWin) return;
    }
    if (idx >= candidates.length || Date.now() > deadline) return;

    for (let i = idx; i < candidates.length; i++) {
      if (Date.now() > deadline) return;
      const s = candidates[i];
      if (!canUse(s)) continue;
      applySet(s, -1);
      chosen.push(s);
      dfs(i, curPoints + s.points, curTiles + s.types.length, curJokers + s.jokers);
      chosen.pop();
      applySet(s, 1);
      if (best && best.isWin && best.jokersUsed === 0) return;
    }
  }

  dfs(0, 0, 0, 0);
  if (!best) return null;

  const pools = Array.from({ length: 53 }, () => []);
  for (const t of rackTiles) pools[tileToType(t)].push(t);

  const concreteSets = [];
  for (const s of best.sets) {
    const tiles = [];
    for (const tp of s.types) {
      const obj = pools[tp].pop();
      if (!obj) return null;
      tiles.push(obj);
    }
    if (!validateSet(tiles).valid) return null;
    concreteSets.push(tiles);
  }

  return { sets: concreteSets, points: best.points, tilesUsed: best.tilesUsed, jokersUsed: best.jokersUsed, isWin: best.isWin };
}

function solvePureSetsOnOpt(
  remOpt,
  allowJoker,
  timeBudgetMs = 20,
  maxPureSets = Infinity,
  allowJokerDump = false,
  oppExposure = null,
  allowFreeJokerDump = false,
  damageControl = false,
  seenCounts = null
) {
  if (maxPureSets <= 0) {
    return { sets: [], count: 0, pts: 0, jokers: 0, score: 0 };
  }

  const opt = new Int8Array(remOpt);
  if (!allowJoker) opt[JOKER_TYPE] = 0;

  const candMap = new Map();
  for (let tp = 0; tp < 52; tp++) {
    if (opt[tp] === 0) continue;
    const sets = generateSetsContainingType(tp, opt, false, false);
    for (const s of sets) {
      if (!allowFreeJokerDump && isJokerFreelyDetachableInMeta(s)) continue;
      const key = s.kind === 'run'
        ? `R:${s.colorIdx}:${s.start}:${s.types.join(',')}`
        : `G:${s.num}:${[...s.types].sort((a, b) => a - b).join(',')}`;
      if (!candMap.has(key)) candMap.set(key, s);
    }
  }
  const candidates = Array.from(candMap.values());
  candidates.sort((a, b) => {
    if (a.jokers !== b.jokers) return a.jokers - b.jokers;
    if (damageControl && a.points !== b.points) return b.points - a.points;
    if (a.types.length !== b.types.length) return b.types.length - a.types.length;
    return b.points - a.points;
  });

  const deadline = Date.now() + timeBudgetMs;
  let totalAvail = 0;
  for (let i = 0; i < 53; i++) totalAvail += opt[i];

  let best = { sets: [], count: 0, pts: 0, jokers: 0, score: -Infinity };
  const chosen = [];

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

  const ptsWeight = damageControl ? 26 : 5;

  function dfs(idx, cnt, pts, jokers, expCost) {
    const jokerTerm = allowJokerDump ? jokers * 220 : -jokers * 220;
    const jokerLockTerm = !allowFreeJokerDump ? calcJokerLockQuality(chosen, seenCounts) : 0;
    const expPenalty = oppExposure && !allowFreeJokerDump ? expCost * 10 : 0;
    const score = cnt * 200 + pts * ptsWeight + calcRackKeepSynergy(opt, allowJokerDump) + jokerTerm + jokerLockTerm - expPenalty;
    if (cnt > 0 && score > best.score) {
      best = { sets: chosen.map((s) => s), count: cnt, pts, jokers, score };
    }
    if (chosen.length >= maxPureSets || cnt === totalAvail || idx >= candidates.length || Date.now() > deadline) return;

    for (let i = idx; i < candidates.length; i++) {
      if (Date.now() > deadline) return;
      const s = candidates[i];
      if (!canUse(s)) continue;
      let sExp = 0;
      if (oppExposure) {
        for (const tp of s.types) sExp += oppExposure[tp];
      }
      applySet(s, -1);
      chosen.push(s);
      dfs(i, cnt + s.types.length, pts + s.points, jokers + s.jokers, expCost + sExp);
      chosen.pop();
      applySet(s, 1);
    }
  }

  dfs(0, 0, 0, 0, 0);
  return best;
}

function extendMetaListWithRack(sets, remOpt, maxAdd = Infinity, allowJokerBridge = false, allowUnlockJoker = false) {
  let extraCount = 0;
  let extraPts = 0;
  const extensions = sets.map(() => ({ left: [], right: [] }));

  function wouldCreateFreeJoker(s, nextTypes, nextJokers) {
    if (allowUnlockJoker || !nextJokers) return false;
    if (isJokerFreelyDetachableInMeta(s)) return false;
    return isJokerFreelyDetachableInMeta({ ...s, types: nextTypes, jokers: nextJokers });
  }

  let extended = true;
  while (extended && extraCount < maxAdd) {
    extended = false;
    for (let i = 0; i < sets.length && extraCount < maxAdd; i++) {
      const s = sets[i];
      if (s.kind === 'group' && s.types.length === 3) {
        if (!allowUnlockJoker && s.jokers > 0) continue;
        const presentColors = new Set();
        for (const tp of s.types) {
          if (tp !== JOKER_TYPE) presentColors.add(Math.floor(tp / 13));
        }
        for (let c = 0; c < 4; c++) {
          if (presentColors.has(c)) continue;
          const tp = c * 13 + (s.num - 1);
          if (remOpt[tp] > 0) {
            remOpt[tp]--;
            s.types.push(tp);
            s.points += s.num;
            extensions[i].right.push(tp);
            extraCount++;
            extraPts += s.num;
            extended = true;
            break;
          }
        }
      } else if (s.kind === 'run' && s.types.length < 13) {
        if (s.start + s.len <= 13) {
          const rightTp = s.colorIdx * 13 + (s.start + s.len - 1);
          if (remOpt[rightTp] > 0 && !wouldCreateFreeJoker(s, [...s.types, rightTp], s.jokers)) {
            remOpt[rightTp]--;
            const nVal = s.start + s.len;
            s.len++;
            s.types.push(rightTp);
            s.points += nVal;
            extensions[i].right.push(rightTp);
            extraCount++;
            extraPts += nVal;
            extended = true;
            continue;
          }
        }
        if (s.start > 1) {
          const leftTp = s.colorIdx * 13 + (s.start - 2);
          if (remOpt[leftTp] > 0 && !wouldCreateFreeJoker(s, [leftTp, ...s.types], s.jokers)) {
            remOpt[leftTp]--;
            const nVal = s.start - 1;
            s.start = nVal;
            s.len++;
            s.types.unshift(leftTp);
            s.points += nVal;
            extensions[i].left.unshift(leftTp);
            extraCount++;
            extraPts += nVal;
            extended = true;
            continue;
          }
        }
        if (allowJokerBridge && remOpt[JOKER_TYPE] > 0 && extraCount + 2 <= maxAdd) {
          if (s.start + s.len + 1 <= 13) {
            const gapVal = s.start + s.len;
            const nextVal = gapVal + 1;
            const nextTp = s.colorIdx * 13 + (nextVal - 1);
            if (remOpt[nextTp] > 0 && !wouldCreateFreeJoker(s, [...s.types, JOKER_TYPE, nextTp], s.jokers + 1)) {
              remOpt[JOKER_TYPE]--;
              remOpt[nextTp]--;
              s.len += 2;
              s.types.push(JOKER_TYPE, nextTp);
              s.points += gapVal + nextVal;
              s.jokers++;
              extensions[i].right.push(JOKER_TYPE, nextTp);
              extraCount += 2;
              extraPts += gapVal + nextVal;
              extended = true;
              continue;
            }
          }
          if (s.start - 2 >= 1) {
            const gapVal = s.start - 1;
            const prevVal = gapVal - 1;
            const prevTp = s.colorIdx * 13 + (prevVal - 1);
            if (remOpt[prevTp] > 0 && !wouldCreateFreeJoker(s, [prevTp, JOKER_TYPE, ...s.types], s.jokers + 1)) {
              remOpt[JOKER_TYPE]--;
              remOpt[prevTp]--;
              s.start = prevVal;
              s.len += 2;
              s.types.unshift(prevTp, JOKER_TYPE);
              s.points += prevVal + gapVal;
              s.jokers++;
              extensions[i].left.unshift(prevTp, JOKER_TYPE);
              extraCount += 2;
              extraPts += prevVal + gapVal;
              extended = true;
              continue;
            }
          }
        }
      }
    }
  }

  return { extraCount, extraPts, extensions };
}

function attachRequiredJokersToMetas(sets, extensions, jNeed) {
  let attached = 0;
  for (let i = 0; i < sets.length && attached < jNeed; i++) {
    const s = sets[i];
    if (s.kind === 'group' && s.types.length < 4) {
      s.types.push(JOKER_TYPE);
      s.points += s.num;
      s.jokers++;
      if (extensions && extensions[i]) extensions[i].right.push(JOKER_TYPE);
      attached++;
    } else if (s.kind === 'run' && s.start + s.len <= 13) {
      const nVal = s.start + s.len;
      s.len++;
      s.types.push(JOKER_TYPE);
      s.points += nVal;
      s.jokers++;
      if (extensions && extensions[i]) extensions[i].right.push(JOKER_TYPE);
      attached++;
    } else if (s.kind === 'run' && s.start > 1) {
      const nVal = s.start - 1;
      s.start = nVal;
      s.len++;
      s.types.unshift(JOKER_TYPE);
      s.points += nVal;
      s.jokers++;
      if (extensions && extensions[i]) extensions[i].left.unshift(JOKER_TYPE);
      attached++;
    }
  }
  return attached;
}

function appendRackJokerIfWinningOrLastTurn(sets, extensions, remOpt, allowRackJoker, allowFreeJokerDump = false, maxAdd = Infinity) {
  if (!allowRackJoker || remOpt[JOKER_TYPE] <= 0 || maxAdd <= 0) return { count: 0, pts: 0, jokers: 0 };
  let remTotal = 0;
  for (let i = 0; i < 53; i++) remTotal += remOpt[i];
  if (!allowFreeJokerDump && remTotal !== remOpt[JOKER_TYPE]) return { count: 0, pts: 0, jokers: 0 };

  let count = 0;
  let pts = 0;
  let jokers = 0;
  for (let i = 0; i < sets.length && remOpt[JOKER_TYPE] > 0 && count < maxAdd; i++) {
    const s = sets[i];
    if (s.kind === 'group' && s.types.length < 4) {
      remOpt[JOKER_TYPE]--;
      s.types.push(JOKER_TYPE);
      s.points += s.num;
      s.jokers++;
      if (extensions && extensions[i]) extensions[i].right.push(JOKER_TYPE);
      count++;
      pts += s.num;
      jokers++;
    } else if (s.kind === 'run' && s.start + s.len <= 13) {
      remOpt[JOKER_TYPE]--;
      const nVal = s.start + s.len;
      s.len++;
      s.types.push(JOKER_TYPE);
      s.points += nVal;
      s.jokers++;
      if (extensions && extensions[i]) extensions[i].right.push(JOKER_TYPE);
      count++;
      pts += nVal;
      jokers++;
    } else if (s.kind === 'run' && s.start > 1) {
      remOpt[JOKER_TYPE]--;
      const nVal = s.start - 1;
      s.start = nVal;
      s.len++;
      s.types.unshift(JOKER_TYPE);
      s.points += nVal;
      s.jokers++;
      if (extensions && extensions[i]) extensions[i].left.unshift(JOKER_TYPE);
      count++;
      pts += nVal;
      jokers++;
    }
  }
  return { count, pts, jokers };
}

function solveFastBaseline(boardGroups, rackTiles, allowRackJoker, options = {}) {
  const {
    allowPureRackSets = true,
    maxUseCount = Infinity,
    maxPureSets = Infinity,
    allowJokerDump = false,
    allowFreeJokerDump = false,
    damageControl = false,
    oppExposure = null,
    seenCounts = null,
  } = options;
  const boardMetas = boardGroups.map((g) => getSetMetaFromTiles(g.tiles));
  if (boardMetas.some((m) => !m)) return null;

  const opt = new Int8Array(53);
  for (const t of rackTiles) {
    if (!allowRackJoker && t.isJoker) continue;
    opt[tileToType(t)]++;
  }

  let stolenBoardJokers = 0;
  let rackTilesSpentForSteal = 0;
  const swapHistory = new Map();

  // 보드 위 조커 회수 로직 (공짜 조커 무료 탈취 -> 직접 교체 -> 3장 런 밀어내기 탈취)
  for (let i = 0; i < boardMetas.length; i++) {
    const m = boardMetas[i];
    if (m.jokers !== 1) continue;
    const jIdx = m.types.indexOf(JOKER_TYPE);
    if (jIdx === -1) continue;

    if (m.kind === 'group' && m.types.length === 4) {
      const prevTypes = [...m.types];
      m.types.splice(jIdx, 1);
      m.points -= m.num;
      m.jokers = 0;
      opt[JOKER_TYPE]++;
      stolenBoardJokers++;
      swapHistory.set(i, { mode: 'freeDetach', jIdx, prevTypes, prevStart: m.start, prevLen: m.len, prevPts: m.points + m.num });
      continue;
    }
    if (m.kind === 'run' && m.types.length >= 4 && (jIdx === 0 || jIdx === m.types.length - 1)) {
      const prevTypes = [...m.types];
      const prevStart = m.start;
      const prevLen = m.len;
      const prevPts = m.points;
      if (jIdx === 0) {
        m.types.shift();
        m.points -= m.start;
        m.start++;
      } else {
        m.types.pop();
        m.points -= (m.start + m.len - 1);
      }
      m.len--;
      m.jokers = 0;
      opt[JOKER_TYPE]++;
      stolenBoardJokers++;
      swapHistory.set(i, { mode: 'freeDetach', jIdx, prevTypes, prevStart, prevLen, prevPts });
      continue;
    }

    if (rackTilesSpentForSteal >= maxUseCount) continue;

    if (m.kind === 'run') {
      const neededVal = m.start + jIdx;
      const neededTp = m.colorIdx * 13 + (neededVal - 1);
      if (opt[neededTp] > 0) {
        const prevTypes = [...m.types];
        opt[neededTp]--;
        opt[JOKER_TYPE]++;
        m.types[jIdx] = neededTp;
        m.jokers = 0;
        stolenBoardJokers++;
        rackTilesSpentForSteal++;
        swapHistory.set(i, { mode: 'replace', jIdx, neededTp, prevTypes, prevStart: m.start, prevLen: m.len, prevPts: m.points });
        continue;
      }
      if (m.types.length === 3) {
        if (jIdx === 2 && m.start > 1) {
          const shiftTp = m.colorIdx * 13 + (m.start - 2);
          if (opt[shiftTp] > 0) {
            const prevTypes = [...m.types];
            const prevStart = m.start;
            const prevPts = m.points;
            opt[shiftTp]--;
            opt[JOKER_TYPE]++;
            m.types = [shiftTp, m.types[0], m.types[1]];
            m.start = prevStart - 1;
            m.points = prevStart - 1 + prevStart + (prevStart + 1);
            m.jokers = 0;
            stolenBoardJokers++;
            rackTilesSpentForSteal++;
            swapHistory.set(i, { mode: 'shiftLeft', jIdx: 2, neededTp: shiftTp, prevTypes, prevStart, prevLen: 3, prevPts });
            continue;
          }
        }
        if (jIdx === 0 && m.start + 3 <= 13) {
          const shiftTp = m.colorIdx * 13 + (m.start + 2);
          if (opt[shiftTp] > 0) {
            const prevTypes = [...m.types];
            const prevStart = m.start;
            const prevPts = m.points;
            opt[shiftTp]--;
            opt[JOKER_TYPE]++;
            m.types = [m.types[1], m.types[2], shiftTp];
            m.start = prevStart + 1;
            m.points = (prevStart + 1) + (prevStart + 2) + (prevStart + 3);
            m.jokers = 0;
            stolenBoardJokers++;
            rackTilesSpentForSteal++;
            swapHistory.set(i, { mode: 'shiftRight', jIdx: 0, neededTp: shiftTp, prevTypes, prevStart, prevLen: 3, prevPts });
            continue;
          }
        }
      }
    } else if (m.kind === 'group' && m.types.length === 3) {
      const presentColors = new Set();
      for (const tp of m.types) {
        if (tp !== JOKER_TYPE) presentColors.add(Math.floor(tp / 13));
      }
      for (let c = 0; c < 4; c++) {
        if (presentColors.has(c)) continue;
        const neededTp = c * 13 + (m.num - 1);
        if (opt[neededTp] > 0) {
          const prevTypes = [...m.types];
          opt[neededTp]--;
          opt[JOKER_TYPE]++;
          m.types[jIdx] = neededTp;
          m.jokers = 0;
          stolenBoardJokers++;
          rackTilesSpentForSteal++;
          swapHistory.set(i, { mode: 'replace', jIdx, neededTp, prevTypes, prevStart: m.start, prevLen: m.len, prevPts: m.points });
          break;
        }
      }
    }
  }

  function runBaselinePass(curOpt, curBoardMetas, curStolenJokers, curRackSpentForSteal) {
    const tmpOpt = new Int8Array(curOpt);
    const workingMetas = curBoardMetas.map((m) => ({ ...m, types: [...m.types] }));
    const maxExtLimit = maxUseCount < Infinity ? Math.max(0, maxUseCount - curRackSpentForSteal) : Infinity;
    const extRes = extendMetaListWithRack(workingMetas, tmpOpt, maxExtLimit, false, allowFreeJokerDump);
    const needPureForStolenJoker = curStolenJokers > 0;
    const pureRes = (allowPureRackSets || needPureForStolenJoker)
      ? solvePureSetsOnOpt(
          tmpOpt,
          curStolenJokers > 0 || allowRackJoker,
          18,
          maxPureSets,
          allowJokerDump,
          oppExposure,
          allowFreeJokerDump,
          damageControl,
          seenCounts
        )
      : { sets: [], count: 0, pts: 0, jokers: 0, score: 0 };
    for (const s of pureRes.sets) {
      for (const tp of s.types) tmpOpt[tp]--;
    }

    if ((allowRackJoker || curStolenJokers > 0) && tmpOpt[JOKER_TYPE] > 0) {
      const usedSoFar = curRackSpentForSteal + extRes.extraCount + Math.max(0, pureRes.count - Math.min(curStolenJokers, pureRes.jokers));
      const remBudget = maxUseCount < Infinity ? Math.max(0, maxUseCount - usedSoFar) : Infinity;
      const bridgeRes = extendMetaListWithRack(workingMetas, tmpOpt, remBudget, true, allowFreeJokerDump);
      for (let i = 0; i < workingMetas.length; i++) {
        if (bridgeRes.extensions[i].left.length > 0) {
          extRes.extensions[i].left = [...bridgeRes.extensions[i].left, ...extRes.extensions[i].left];
        }
        if (bridgeRes.extensions[i].right.length > 0) {
          extRes.extensions[i].right = [...extRes.extensions[i].right, ...bridgeRes.extensions[i].right];
        }
      }
      extRes.extraCount += bridgeRes.extraCount;
      extRes.extraPts += bridgeRes.extraPts;
    }

    const usedBeforeFinalJoker = curRackSpentForSteal + extRes.extraCount + pureRes.count;
    const remJokerBudget = maxUseCount < Infinity ? Math.max(0, maxUseCount - usedBeforeFinalJoker) : Infinity;
    appendRackJokerIfWinningOrLastTurn(workingMetas, extRes.extensions, tmpOpt, allowRackJoker, allowFreeJokerDump, remJokerBudget);

    return { tmpOpt, workingMetas, extRes, pureRes };
  }

  let pass = runBaselinePass(opt, boardMetas, stolenBoardJokers, rackTilesSpentForSteal);
  const rackJokersTotal = allowRackJoker ? rackTiles.filter((t) => t.isJoker).length : 0;

  if (stolenBoardJokers > 0 && pass.tmpOpt[JOKER_TYPE] > rackJokersTotal) {
    for (const [idx, sw] of swapHistory.entries()) {
      boardMetas[idx].types = sw.prevTypes;
      boardMetas[idx].start = sw.prevStart;
      boardMetas[idx].len = sw.prevLen;
      boardMetas[idx].points = sw.prevPts;
      boardMetas[idx].jokers = 1;
      if (sw.mode !== 'freeDetach') opt[sw.neededTp]++;
      opt[JOKER_TYPE]--;
    }
    swapHistory.clear();
    stolenBoardJokers = 0;
    rackTilesSpentForSteal = 0;
    pass = runBaselinePass(opt, boardMetas, 0, 0);
  }

  const { tmpOpt, workingMetas, extRes, pureRes } = pass;

  const origRackCounts = new Int8Array(53);
  for (const t of rackTiles) {
    if (!allowRackJoker && t.isJoker) continue;
    origRackCounts[tileToType(t)]++;
  }
  let usedRackCount = 0;
  let usedRackPts = 0;
  for (let tp = 0; tp < 52; tp++) {
    const diff = origRackCounts[tp] - tmpOpt[tp];
    if (diff > 0) {
      usedRackCount += diff;
      usedRackPts += diff * ((tp % 13) + 1);
    }
  }
  const usedRackJokers = Math.max(0, origRackCounts[JOKER_TYPE] - tmpOpt[JOKER_TYPE]);
  usedRackCount += usedRackJokers;

  if (usedRackCount <= 0) return null;
  if (usedRackCount < rackTiles.length && usedRackCount > maxUseCount) return null;

  const rackPools = Array.from({ length: 53 }, () => []);
  for (const t of rackTiles) {
    if (!allowRackJoker && t.isJoker) continue;
    rackPools[tileToType(t)].push(t);
  }

  const freedBoardJokerTiles = [];
  const usedRackIds = new Set();

  const modifiedBoardGroups = [];
  for (let i = 0; i < boardGroups.length; i++) {
    let origTiles = [...boardGroups[i].tiles];
    if (swapHistory.has(i)) {
      const sw = swapHistory.get(i);
      if (sw.mode === 'freeDetach') {
        freedBoardJokerTiles.push(origTiles[sw.jIdx]);
        origTiles.splice(sw.jIdx, 1);
      } else if (sw.mode === 'replace') {
        freedBoardJokerTiles.push(origTiles[sw.jIdx]);
        const repTile = rackPools[sw.neededTp].pop();
        if (!repTile) return null;
        usedRackIds.add(repTile.id);
        origTiles[sw.jIdx] = repTile;
      } else if (sw.mode === 'shiftLeft') {
        freedBoardJokerTiles.push(origTiles[2]);
        const repTile = rackPools[sw.neededTp].pop();
        if (!repTile) return null;
        usedRackIds.add(repTile.id);
        origTiles = [repTile, origTiles[0], origTiles[1]];
      } else if (sw.mode === 'shiftRight') {
        freedBoardJokerTiles.push(origTiles[0]);
        const repTile = rackPools[sw.neededTp].pop();
        if (!repTile) return null;
        usedRackIds.add(repTile.id);
        origTiles = [origTiles[1], origTiles[2], repTile];
      }
    }
    modifiedBoardGroups.push(origTiles);
  }

  function popExtensionOrPureTile(tp) {
    if (tp === JOKER_TYPE && freedBoardJokerTiles.length > 0) {
      return freedBoardJokerTiles.pop();
    }
    const obj = rackPools[tp].pop();
    if (!obj) return null;
    usedRackIds.add(obj.id);
    return obj;
  }

  const concreteSets = [];
  for (let i = 0; i < modifiedBoardGroups.length; i++) {
    const ext = extRes.extensions[i];
    const leftTiles = [];
    for (const tp of ext.left) {
      const obj = popExtensionOrPureTile(tp);
      if (!obj) return null;
      leftTiles.push(obj);
    }
    const rightTiles = [];
    for (const tp of ext.right) {
      const obj = popExtensionOrPureTile(tp);
      if (!obj) return null;
      rightTiles.push(obj);
    }
    const finalTiles = [...leftTiles, ...modifiedBoardGroups[i], ...rightTiles];
    if (!validateSet(finalTiles).valid) return null;
    concreteSets.push(finalTiles);
  }

  for (const s of pureRes.sets) {
    const tiles = [];
    for (const tp of s.types) {
      const obj = popExtensionOrPureTile(tp);
      if (!obj) return null;
      tiles.push(obj);
    }
    if (!validateSet(tiles).valid) return null;
    concreteSets.push(tiles);
  }

  if (freedBoardJokerTiles.length > 0) return null;
  if (usedRackIds.size === 0) return null;

  const isWin = usedRackIds.size === rackTiles.length;
  if (!isWin && usedRackIds.size > maxUseCount) return null;

  const nextBoard = placeConcreteSetsPreservingBoard(boardGroups, concreteSets);
  if (!nextBoard) return null;
  if (!getBoardGroups(nextBoard).every((g) => g.valid)) return null;

  const keepSynergy = calcRackKeepSynergy(tmpOpt, allowJokerDump);
  const jokerTerm = allowJokerDump ? usedRackJokers * 320 : -usedRackJokers * 450;
  const jokerLockTerm = !isWin ? calcJokerLockQuality([...workingMetas, ...pureRes.sets], seenCounts) : 0;
  const ptsWeight = damageControl ? 28 : 5;
  const score = (isWin ? 1000000 : 0) + usedRackIds.size * 200 + usedRackPts * ptsWeight + keepSynergy + jokerTerm + jokerLockTerm;

  return {
    nextBoard,
    usedRackIds,
    usedCount: usedRackIds.size,
    usedPoints: usedRackPts,
    usedRackJokers,
    isWin,
    recombined: stolenBoardJokers > 0,
    score,
  };
}

function solveRecombinationScope(boardGroups, rackTiles, allowRackJoker, maxActiveGroups, timeBudgetMs, options = {}) {
  const {
    allowPureRackSets = true,
    maxUseCount = Infinity,
    maxPureSets = Infinity,
    allowJokerDump = false,
    allowFreeJokerDump = false,
    damageControl = false,
    oppExposure = null,
    seenCounts = null,
  } = options;
  const rackColors = new Set(rackTiles.filter((t) => !t.isJoker).map((t) => t.color));
  const rackNums = new Set(rackTiles.filter((t) => !t.isJoker).map((t) => t.num));
  const rackTypeSet = new Set(rackTiles.filter((t) => !t.isJoker).map((t) => tileToType(t)));
  const hasRackJoker = allowRackJoker && rackTiles.some((t) => t.isJoker);

  const scoredGroups = boardGroups.map((g, idx) => {
    let relevance = 0;
    if (g.tiles.some((t) => t.isJoker)) relevance += 70;
    if (g.tiles.length >= 4) relevance += 22;
    for (const t of g.tiles) {
      if (t.isJoker) continue;
      if (rackNums.has(t.num)) relevance += 14;
      if (rackColors.has(t.color)) relevance += 4;
      const tp = tileToType(t);
      const colorBase = Math.floor(tp / 13) * 13;
      const idxInColor = tp % 13;
      if (idxInColor > 0 && rackTypeSet.has(colorBase + idxInColor - 1)) relevance += 22;
      if (idxInColor < 12 && rackTypeSet.has(colorBase + idxInColor + 1)) relevance += 22;
      if (rackTypeSet.has(tp)) relevance += 10;
    }
    if (hasRackJoker) relevance += 5;
    return { g, idx, relevance };
  });

  scoredGroups.sort((a, b) => b.relevance - a.relevance);
  const activeSet = new Set();
  for (const item of scoredGroups) {
    if ((item.relevance > 0 || maxActiveGroups >= boardGroups.length) && activeSet.size < maxActiveGroups) {
      activeSet.add(item.idx);
    }
  }
  if (activeSet.size === 0) return null;

  const activeGroups = [];
  const untouchedGroups = [];
  boardGroups.forEach((g, idx) => {
    if (activeSet.has(idx)) activeGroups.push(g);
    else untouchedGroups.push(g);
  });

  const untouchedMetas = untouchedGroups.map((g) => getSetMetaFromTiles(g.tiles));
  if (untouchedMetas.some((m) => !m)) return null;
  const activeBoardTiles = activeGroups.flatMap((g) => g.tiles);
  const initialFreeJokers = boardGroups.filter((g) => isJokerFreelyDetachableInSet(g.tiles)).length;

  const req = new Int8Array(53);
  const opt = new Int8Array(53);
  const avail = new Int8Array(53);

  for (const t of activeBoardTiles) {
    const tp = tileToType(t);
    req[tp]++;
    avail[tp]++;
  }
  for (const t of rackTiles) {
    if (!allowRackJoker && t.isJoker) continue;
    const tp = tileToType(t);
    opt[tp]++;
    avail[tp]++;
  }

  const totalRack = rackTiles.length;
  const deadline = Date.now() + timeBudgetMs;
  let best = null;
  let bestScore = -Infinity;
  const currentSets = [];

  function canUseSet(s) {
    let jNeed = 0;
    for (const tp of s.types) {
      if (tp === JOKER_TYPE) jNeed++;
      else if (avail[tp] <= 0) return false;
    }
    return avail[JOKER_TYPE] >= jNeed;
  }

  const ptsWeight = damageControl ? 28 : 5;

  function evaluateSolution(usedRackCount, usedRackPts, usedRackJokers, reqJokersLeft) {
    if (usedRackCount > maxUseCount && usedRackCount < totalRack) return;

    const remOpt = new Int8Array(opt);
    const activeCopy = currentSets.map((s) => ({ ...s, types: [...s.types] }));
    const remainBudget1 = maxUseCount < Infinity ? Math.max(0, maxUseCount - usedRackCount) : Infinity;
    const activeExt = extendMetaListWithRack(activeCopy, remOpt, remainBudget1, false, allowFreeJokerDump);

    const untouchedCopy = untouchedMetas.map((m) => ({ ...m, types: [...m.types] }));
    const remainBudget2 = maxUseCount < Infinity ? Math.max(0, remainBudget1 - activeExt.extraCount) : Infinity;
    const untouchedExt = extendMetaListWithRack(untouchedCopy, remOpt, remainBudget2, false, allowFreeJokerDump);

    const usedSoFar = usedRackCount + activeExt.extraCount + untouchedExt.extraCount;
    const canTryPure = (allowPureRackSets || reqJokersLeft > 0) && (maxUseCount === Infinity || usedSoFar < maxUseCount);

    let pureRes = { sets: [], count: 0, pts: 0, jokers: 0, score: 0 };
    if (canTryPure) {
      const pureOpt = new Int8Array(remOpt);
      if (!allowRackJoker) pureOpt[JOKER_TYPE] = 0;
      pureOpt[JOKER_TYPE] += reqJokersLeft;
      pureRes = solvePureSetsOnOpt(
        pureOpt,
        pureOpt[JOKER_TYPE] > 0,
        14,
        maxPureSets,
        allowJokerDump,
        oppExposure,
        allowFreeJokerDump,
        damageControl,
        seenCounts
      );
    }

    let boardJokersUsedInPure = Math.min(reqJokersLeft, pureRes.jokers);
    let rackJokersUsedInPure = pureRes.jokers - boardJokersUsedInPure;
    let pureRackTilesCount = pureRes.count - boardJokersUsedInPure;

    if (pureRes.count > 0 && usedSoFar + pureRackTilesCount > maxUseCount && usedSoFar + pureRackTilesCount < totalRack) {
      pureRes = { sets: [], count: 0, pts: 0, jokers: 0, score: 0 };
      boardJokersUsedInPure = 0;
      rackJokersUsedInPure = 0;
      pureRackTilesCount = 0;
    } else {
      for (const s of pureRes.sets) {
        for (const tp of s.types) {
          if (tp !== JOKER_TYPE) remOpt[tp]--;
        }
      }
      remOpt[JOKER_TYPE] -= rackJokersUsedInPure;
    }

    let leftoverBoardJokers = reqJokersLeft - boardJokersUsedInPure;
    if (leftoverBoardJokers > 0) {
      const attachedActive = attachRequiredJokersToMetas(activeCopy, activeExt.extensions, leftoverBoardJokers);
      leftoverBoardJokers -= attachedActive;
      if (leftoverBoardJokers > 0) {
        const attachedUntouched = attachRequiredJokersToMetas(untouchedCopy, untouchedExt.extensions, leftoverBoardJokers);
        leftoverBoardJokers -= attachedUntouched;
      }
      if (leftoverBoardJokers > 0) return;
    }

    let bridgeCount = 0;
    let bridgePts = 0;
    let bridgeJokers = 0;
    if (allowRackJoker && remOpt[JOKER_TYPE] > 0) {
      const budget3 = maxUseCount < Infinity ? Math.max(0, maxUseCount - (usedSoFar + pureRackTilesCount)) : Infinity;
      const b1 = extendMetaListWithRack(activeCopy, remOpt, budget3, true, allowFreeJokerDump);
      for (let i = 0; i < activeCopy.length; i++) {
        if (b1.extensions[i].left.length > 0) activeExt.extensions[i].left = [...b1.extensions[i].left, ...activeExt.extensions[i].left];
        if (b1.extensions[i].right.length > 0) activeExt.extensions[i].right = [...activeExt.extensions[i].right, ...b1.extensions[i].right];
      }
      bridgeCount += b1.extraCount;
      bridgePts += b1.extraPts;

      const budget4 = maxUseCount < Infinity ? Math.max(0, budget3 - b1.extraCount) : Infinity;
      const b2 = extendMetaListWithRack(untouchedCopy, remOpt, budget4, true, allowFreeJokerDump);
      for (let i = 0; i < untouchedCopy.length; i++) {
        if (b2.extensions[i].left.length > 0) untouchedExt.extensions[i].left = [...b2.extensions[i].left, ...untouchedExt.extensions[i].left];
        if (b2.extensions[i].right.length > 0) untouchedExt.extensions[i].right = [...untouchedExt.extensions[i].right, ...b2.extensions[i].right];
      }
      bridgeCount += b2.extraCount;
      bridgePts += b2.extraPts;
      bridgeJokers = Math.max(0, (opt[JOKER_TYPE] - usedRackJokers - rackJokersUsedInPure) - remOpt[JOKER_TYPE]);
    }

    const usedSoFar2 = usedSoFar + pureRackTilesCount + bridgeCount;
    const remJBudget = maxUseCount < Infinity ? Math.max(0, maxUseCount - usedSoFar2) : Infinity;
    const jWinActive = appendRackJokerIfWinningOrLastTurn(activeCopy, activeExt.extensions, remOpt, allowRackJoker, allowFreeJokerDump, remJBudget);
    const jWinUntouched = appendRackJokerIfWinningOrLastTurn(untouchedCopy, untouchedExt.extensions, remOpt, allowRackJoker, allowFreeJokerDump, Math.max(0, remJBudget - jWinActive.count));

    const totalUsed = usedSoFar2 + jWinActive.count + jWinUntouched.count;
    if (totalUsed <= 0) return;

    const isWin = totalUsed === totalRack;
    if (!isWin && totalUsed > maxUseCount) return;

    let pureRackPts = 0;
    for (const s of pureRes.sets) {
      for (const tp of s.types) {
        if (tp !== JOKER_TYPE) pureRackPts += (tp % 13) + 1;
      }
    }

    const totalPts = usedRackPts + activeExt.extraPts + untouchedExt.extraPts + pureRackPts + bridgePts + jWinActive.pts + jWinUntouched.pts;
    const totalRackJokers = usedRackJokers + rackJokersUsedInPure + bridgeJokers + jWinActive.jokers + jWinUntouched.jokers;
    const keepSynergy = calcRackKeepSynergy(remOpt, allowJokerDump);
    const jokerTerm = allowJokerDump ? totalRackJokers * 320 : -totalRackJokers * 450;

    const allMetas = [...activeCopy, ...untouchedCopy, ...pureRes.sets];
    const nextFreeJokers = countFreeDetachableJokersInMetas(allMetas);
    const freeJokerPenalty = (!isWin && !allowFreeJokerDump)
      ? Math.max(0, nextFreeJokers - initialFreeJokers) * 200000
      : 0;
    const jokerLockTerm = !isWin ? calcJokerLockQuality(allMetas, seenCounts) : 0;
    const score = (isWin ? 1000000 : 0) + totalUsed * 200 + totalPts * ptsWeight + keepSynergy + jokerTerm + jokerLockTerm - freeJokerPenalty;

    if (score > bestScore) {
      bestScore = score;
      best = {
        activeSets: activeCopy,
        untouchedExtensions: untouchedExt.extensions,
        pureSets: pureRes.sets,
        rackTilesUsed: totalUsed,
        usedPoints: totalPts,
        usedRackJokers: totalRackJokers,
        isWin,
        score,
      };
    }
  }

  const allowJokerSub = avail[JOKER_TYPE] > 0;

  function dfs(usedRackCount, usedRackPts, usedRackJokers) {
    if (Date.now() > deadline) return;
    if (best && best.isWin && best.usedRackJokers === 0) return;

    let targetType = -1;
    let bestCands = null;
    let minCandCount = Infinity;

    for (let tp = 0; tp < 52; tp++) {
      if (req[tp] <= 0) continue;
      const cands = generateSetsContainingType(tp, avail, allowJokerSub, false);
      if (cands.length === 0) return;
      if (cands.length < minCandCount) {
        minCandCount = cands.length;
        targetType = tp;
        bestCands = cands;
        if (minCandCount === 1) break;
      }
    }

    if (targetType === -1) {
      evaluateSolution(usedRackCount, usedRackPts, usedRackJokers, req[JOKER_TYPE]);
      return;
    }

    for (const s of bestCands) {
      if (Date.now() > deadline) return;
      if (!canUseSet(s)) continue;

      const deltaReq = [];
      const deltaOpt = [];
      let addRackCnt = 0;
      let addRackPts = 0;
      let addRackJokers = 0;

      for (const tp of s.types) {
        avail[tp]--;
        if (req[tp] > 0) {
          req[tp]--;
          deltaReq.push(tp);
        } else {
          opt[tp]--;
          deltaOpt.push(tp);
          addRackCnt++;
          if (tp === JOKER_TYPE) addRackJokers++;
          else addRackPts += (tp % 13) + 1;
        }
      }

      currentSets.push(s);
      dfs(usedRackCount + addRackCnt, usedRackPts + addRackPts, usedRackJokers + addRackJokers);
      currentSets.pop();

      for (const tp of deltaReq) { req[tp]++; avail[tp]++; }
      for (const tp of deltaOpt) { opt[tp]++; avail[tp]++; }

      if (best && best.isWin && best.usedRackJokers === 0) return;
    }
  }

  dfs(0, 0, 0);
  if (!best) return null;

  const activeBoardPools = Array.from({ length: 53 }, () => []);
  const rackPools = Array.from({ length: 53 }, () => []);
  for (const g of activeGroups) {
    for (const t of g.tiles) activeBoardPools[tileToType(t)].push(t);
  }
  for (const t of rackTiles) {
    if (!allowRackJoker && t.isJoker) continue;
    rackPools[tileToType(t)].push(t);
  }

  const usedRackIds = new Set();
  function popForType(tp) {
    let obj = activeBoardPools[tp].pop();
    if (!obj) {
      obj = rackPools[tp].pop();
      if (!obj) return null;
      usedRackIds.add(obj.id);
    }
    return obj;
  }

  const concreteSets = [];
  for (const s of [...best.activeSets, ...best.pureSets]) {
    const tiles = [];
    for (const tp of s.types) {
      const obj = popForType(tp);
      if (!obj) return null;
      tiles.push(obj);
    }
    if (!validateSet(tiles).valid) return null;
    concreteSets.push(tiles);
  }

  for (let i = 0; i < untouchedGroups.length; i++) {
    const ext = best.untouchedExtensions[i];
    const leftTiles = [];
    for (const tp of ext.left) {
      const obj = popForType(tp);
      if (!obj) return null;
      leftTiles.push(obj);
    }
    const rightTiles = [];
    for (const tp of ext.right) {
      const obj = popForType(tp);
      if (!obj) return null;
      rightTiles.push(obj);
    }
    const finalTiles = [...leftTiles, ...untouchedGroups[i].tiles, ...rightTiles];
    if (!validateSet(finalTiles).valid) return null;
    concreteSets.push(finalTiles);
  }

  for (let i = 0; i < 53; i++) {
    if (activeBoardPools[i].length > 0) return null;
  }

  if (usedRackIds.size === 0) return null;
  if (!best.isWin && usedRackIds.size > maxUseCount) return null;

  const nextBoard = placeConcreteSetsPreservingBoard(boardGroups, concreteSets);
  if (!nextBoard) return null;
  if (!getBoardGroups(nextBoard).every((g) => g.valid)) return null;

  return {
    nextBoard,
    usedRackIds,
    usedCount: usedRackIds.size,
    usedPoints: best.usedPoints,
    usedRackJokers: best.usedRackJokers,
    isWin: best.isWin,
    recombined: true,
    score: best.score,
  };
}

function solveRecombinationPro(boardGroups, rackTiles, allowRackJoker, options = {}) {
  const { computeDeadline = Date.now() + 120 } = options;
  const candidates = [];

  const fast = solveFastBaseline(boardGroups, rackTiles, allowRackJoker, options);
  if (fast) candidates.push(fast);

  const rem1 = computeDeadline - Date.now();
  if (boardGroups.length > 0 && rem1 > 12 && !(fast && fast.isWin && fast.usedRackJokers === 0)) {
    const scope6 = solveRecombinationScope(boardGroups, rackTiles, allowRackJoker, 6, Math.min(40, rem1), options);
    if (scope6) candidates.push(scope6);

    const best1 = candidates.reduce((acc, c) => (!acc || c.score > acc.score ? c : acc), null);
    const rem2 = computeDeadline - Date.now();
    if (boardGroups.length > 6 && rem2 > 18 && !(best1 && best1.isWin && best1.usedRackJokers === 0)) {
      const scope11 = solveRecombinationScope(boardGroups, rackTiles, allowRackJoker, 11, Math.min(55, rem2), options);
      if (scope11) candidates.push(scope11);
    }
  }

  if (candidates.length === 0) return null;

  const maxAllowedExtractable = typeof options.curExtractableJokers === 'number' ? options.curExtractableJokers : Infinity;
  const filtered = options.allowFreeJokerDump
    ? candidates
    : candidates.filter((c) => c.isWin || countExtractableBoardJokers(c.nextBoard, 14) <= maxAllowedExtractable);

  if (filtered.length === 0) return null;
  filtered.sort((a, b) => b.score - a.score);
  return filtered[0];
}

// ==================== HUMAN-LIKE SET-BY-SET ANIMATION ENGINE ====================
function buildAnimatedMoveSteps(startBoard, targetBoard, usedRackIds) {
  eliminateRedundantIdSwaps(startBoard, targetBoard);

  const simBoard = cloneBoard(startBoard);
  const actions = [];

  const curPosById = new Map();
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const t = simBoard[r][c];
      if (t) curPosById.set(t.id, { r, c, tile: t });
    }
  }

  const targetPosById = new Map();
  const targetGroups = getBoardGroups(targetBoard);
  for (const tg of targetGroups) {
    for (let i = 0; i < tg.tiles.length; i++) {
      targetPosById.set(tg.tiles[i].id, { r: tg.row, c: tg.startCol + i, tile: tg.tiles[i], group: tg });
    }
  }

  function getCurrentlyBrokenBoardTileIds() {
    const broken = new Set();
    for (const g of getBoardGroups(simBoard)) {
      if (!g.valid) {
        for (const t of g.tiles) broken.add(t.id);
      }
    }
    return broken;
  }

  function findCleanParkingCell(avoidRow, avoidCol, avoidCellsSet) {
    let best = null;
    let bestScore = Infinity;
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        if (simBoard[r][c]) continue;
        if (avoidCellsSet.has(`${r},${c}`)) continue;
        const rowDiff = Math.abs(r - avoidRow);
        const colDiff = Math.abs(c - avoidCol);
        const rowPen = rowDiff === 1 ? 0 : rowDiff === 0 ? 18 : rowDiff * 14;
        const neighborTilePen = (c > 0 && simBoard[r][c - 1] ? 6 : 0) + (c + 1 < GRID_COLS && simBoard[r][c + 1] ? 6 : 0);
        const score = rowPen + colDiff * 2.5 + neighborTilePen;
        if (score < bestScore) {
          bestScore = score;
          best = { r, c };
        }
      }
    }
    if (best) return best;
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        if (!simBoard[r][c]) return { r, c };
      }
    }
    return null;
  }

  function doMoveBoardTile(tile, toR, toC) {
    const cur = curPosById.get(tile.id);
    if (!cur || (cur.r === toR && cur.c === toC)) return false;
    simBoard[cur.r][cur.c] = null;
    simBoard[toR][toC] = cur.tile;
    curPosById.set(tile.id, { r: toR, c: toC, tile: cur.tile });
    actions.push({ type: 'moveBoard', tile: cur.tile, fromR: cur.r, fromC: cur.c, toR, toC });
    return true;
  }

  function doPlaceRackTile(tile, toR, toC) {
    simBoard[toR][toC] = tile;
    curPosById.set(tile.id, { r: toR, c: toC, tile });
    actions.push({ type: 'placeRack', tile, toR, toC });
  }

  function isGroupComplete(tg) {
    for (let i = 0; i < tg.tiles.length; i++) {
      const cell = simBoard[tg.row][tg.startCol + i];
      if (!cell || cell.id !== tg.tiles[i].id) return false;
    }
    return true;
  }

  const remainingGroups = targetGroups.filter((tg) => !isGroupComplete(tg));

  while (remainingGroups.length > 0) {
    const brokenIds = getCurrentlyBrokenBoardTileIds();
    const unfinishedCellsByGroup = new Map();
    for (const g of remainingGroups) {
      const set = new Set();
      for (let i = 0; i < g.tiles.length; i++) set.add(`${g.row},${g.startCol + i}`);
      unfinishedCellsByGroup.set(g, set);
    }

    let bestIdx = 0;
    let bestPriority = Infinity;

    for (let idx = 0; idx < remainingGroups.length; idx++) {
      const tg = remainingGroups[idx];
      const tgTileIds = new Set(tg.tiles.map((t) => t.id));
      let blockers = 0;
      let fixesBroken = 0;
      for (let i = 0; i < tg.tiles.length; i++) {
        const occ = simBoard[tg.row][tg.startCol + i];
        if (occ && !tgTileIds.has(occ.id)) blockers++;
        if (brokenIds.has(tg.tiles[i].id)) fixesBroken++;
      }

      let freesOthers = 0;
      let moveCount = 0;
      for (let i = 0; i < tg.tiles.length; i++) {
        const t = tg.tiles[i];
        const destR = tg.row;
        const destC = tg.startCol + i;
        if (usedRackIds.has(t.id)) {
          moveCount++;
        } else {
          const cur = curPosById.get(t.id);
          if (cur && (cur.r !== destR || cur.c !== destC)) {
            moveCount++;
            const curKey = `${cur.r},${cur.c}`;
            for (const other of remainingGroups) {
              if (other === tg) continue;
              if (unfinishedCellsByGroup.get(other).has(curKey)) {
                freesOthers++;
                break;
              }
            }
          }
        }
      }

      const isPureRack = tg.tiles.every((t) => usedRackIds.has(t.id));
      const priority = blockers * 1000 - fixesBroken * 550 - freesOthers * 220 + (isPureRack ? 45 : 0) + moveCount * 2;
      if (priority < bestPriority) {
        bestPriority = priority;
        bestIdx = idx;
      }
    }

    const tg = remainingGroups.splice(bestIdx, 1)[0];
    if (isGroupComplete(tg)) continue;

    const tgTileIds = new Set(tg.tiles.map((t) => t.id));
    const tgCells = new Set();
    for (let i = 0; i < tg.tiles.length; i++) tgCells.add(`${tg.row},${tg.startCol + i}`);
    const startActionLen = actions.length;

    for (let i = 0; i < tg.tiles.length; i++) {
      const r = tg.row;
      const c = tg.startCol + i;
      const occ = simBoard[r][c];
      if (!occ || tgTileIds.has(occ.id)) continue;

      const occTgt = targetPosById.get(occ.id);
      if (occTgt && !simBoard[occTgt.r][occTgt.c]) {
        doMoveBoardTile(occ, occTgt.r, occTgt.c);
      } else {
        const park = findCleanParkingCell(r, c, tgCells);
        if (park) doMoveBoardTile(occ, park.r, park.c);
      }
    }

    let hasTileAlreadyInRow = false;
    let shiftRightCount = 0;
    let shiftLeftCount = 0;
    for (let i = 0; i < tg.tiles.length; i++) {
      const cur = curPosById.get(tg.tiles[i].id);
      if (cur && cur.r === tg.row) {
        hasTileAlreadyInRow = true;
        if (cur.c < tg.startCol + i) shiftRightCount++;
        else if (cur.c > tg.startCol + i) shiftLeftCount++;
      }
    }

    const order = [];
    const hasBothRackAndBoard = tg.tiles.some((t) => usedRackIds.has(t.id)) && tg.tiles.some((t) => !usedRackIds.has(t.id));
    if (!hasTileAlreadyInRow && hasBothRackAndBoard) {
      for (let i = 0; i < tg.tiles.length; i++) {
        if (usedRackIds.has(tg.tiles[i].id)) order.push(i);
      }
      for (let i = 0; i < tg.tiles.length; i++) {
        if (!usedRackIds.has(tg.tiles[i].id)) order.push(i);
      }
    } else if (shiftRightCount > shiftLeftCount) {
      for (let i = tg.tiles.length - 1; i >= 0; i--) order.push(i);
    } else {
      for (let i = 0; i < tg.tiles.length; i++) order.push(i);
    }

    for (const i of order) {
      const t = tg.tiles[i];
      const destR = tg.row;
      const destC = tg.startCol + i;
      const occ = simBoard[destR][destC];
      if (occ && occ.id === t.id) continue;

      if (occ) {
        const occTgt = targetPosById.get(occ.id);
        if (occTgt && !simBoard[occTgt.r][occTgt.c]) {
          doMoveBoardTile(occ, occTgt.r, occTgt.c);
        } else {
          const park = findCleanParkingCell(destR, destC, tgCells);
          if (park) doMoveBoardTile(occ, park.r, park.c);
        }
      }

      if (usedRackIds.has(t.id) && !curPosById.has(t.id)) {
        doPlaceRackTile(t, destR, destC);
      } else {
        doMoveBoardTile(t, destR, destC);
      }
    }

    if (actions.length > startActionLen) {
      actions[actions.length - 1].setCompleted = true;
    }
  }

  for (const [id, tgt] of targetPosById.entries()) {
    const cell = simBoard[tgt.r][tgt.c];
    if (cell && cell.id === id) continue;
    if (cell) {
      const park = findCleanParkingCell(tgt.r, tgt.c, new Set([`${tgt.r},${tgt.c}`]));
      if (park) doMoveBoardTile(cell, park.r, park.c);
    }
    if (usedRackIds.has(id) && !curPosById.has(id)) {
      doPlaceRackTile(tgt.tile, tgt.r, tgt.c);
    } else {
      doMoveBoardTile(tgt.tile, tgt.r, tgt.c);
    }
  }

  return actions;
}

function randomBetween(minMs, maxMs) {
  return Math.round(minMs + Math.random() * (maxMs - minMs));
}

function computeThinkingDelayMs({ isWin, recombined, stepCount, isDrawOrPass }) {
  if (isDrawOrPass) return randomBetween(1300, 2700);
  if (isWin && (recombined || stepCount >= 5)) return randomBetween(2800, 4400);
  if (recombined && stepCount >= 7) return randomBetween(2600, 4200);
  if (recombined) return randomBetween(1900, 3200);
  if (stepCount <= 2) return randomBetween(1100, 2100);
  return randomBetween(1400, 2500);
}

function animateAIMoveToTarget(room, ai, targetBoard, usedRackIds, metaInfo, onComplete) {
  const actions = buildAnimatedMoveSteps(room.board, targetBoard, usedRackIds);
  const totalSteps = actions.length;

  const thinkingDelay = computeThinkingDelayMs({
    isWin: Boolean(metaInfo && metaInfo.isWin),
    recombined: Boolean(metaInfo && metaInfo.recombined),
    stepCount: totalSteps,
    isDrawOrPass: false,
  });

  room.aiTimeout = setTimeout(() => {
    room.aiTimeout = null;
    if (room.phase !== 'playing' || room.players[room.currentPlayerIndex] !== ai) return;
    if (!ai.isAI && !ai.hasLeft && ai.connected) return;

    const baseStepDelay = totalSteps <= 4 ? 608 : totalSteps <= 8 ? 488 : totalSteps <= 14 ? 392 : 312;
    const baseSetPause = totalSteps <= 10 ? 480 : 320;
    const baseEndPause = 1000;

    const rawDelays = actions.map((act, idx) => {
      const jitter = 0.84 + Math.random() * 0.34;
      const stepMs = Math.round(baseStepDelay * jitter);
      const pauseMs = act.setCompleted && idx < actions.length - 1
        ? Math.round(baseSetPause * (0.85 + Math.random() * 0.30))
        : 0;
      return { stepMs, pauseMs };
    });

    const rawTotal = rawDelays.reduce((acc, d) => acc + d.stepMs + d.pauseMs, 0) + baseEndPause;
    const remainingMs = room.turnDeadline ? Math.max(2500, room.turnDeadline - Date.now() - 2200) : 30000;
    const scale = rawTotal > remainingMs ? Math.max(0.28, remainingMs / rawTotal) : 1;

    const highlightedIds = new Set();
    room.aiStepTimeouts = [];

    let elapsed = 0;
    actions.forEach((act, idx) => {
      const scheduledAt = elapsed;
      const tId = setTimeout(() => {
        if (room.phase !== 'playing' || room.players[room.currentPlayerIndex] !== ai) return;

        if (act.type === 'moveBoard') {
          room.board[act.fromR][act.fromC] = null;
          room.board[act.toR][act.toC] = act.tile;
        } else if (act.type === 'placeRack') {
          room.board[act.toR][act.toC] = act.tile;
          ai.rack = ai.rack.map((t) => (t && t.id === act.tile.id ? null : t));
        }

        if (room.turnDeadline) {
          room.timeLeft = Math.max(0, Math.ceil((room.turnDeadline - Date.now()) / 1000));
        }
        highlightedIds.add(act.tile.id);
        room.recentAITileIds = new Set(highlightedIds);
        broadcastRoom(room);
      }, scheduledAt);
      room.aiStepTimeouts.push(tId);

      elapsed += Math.max(105, Math.round(rawDelays[idx].stepMs * scale));
      if (rawDelays[idx].pauseMs > 0) {
        elapsed += Math.max(90, Math.round(rawDelays[idx].pauseMs * scale));
      }
    });

    const finalPause = Math.max(360, Math.round(baseEndPause * scale));
    const finishId = setTimeout(() => {
      room.aiStepTimeouts = [];
      if (room.phase !== 'playing' || room.players[room.currentPlayerIndex] !== ai) return;
      room.board = targetBoard;
      ai.rack = ai.rack.map((t) => (t && usedRackIds.has(t.id) ? null : t));
      if (ai.isAI && getRackTiles(ai).length > 0) {
        organizeAIRackHumanLike(ai);
      }
      onComplete();
    }, elapsed + finalPause);
    room.aiStepTimeouts.push(finishId);
  }, thinkingDelay);
}

// ==================== FAIR PUBLIC-INFO THREAT & SAFETY ANALYSIS ====================
function analyzeOpponentsThreatPublic(room, ai) {
  let minOpponentTiles = Infinity;
  let minMeldedOppTiles = Infinity;
  let someoneCanWinNextTurn = false;
  let someoneNearWin = false;
  let anyOpponentMelded = false;

  for (const p of room.players) {
    if (p.sessionId === ai.sessionId) continue;
    const oppCount = getRackTiles(p).length;
    if (oppCount < minOpponentTiles) minOpponentTiles = oppCount;
    if (p.hasMelded) {
      anyOpponentMelded = true;
      if (oppCount < minMeldedOppTiles) minMeldedOppTiles = oppCount;
    }

    const streak = p.recentPlayStreak || 0;
    if (p.hasMelded && (oppCount <= 1 || (oppCount === 2 && streak >= 1))) {
      someoneCanWinNextTurn = true;
    }
    if ((p.hasMelded && oppCount <= 3) || (!p.hasMelded && oppCount <= 4)) {
      someoneNearWin = true;
    }
  }

  const isFinalRound = room.finalRoundTurnsLeft !== null;
  const poolCount = room.pool.length;
  const damageControlMode =
    isFinalRound ||
    someoneCanWinNextTurn ||
    minMeldedOppTiles <= 4 ||
    minOpponentTiles <= 3;

  const mustMeldUrgently =
    isFinalRound ||
    someoneCanWinNextTurn ||
    minOpponentTiles <= 5 ||
    poolCount <= 10;

  return {
    minOpponentTiles,
    minMeldedOppTiles,
    someoneCanWinNextTurn,
    someoneNearWin,
    anyOpponentMelded,
    poolCount,
    mustAvoidLastCard: poolCount === 1,
    isFinalRound,
    isLastTurnOfGame: room.finalRoundTurnsLeft === 1,
    isCriticalEmergency: someoneCanWinNextTurn || isFinalRound,
    damageControlMode,
    mustMeldUrgently,
  };
}

function isBoardMoveRiskyPublic(room, ai, nextBoard, usedRackIds, curExtractable, threat) {
  if (countExtractableBoardJokers(nextBoard, 16) > curExtractable) return true;

  const remainingRack = getRackTiles(ai).filter((t) => !usedRackIds.has(t.id));
  const seenAfter = buildSeenTileCounts(nextBoard, remainingRack);
  if (isNewJokerHighStealRisk(room, ai, nextBoard, seenAfter)) return true;

  if (threat.someoneNearWin && !threat.damageControlMode) {
    const curLongSets = getBoardGroups(room.board).filter((g) => g.tiles.length >= 4).length;
    const nextLongSets = getBoardGroups(nextBoard).filter((g) => g.tiles.length >= 4).length;
    if (nextLongSets - curLongSets >= 2 && usedRackIds.size <= 3) return true;
  }

  return false;
}

function findSafeSingleTileBuyTurnMove(room, ai, boardGroups, rackTiles, curExtractable, oppExposure, seenCounts, threat, strictSynergy = true) {
  if (!boardGroups || boardGroups.length === 0 || !rackTiles || rackTiles.length === 0) return null;

  const baseOpt = new Int8Array(53);
  for (const t of rackTiles) baseOpt[tileToType(t)]++;
  const baseSynergy = calcRackKeepSynergy(baseOpt, false);

  let bestMove = null;
  let bestScore = -Infinity;

  for (const t of rackTiles) {
    if (t.isJoker) continue;
    const tp = tileToType(t);
    const afterOpt = new Int8Array(baseOpt);
    afterOpt[tp]--;
    const synergyLoss = baseSynergy - calcRackKeepSynergy(afterOpt, false);
    if (strictSynergy && synergyLoss > 18) continue;

    const singleMove = solveFastBaseline(boardGroups, [t], false, {
      allowPureRackSets: false,
      maxUseCount: 1,
      maxPureSets: 0,
      allowJokerDump: false,
      allowFreeJokerDump: false,
      oppExposure,
      seenCounts,
    });
    if (!singleMove || singleMove.usedCount !== 1) continue;
    if (isBoardMoveRiskyPublic(room, ai, singleMove.nextBoard, singleMove.usedRackIds, curExtractable, threat)) continue;

    const dupBonus = baseOpt[tp] >= 2 ? 35 : 0;
    const score = t.num * 10 + dupBonus - synergyLoss * 8 - (oppExposure ? oppExposure[tp] * 2.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestMove = singleMove;
    }
  }

  return bestMove;
}

function calcRemainingPenaltyForMove(rackTiles, usedRackIds) {
  let sum = 0;
  for (const t of rackTiles) {
    if (usedRackIds.has(t.id)) continue;
    sum += t.isJoker ? 50 : t.num;
  }
  return sum;
}

function scheduleAIDrawOrPass(room, ai, actorLabel) {
  const thinkingDelay = computeThinkingDelayMs({ isDrawOrPass: true });
  room.aiTimeout = setTimeout(() => {
    room.aiTimeout = null;
    if (room.phase !== 'playing' || room.players[room.currentPlayerIndex] !== ai) return;
    if (!ai.isAI && !ai.hasLeft && ai.connected) return;

    ai.recentPlayStreak = 0;
    if (room.pool.length > 0) {
      drawTileFromPool(room, ai);
      room.recentAITileIds = new Set();
      room.consecutivePasses++;
      const hasSpectator = Array.isArray(room.spectators) && room.spectators.some((s) => s.connected);
      if (ai.isAI && !hasSpectator) {
        organizeAIRackHumanLike(ai);
      }
      advanceToNextPlayer(room, { msg: `${actorLabel}님이 타일 1장을 뽑았습니다.`, tone: 'info' });
      // 관전자가 보고 있을 때는 패를 먼저 뽑아 랙에 둔 뒤 0.75초 후 사람처럼 패를 정리하는 연출 제공
      if (ai.isAI && hasSpectator && typeof broadcastRoom === 'function') {
        setTimeout(() => {
          if (room.phase !== 'playing' || !room.players.includes(ai)) return;
          organizeAIRackHumanLike(ai);
          broadcastRoom(room);
        }, 750);
      }
    } else {
      room.recentAITileIds = new Set();
      room.consecutivePasses++;
      advanceToNextPlayer(room, { msg: `${actorLabel}님이 패스했습니다.`, tone: 'info' });
    }
  }, thinkingDelay);
}

// ==================== MASTER AI TURN DECISION ENGINE ====================
function executeAITurn(room) {
  const ai = room.players[room.currentPlayerIndex];
  if (!ai || room.phase !== 'playing') return;
  if (!ai.isAI && !ai.hasLeft && ai.connected) return;

  const computeDeadline = Date.now() + 180;
  const budgetLeft = (cap) => Math.max(8, Math.min(cap, computeDeadline - Date.now()));

  const actorLabel = ai.isAI ? ai.name : `${ai.name}(🤖 AI대리)`;
  const rackTiles = getRackTiles(ai);
  const seenCounts = buildSeenTileCounts(room.board, rackTiles);
  const threat = analyzeOpponentsThreatPublic(room, ai);
  const oppExposure = buildPublicExposureMap(room, ai, seenCounts);
  const rackJokerCount = rackTiles.filter((t) => t.isJoker).length;
  const hasRackJoker = rackJokerCount > 0;
  const curExtractable = countExtractableBoardJokers(room.board, 16);
  const aiStyle = ai.aiStyle || 'balanced';

  if (!ai.hasMelded) {
    let chosenMeld = solveFullHandMeldWin(rackTiles, false, budgetLeft(35));
    if (!chosenMeld && hasRackJoker) {
      chosenMeld = solveFullHandMeldWin(rackTiles, true, budgetLeft(40));
    }

    if (!chosenMeld) {
      const meldNoJoker = solveInitialMeldInternal(rackTiles, false, budgetLeft(55), {
        minimizeTiles: !threat.isLastTurnOfGame && !threat.damageControlMode,
        allowJokerDump: threat.isFinalRound || threat.damageControlMode,
        allowFreeJokerDump: threat.isLastTurnOfGame,
        oppExposure,
        seenCounts,
        allowDoubleJoker: false,
      });

      const allowJokerInitialMeld =
        hasRackJoker &&
        (threat.mustMeldUrgently || threat.mustAvoidLastCard || (aiStyle === 'tempo' && rackTiles.length >= 16));

      const meldWithJoker = (!meldNoJoker && allowJokerInitialMeld)
        ? solveInitialMeldInternal(rackTiles, true, budgetLeft(55), {
            minimizeTiles: !threat.isLastTurnOfGame && !threat.damageControlMode,
            allowJokerDump: true,
            allowFreeJokerDump: threat.isLastTurnOfGame,
            oppExposure,
            seenCounts,
            allowDoubleJoker: rackJokerCount >= 2,
          })
        : null;

      if (meldNoJoker) chosenMeld = meldNoJoker;
      else if (meldWithJoker) chosenMeld = meldWithJoker;
    }

    if (chosenMeld && chosenMeld.sets.length > 0) {
      const simBoard = cloneBoard(room.board);
      const placedIds = new Set();
      let ok = true;

      for (const tiles of chosenMeld.sets) {
        const spot = findEmptySpotOnBoard(simBoard, tiles.length);
        if (spot) {
          for (let i = 0; i < tiles.length; i++) {
            simBoard[spot.row][spot.col + i] = tiles[i];
            placedIds.add(tiles[i].id);
          }
        } else if (tryLocalCompactionForSet(simBoard, tiles)) {
          for (const t of tiles) placedIds.add(t.id);
        } else {
          ok = false;
          break;
        }
      }

      const remainingRackAfter = rackTiles.filter((t) => !placedIds.has(t.id));
      const seenAfter = buildSeenTileCounts(simBoard, remainingRackAfter);
      const unlocksFreeJoker = !chosenMeld.isWin && !threat.isLastTurnOfGame &&
        countExtractableBoardJokers(simBoard, 16) > curExtractable;
      const highJokerRisk = !chosenMeld.isWin && !threat.isLastTurnOfGame && !threat.mustMeldUrgently &&
        isNewJokerHighStealRisk(room, ai, simBoard, seenAfter);

      const sniperHoldsMeld =
        !chosenMeld.isWin &&
        !threat.mustMeldUrgently &&
        !threat.mustAvoidLastCard &&
        aiStyle === 'sniper' &&
        (ai.holdTurns || 0) < 2 &&
        rackTiles.length <= 15 &&
        Math.random() < 0.35;

      const safeToPlay = !unlocksFreeJoker && !highJokerRisk && !sniperHoldsMeld;

      if (ok && placedIds.size > 0 && safeToPlay) {
        const nextRack = ai.rack.map((t) => (t && placedIds.has(t.id) ? null : t));
        const verified = verifyBoardAndRackMove(room, ai, simBoard, nextRack);
        if (verified) {
          ai.holdTurns = 0;
          animateAIMoveToTarget(
            room,
            ai,
            verified.board,
            placedIds,
            { isWin: chosenMeld.isWin, recombined: false },
            () => {
              ai.hasMelded = true;
              ai.recentPlayStreak = (ai.recentPlayStreak || 0) + 1;
              room.consecutivePasses = 0;
              if (getRackTiles(ai).length === 0) {
                triggerGameOver(room, ai, `${actorLabel} 승리!`);
                return;
              }
              advanceToNextPlayer(room, { msg: `${actorLabel}님이 ${chosenMeld.points}점으로 첫 등록했습니다! 🧠`, tone: 'success' });
            }
          );
          return;
        }
      }
    }
    ai.holdTurns = (ai.holdTurns || 0) + 1;
  } else {
    const boardGroups = getBoardGroups(room.board);
    const currentPenaltySum = rackTiles.reduce((acc, t) => acc + (t.isJoker ? 50 : t.num), 0);

    let winMove = solveExactWinRecombination(boardGroups, rackTiles, false, budgetLeft(50));
    if (!winMove && hasRackJoker) {
      winMove = solveExactWinRecombination(boardGroups, rackTiles, true, budgetLeft(60));
    }
    if (!winMove) {
      const fastWin = solveFastBaseline(boardGroups, rackTiles, hasRackJoker, {
        allowJokerDump: true,
        allowFreeJokerDump: true,
        seenCounts,
      });
      if (fastWin && fastWin.isWin) winMove = fastWin;
    }

    const isMoveSafe = (m) => {
      if (!m) return false;
      if (m.isWin) return true;
      return !isBoardMoveRiskyPublic(room, ai, m.nextBoard, m.usedRackIds, curExtractable, threat);
    };

    let finalPlay = null;

    if (winMove && winMove.isWin) {
      finalPlay = winMove;
    } else if (threat.isLastTurnOfGame) {
      const candNoJoker = solveRecombinationPro(boardGroups, rackTiles, false, {
        maxPureSets: Infinity,
        allowJokerDump: true,
        allowFreeJokerDump: true,
        damageControl: true,
        oppExposure,
        seenCounts,
        computeDeadline,
      });
      const candWithJoker = hasRackJoker
        ? solveRecombinationPro(boardGroups, rackTiles, true, {
            maxPureSets: Infinity,
            allowJokerDump: true,
            allowFreeJokerDump: true,
            damageControl: true,
            oppExposure,
            seenCounts,
            computeDeadline,
          })
        : null;
      if (candNoJoker && candWithJoker) {
        finalPlay = calcRemainingPenaltyForMove(rackTiles, candWithJoker.usedRackIds) < calcRemainingPenaltyForMove(rackTiles, candNoJoker.usedRackIds)
          ? candWithJoker
          : candNoJoker;
      } else {
        finalPlay = candWithJoker || candNoJoker;
      }
    } else if (threat.mustAvoidLastCard) {
      finalPlay = findSafeSingleTileBuyTurnMove(room, ai, boardGroups, rackTiles, curExtractable, oppExposure, seenCounts, threat, true);
      if (!finalPlay) {
        finalPlay = findSafeSingleTileBuyTurnMove(room, ai, boardGroups, rackTiles, curExtractable, oppExposure, seenCounts, threat, false);
      }
      if (!finalPlay) {
        const m1 = solveRecombinationPro(boardGroups, rackTiles, false, {
          maxPureSets: 0,
          maxUseCount: 2,
          allowFreeJokerDump: false,
          curExtractableJokers: curExtractable,
          oppExposure,
          seenCounts,
          computeDeadline,
        });
        if (isMoveSafe(m1)) finalPlay = m1;
      }
      if (!finalPlay) {
        const m2 = solveRecombinationPro(boardGroups, rackTiles, false, {
          maxPureSets: 1,
          maxUseCount: 4,
          allowFreeJokerDump: false,
          curExtractableJokers: curExtractable,
          oppExposure,
          seenCounts,
          computeDeadline,
        });
        if (isMoveSafe(m2)) finalPlay = m2;
      }
      if (!finalPlay) {
        const m3 = solveRecombinationPro(boardGroups, rackTiles, false, {
          maxPureSets: 1,
          allowFreeJokerDump: false,
          curExtractableJokers: curExtractable,
          oppExposure,
          seenCounts,
          computeDeadline,
        });
        if (isMoveSafe(m3)) finalPlay = m3;
      }
      if (!finalPlay && hasRackJoker) {
        const m4 = solveRecombinationPro(boardGroups, rackTiles, true, {
          maxPureSets: 1,
          maxUseCount: 4,
          allowJokerDump: true,
          allowFreeJokerDump: false,
          curExtractableJokers: curExtractable,
          oppExposure,
          seenCounts,
          computeDeadline,
        });
        if (isMoveSafe(m4)) finalPlay = m4;
      }
    } else if (threat.damageControlMode) {
      const maxPure = threat.isFinalRound ? Infinity : 2;
      const candNoJoker = solveRecombinationPro(boardGroups, rackTiles, false, {
        maxPureSets: maxPure,
        allowJokerDump: false,
        allowFreeJokerDump: false,
        damageControl: true,
        curExtractableJokers: curExtractable,
        oppExposure,
        seenCounts,
        computeDeadline,
      });
      const candWithJoker = hasRackJoker
        ? solveRecombinationPro(boardGroups, rackTiles, true, {
            maxPureSets: maxPure,
            allowJokerDump: true,
            allowFreeJokerDump: false,
            damageControl: true,
            curExtractableJokers: curExtractable,
            oppExposure,
            seenCounts,
            computeDeadline,
          })
        : null;

      const validNoJoker = isMoveSafe(candNoJoker) ? candNoJoker : null;
      const validWithJoker = isMoveSafe(candWithJoker) ? candWithJoker : null;

      let bestDefense = null;
      if (validNoJoker && validWithJoker) {
        bestDefense = calcRemainingPenaltyForMove(rackTiles, validWithJoker.usedRackIds) < calcRemainingPenaltyForMove(rackTiles, validNoJoker.usedRackIds)
          ? validWithJoker
          : validNoJoker;
      } else {
        bestDefense = validWithJoker || validNoJoker;
      }

      if (bestDefense) {
        const nextPenalty = calcRemainingPenaltyForMove(rackTiles, bestDefense.usedRackIds);
        const savedPenalty = currentPenaltySum - nextPenalty;
        const reducesToNearWin = rackTiles.length - bestDefense.usedCount <= 1;
        if (threat.isFinalRound || threat.someoneCanWinNextTurn || reducesToNearWin || savedPenalty >= 15) {
          finalPlay = bestDefense;
        }
      }
    } else if (threat.poolCount > 1 && threat.poolCount <= 5) {
      finalPlay = findSafeSingleTileBuyTurnMove(room, ai, boardGroups, rackTiles, curExtractable, oppExposure, seenCounts, threat, true);
    } else {
      let basePlayProb;
      let maxUseNormal;
      const maxPureNormal = 1;

      if (aiStyle === 'tempo') {
        basePlayProb = rackTiles.length >= 9 ? 0.72 : rackTiles.length >= 6 ? 0.58 : 0.42;
        maxUseNormal = rackTiles.length >= 9 ? 5 : 4;
      } else if (aiStyle === 'balanced') {
        basePlayProb = rackTiles.length >= 10 ? 0.54 : rackTiles.length >= 7 ? 0.42 : 0.28;
        maxUseNormal = rackTiles.length >= 9 ? 4 : 3;
      } else {
        basePlayProb = rackTiles.length >= 13 ? 0.32 : 0.20;
        maxUseNormal = 3;
      }

      const playProb = Math.min(0.88, basePlayProb + (ai.holdTurns || 0) * 0.09);

      if (Math.random() < playProb) {
        let normalMove = null;
        if (aiStyle === 'sniper' && Math.random() < 0.60) {
          normalMove = findSafeSingleTileBuyTurnMove(room, ai, boardGroups, rackTiles, curExtractable, oppExposure, seenCounts, threat, true);
        }
        if (!normalMove) {
          normalMove = solveRecombinationPro(boardGroups, rackTiles, false, {
            maxPureSets: maxPureNormal,
            maxUseCount: maxUseNormal,
            allowFreeJokerDump: false,
            curExtractableJokers: curExtractable,
            oppExposure,
            seenCounts,
            computeDeadline,
          });
        }
        if (isMoveSafe(normalMove)) {
          finalPlay = normalMove;
        }
      }
    }

    if (finalPlay && !finalPlay.isWin && !threat.isLastTurnOfGame) {
      if (countExtractableBoardJokers(finalPlay.nextBoard, 16) > curExtractable) {
        finalPlay = null;
      }
    }

    if (finalPlay && finalPlay.usedRackIds.size > 0) {
      const nextRack = ai.rack.map((t) => (t && finalPlay.usedRackIds.has(t.id) ? null : t));
      const verified = verifyBoardAndRackMove(room, ai, finalPlay.nextBoard, nextRack);
      if (verified) {
        ai.holdTurns = 0;
        const count = finalPlay.usedRackIds.size;
        const recombined = finalPlay.recombined;

        animateAIMoveToTarget(
          room,
          ai,
          verified.board,
          finalPlay.usedRackIds,
          { isWin: finalPlay.isWin, recombined },
          () => {
            ai.recentPlayStreak = (ai.recentPlayStreak || 0) + 1;
            room.consecutivePasses = 0;
            if (getRackTiles(ai).length === 0) {
              triggerGameOver(room, ai, `${actorLabel} 승리!`);
              return;
            }
            const msg = recombined
              ? `${actorLabel}님이 바닥 패를 재조합해 타일 ${count}개를 내려놓았습니다! 🧠`
              : `${actorLabel}님이 타일 ${count}개를 내려놓았습니다.`;
            advanceToNextPlayer(room, { msg, tone: 'info' });
          }
        );
        return;
      }
    } else {
      ai.holdTurns = (ai.holdTurns || 0) + 1;
    }
  }

  scheduleAIDrawOrPass(room, ai, actorLabel);
}


  function computePlayerHint(room, player) {
    if (!room || !player || room.phase !== 'playing') return null;

    const computeDeadline = Date.now() + 120;
    const budgetLeft = (cap) => Math.max(8, Math.min(cap, computeDeadline - Date.now()));

    const rackTiles = getRackTiles(player);
    const seenCounts = buildSeenTileCounts(room.board, rackTiles);
    const threat = analyzeOpponentsThreatPublic(room, player);
    const oppExposure = buildPublicExposureMap(room, player, seenCounts);
    const curExtractable = countExtractableBoardJokers(room.board, 14);
    const rackJokerCount = rackTiles.filter((t) => t.isJoker).length;
    const hasRackJoker = rackJokerCount > 0;
    const currentPenaltySum = rackTiles.reduce((acc, t) => acc + (t.isJoker ? 50 : t.num), 0);

    // 1. 미확인 패 & 유효 드로우 확률 계산
    const rackMap = new Int8Array(53);
    for (const t of rackTiles) {
      if (t) rackMap[tileToType(t)]++;
    }
    let unseenTotal = Math.max(0, 2 - seenCounts[JOKER_TYPE]);
    let usefulUnseen = Math.max(0, 2 - seenCounts[JOKER_TYPE]);
    for (let tp = 0; tp < 52; tp++) {
      const rem = Math.max(0, 2 - seenCounts[tp]);
      if (rem === 0) continue;
      unseenTotal += rem;
      const c = Math.floor(tp / 13);
      const n = tp % 13;
      let otherColors = 0;
      for (let k = 0; k < 4; k++) {
        if (k !== c && rackMap[k * 13 + n] > 0) otherColors++;
      }
      const runLeft = n >= 2 && rackMap[c * 13 + n - 1] > 0 && rackMap[c * 13 + n - 2] > 0;
      const runMid = n >= 1 && n <= 11 && rackMap[c * 13 + n - 1] > 0 && rackMap[c * 13 + n + 1] > 0;
      const runRight = n <= 10 && rackMap[c * 13 + n + 1] > 0 && rackMap[c * 13 + n + 2] > 0;
      if (otherColors >= 2 || runLeft || runMid || runRight) {
        usefulUnseen += rem;
      }
    }
    const drawUsefulPct = unseenTotal > 0 ? Math.round((usefulUnseen / unseenTotal) * 100) : 0;

    const minOppCards = Number.isFinite(threat.minOpponentTiles) ? threat.minOpponentTiles : 14;
    const oppRisk = minOppCards <= 2 ? 'high' : minOppCards <= 5 ? 'medium' : 'low';

    const serializeTile = (t) => ({
      id: t.id,
      color: t.color,
      num: t.num,
      isJoker: Boolean(t.isJoker),
    });

    const evalMoveRisk = (nextBoard, usedRackIds) => {
      const unlocksFreeJoker = countExtractableBoardJokers(nextBoard, 14) > curExtractable;
      const remainingRack = rackTiles.filter((t) => !usedRackIds.has(t.id));
      const seenAfter = buildSeenTileCounts(nextBoard, remainingRack);
      const highJokerSteal = isNewJokerHighStealRisk(room, player, nextBoard, seenAfter);
      const nextPenalty = calcRemainingPenaltyForMove(rackTiles, usedRackIds);
      return {
        unlocksFreeJoker,
        highJokerSteal,
        jokerStealRisk: unlocksFreeJoker || highJokerSteal ? 'high' : 'none',
        remainingAfterPlay: remainingRack.length,
        nextPenalty,
        savedPenalty: Math.max(0, currentPenaltySum - nextPenalty),
      };
    };

    const boardGroups = getBoardGroups(room.board);

    if (!player.hasMelded) {
      let chosenMeld = solveFullHandMeldWin(rackTiles, false, budgetLeft(30));
      if (!chosenMeld && hasRackJoker) {
        chosenMeld = solveFullHandMeldWin(rackTiles, true, budgetLeft(35));
      }
      if (!chosenMeld) {
        const meldNoJoker = solveInitialMeldInternal(rackTiles, false, budgetLeft(45), {
          minimizeTiles: !threat.isLastTurnOfGame && !threat.damageControlMode,
          allowJokerDump: threat.isFinalRound || threat.damageControlMode,
          allowFreeJokerDump: threat.isLastTurnOfGame,
          oppExposure,
          seenCounts,
          allowDoubleJoker: false,
        });
        const meldWithJoker = !meldNoJoker && hasRackJoker
          ? solveInitialMeldInternal(rackTiles, true, budgetLeft(40), {
              minimizeTiles: !threat.isLastTurnOfGame && !threat.damageControlMode,
              allowJokerDump: true,
              allowFreeJokerDump: threat.isLastTurnOfGame,
              oppExposure,
              seenCounts,
              allowDoubleJoker: rackJokerCount >= 2,
            })
          : null;
        chosenMeld = meldNoJoker || meldWithJoker;
      }

      let meldRisk = null;
      let meldTiles = [];
      let setsSummary = [];
      let meldBoardOk = false;

      if (chosenMeld && chosenMeld.sets.length > 0) {
        const simBoard = cloneBoard(room.board);
        const placedIds = new Set();
        meldBoardOk = true;
        for (const tiles of chosenMeld.sets) {
          const spot = findEmptySpotOnBoard(simBoard, tiles.length);
          if (spot) {
            for (let i = 0; i < tiles.length; i++) {
              simBoard[spot.row][spot.col + i] = tiles[i];
              placedIds.add(tiles[i].id);
            }
          } else if (tryLocalCompactionForSet(simBoard, tiles)) {
            for (const t of tiles) placedIds.add(t.id);
          } else {
            meldBoardOk = false;
            break;
          }
        }
        if (meldBoardOk && placedIds.size > 0) {
          meldRisk = evalMoveRisk(simBoard, placedIds);
          meldTiles = chosenMeld.sets.flat().map(serializeTile);
          setsSummary = chosenMeld.sets.map((s) => s.map(serializeTile));
        }
      }

      const canMeldSafely = meldBoardOk && meldRisk && (chosenMeld.isWin || meldRisk.jokerStealRisk !== 'high' || threat.mustMeldUrgently);
      let recommendedAction = 'draw';
      let title = '1. 추가로 패 뽑기';
      let reason = `첫 등록(30점) 조합이 없어 패를 뽑는 것이 최선입니다. (유효 패 확률 ${drawUsefulPct}%)`;

      if (chosenMeld && meldBoardOk && chosenMeld.isWin) {
        recommendedAction = 'win';
        title = '🏆 즉시 승리 가능! (전체 등록)';
        reason = `손패 ${rackTiles.length}장을 한 번에 모두 내려놓고 승리할 수 있습니다.`;
      } else if (chosenMeld && meldBoardOk && canMeldSafely) {
        recommendedAction = 'play_multi';
        title = `3. 첫 등록 ${chosenMeld.points}점 (${meldTiles.length}장 내리기)`;
        reason = `30점 이상 첫 등록이 가능하며, 조커 도난 위험이 낮습니다.`;
      } else if (chosenMeld && meldBoardOk && !canMeldSafely) {
        recommendedAction = 'draw';
        title = '1. 추가로 패 뽑기 (조커 위험 회피)';
        reason = `첫 등록(${chosenMeld.points}점)은 가능하지만 보드에 조커를 뺏길 위험이 높아 1턴 보류를 추천합니다.`;
      }

      return {
        recommendedAction,
        title,
        reason,
        tilesToPlay: recommendedAction === 'draw' ? [] : meldTiles,
        setsSummary: recommendedAction === 'draw' ? [] : setsSummary,
        recombined: false,
        metrics: {
          drawUsefulPct,
          unseenTilesCount: unseenTotal,
          poolCount: room.pool.length,
          jokerStealRisk: meldRisk ? meldRisk.jokerStealRisk : 'none',
          oppRisk,
          oppMinCards: minOppCards,
          remainingAfterPlay: meldRisk && recommendedAction !== 'draw' ? meldRisk.remainingAfterPlay : rackTiles.length,
          savedPenalty: meldRisk && recommendedAction !== 'draw' ? meldRisk.savedPenalty : 0,
        },
        alternatives: [
          { action: 'draw', label: '1. 패 뽑기', note: `유효 패 ${drawUsefulPct}% (미확인 ${unseenTotal}장)` },
          { action: 'play_one', label: '2. 1장 내리기', note: '첫 등록(30점) 전 불가' },
          {
            action: 'play_multi',
            label: '3. 메이드 패 내리기',
            note: chosenMeld && meldBoardOk
              ? `${chosenMeld.points}점 / ${meldTiles.length}장${meldRisk?.jokerStealRisk === 'high' ? ' (조커 위험⚠️)' : ''}`
              : '30점 미만 (불가)',
          },
        ],
      };
    }

    // 이미 등록(hasMelded)한 상태
    let winMove = solveExactWinRecombination(boardGroups, rackTiles, false, budgetLeft(35));
    if (!winMove && hasRackJoker) {
      winMove = solveExactWinRecombination(boardGroups, rackTiles, true, budgetLeft(40));
    }
    if (!winMove) {
      const fastWin = solveFastBaseline(boardGroups, rackTiles, hasRackJoker, {
        allowJokerDump: true,
        allowFreeJokerDump: true,
        seenCounts,
      });
      if (fastWin && fastWin.isWin) winMove = fastWin;
    }

    const oneTileMove = findSafeSingleTileBuyTurnMove(
      room,
      player,
      boardGroups,
      rackTiles,
      curExtractable,
      oppExposure,
      seenCounts,
      threat,
      false
    );

    let multiMove = solveRecombinationPro(boardGroups, rackTiles, false, {
      maxPureSets: 2,
      maxUseCount: 6,
      allowFreeJokerDump: false,
      curExtractableJokers: curExtractable,
      oppExposure,
      seenCounts,
      computeDeadline,
    });
    if (!multiMove && hasRackJoker && (threat.mustAvoidLastCard || threat.damageControlMode)) {
      multiMove = solveRecombinationPro(boardGroups, rackTiles, true, {
        maxPureSets: 2,
        maxUseCount: 6,
        allowJokerDump: true,
        allowFreeJokerDump: false,
        curExtractableJokers: curExtractable,
        oppExposure,
        seenCounts,
        computeDeadline,
      });
    }

    const oneRisk = oneTileMove ? evalMoveRisk(oneTileMove.nextBoard, oneTileMove.usedRackIds) : null;
    const multiRisk = multiMove ? evalMoveRisk(multiMove.nextBoard, multiMove.usedRackIds) : null;
    const winRisk = winMove ? evalMoveRisk(winMove.nextBoard, winMove.usedRackIds) : null;

    const extractTiles = (move) =>
      move && move.usedRackIds
        ? rackTiles.filter((t) => move.usedRackIds.has(t.id)).map(serializeTile)
        : [];

    let recommendedAction = 'draw';
    let title = '1. 추가로 패 뽑기';
    let reason = `안전하게 내려놓을 조합이 없어 패를 뽑는 편이 유리합니다. (유효 패 확률 ${drawUsefulPct}%)`;
    let activeMove = null;
    let activeRisk = null;

    if (winMove && winMove.isWin) {
      recommendedAction = 'win';
      activeMove = winMove;
      activeRisk = winRisk;
      title = `🏆 즉시 승리 가능! (${winMove.usedRackIds.size}장 모두 내리기)`;
      reason = winMove.recombined
        ? '바닥 패를 재조합해 남은 손패를 모두 털고 승리할 수 있습니다!'
        : '남은 손패를 모두 내려놓고 승리할 수 있습니다!';
    } else if (multiMove && multiMove.usedRackIds.size >= 2 && multiRisk && multiRisk.jokerStealRisk !== 'high') {
      recommendedAction = 'play_multi';
      activeMove = multiMove;
      activeRisk = multiRisk;
      title = `3. 메이드 패 ${multiMove.usedRackIds.size}장 내려놓기`;
      reason = `${multiMove.recombined ? '바닥 패 재조합 포함 ' : ''}${multiRisk.savedPenalty}점 감축 가능 · 조커 도난 위험 낮음`;
    } else if (oneTileMove && oneRisk && oneRisk.jokerStealRisk !== 'high') {
      recommendedAction = 'play_one';
      activeMove = oneTileMove;
      activeRisk = oneRisk;
      const t = extractTiles(oneTileMove)[0];
      const tLabel = t ? (t.isJoker ? '조커' : `${t.num}`) : '1장';
      title = `2. 1장만 내려놓기 (${tLabel})`;
      reason = `큰 패는 아끼고 안전하게 1장만 내려놓아 턴을 넘깁니다. (${oneRisk.savedPenalty}점 감축)`;
    } else if (multiMove && multiMove.usedRackIds.size >= 1 && multiRisk && multiRisk.jokerStealRisk !== 'high') {
      recommendedAction = multiMove.usedRackIds.size === 1 ? 'play_one' : 'play_multi';
      activeMove = multiMove;
      activeRisk = multiRisk;
      title = multiMove.usedRackIds.size === 1
        ? '2. 1장만 내려놓기'
        : `3. 메이드 패 ${multiMove.usedRackIds.size}장 내려놓기`;
      reason = `${multiRisk.savedPenalty}점 감축 가능 · 조커 도난 위험 낮음`;
    }

    const oneTiles = extractTiles(oneTileMove);
    const multiTiles = extractTiles(multiMove);

    return {
      recommendedAction,
      title,
      reason,
      tilesToPlay: extractTiles(activeMove),
      setsSummary: [],
      recombined: Boolean(activeMove && activeMove.recombined),
      metrics: {
        drawUsefulPct,
        unseenTilesCount: unseenTotal,
        poolCount: room.pool.length,
        jokerStealRisk: activeRisk ? activeRisk.jokerStealRisk : 'none',
        oppRisk,
        oppMinCards: minOppCards,
        remainingAfterPlay: activeRisk ? activeRisk.remainingAfterPlay : rackTiles.length,
        savedPenalty: activeRisk ? activeRisk.savedPenalty : 0,
      },
      alternatives: [
        { action: 'draw', label: '1. 패 뽑기', note: `유효 패 ${drawUsefulPct}% (미확인 ${unseenTotal}장)` },
        {
          action: 'play_one',
          label: '2. 1장 내리기',
          note: oneTileMove
            ? `${oneTiles[0]?.isJoker ? '조커' : `${oneTiles[0]?.num || ''}번`} (${oneRisk?.jokerStealRisk === 'high' ? '위험⚠️' : '안전'})`
            : '가능한 패 없음',
        },
        {
          action: 'play_multi',
          label: '3. 메이드 패 내리기',
          note: multiMove
            ? `${multiTiles.length}장 (-${multiRisk?.savedPenalty || 0}점${multiRisk?.jokerStealRisk === 'high' ? ', 위험⚠️' : ''})`
            : '가능한 조합 없음',
        },
      ],
    };
  }

  return {
    executeAITurn,
    computePlayerHint,
  };
}

module.exports = { createAIEngine };
