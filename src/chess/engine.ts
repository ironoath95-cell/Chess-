export type Color = 'w' | 'b';
export type PieceChar = string; // '.' or 'p','n','b','r','q','k','P','N','B','R','Q','K'
export type Board = PieceChar[]; // length 64
export type Move = [number, number];

export interface CastlingRights {
  K: number;
  Q: number;
  k: number;
  q: number;
}

export interface HistoryEntry {
  k: string;
  m: string;
  t: Color;
}

export interface GrudgeMemory {
  losses: number;
  avoid: Record<string, Record<string, number>>;
  seen: Record<string, Record<string, number>>;
}

export interface MoveResult {
  board: Board;
  castling: CastlingRights;
  notation: string;
  captured: PieceChar;
  isCastle: boolean;
  isCheck: boolean;
  isMate: boolean;
  isStalemate: boolean;
}

const STORAGE_KEY = 'gc-mem';

const PIECE_VALUES: Record<string, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 0,
};

const KNIGHT_DELTAS: ReadonlyArray<[number, number]> = [
  [1, 2],
  [2, 1],
  [-1, 2],
  [-2, 1],
  [1, -2],
  [2, -1],
  [-1, -2],
  [-2, -1],
];

const KING_DELTAS: ReadonlyArray<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

export const INITIAL_BOARD_STRING =
  'rnbqkbnr' + 'pppppppp' + '.'.repeat(32) + 'PPPPPPPP' + 'RNBQKBNR';

export function createInitialBoard(): Board {
  return INITIAL_BOARD_STRING.split('');
}

export function createInitialCastling(): CastlingRights {
  return { K: 1, Q: 1, k: 1, q: 1 };
}

export function pieceColor(c: PieceChar): Color | null {
  if (c === '.') return null;
  return c === c.toUpperCase() ? 'w' : 'b';
}

export function opponentOf(t: Color): Color {
  return t === 'w' ? 'b' : 'w';
}

export function positionKey(b: Board, t: Color): string {
  return b.join('') + t;
}

export function loadGrudgeMemory(): GrudgeMemory {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<GrudgeMemory>;
      if (
        parsed &&
        typeof parsed.losses === 'number' &&
        parsed.avoid &&
        typeof parsed.avoid === 'object' &&
        parsed.seen &&
        typeof parsed.seen === 'object'
      ) {
        return {
          losses: parsed.losses,
          avoid: parsed.avoid,
          seen: parsed.seen,
        };
      }
    }
  } catch {
    // Fallback to clean memory
  }
  return { losses: 0, avoid: {}, seen: {} };
}

export function saveGrudgeMemory(mem: GrudgeMemory): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(mem));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function resetGrudgeMemory(): GrudgeMemory {
  const fresh: GrudgeMemory = { losses: 0, avoid: {}, seen: {} };
  saveGrudgeMemory(fresh);
  return fresh;
}

export function getSearchDepth(losses: number): number {
  return Math.min(2 + losses, 4);
}

export function getStudiedPositionCount(mem: GrudgeMemory): number {
  return Object.keys(mem.seen).length + Object.keys(mem.avoid).length;
}

export function recordLossInMemory(
  mem: GrudgeMemory,
  history: HistoryEntry[],
): GrudgeMemory {
  const next: GrudgeMemory = {
    losses: mem.losses + 1,
    avoid: { ...mem.avoid },
    seen: { ...mem.seen },
  };
  for (const entry of history) {
    const bucket = entry.t === 'b' ? next.avoid : next.seen;
    const prevPos = bucket[entry.k] || {};
    bucket[entry.k] = {
      ...prevPos,
      [entry.m]: (prevPos[entry.m] || 0) + 1,
    };
  }
  saveGrudgeMemory(next);
  return next;
}

export function isSquareAttacked(b: Board, s: number, byColor: Color): boolean {
  const r = s >> 3;
  const f = s & 7;
  const at = (y: number, x: number): PieceChar =>
    y >= 0 && y < 8 && x >= 0 && x < 8 ? b[y * 8 + x] : '.';
  const is = (c: PieceChar, p: string): boolean =>
    pieceColor(c) === byColor && c.toLowerCase() === p;

  const pr = byColor === 'w' ? r + 1 : r - 1;
  if (is(at(pr, f - 1), 'p') || is(at(pr, f + 1), 'p')) return true;

  for (const [dr, df] of KNIGHT_DELTAS) {
    if (is(at(r + dr, f + df), 'n')) return true;
  }
  for (const [dr, df] of KING_DELTAS) {
    if (is(at(r + dr, f + df), 'k')) return true;
  }
  for (const [dr, df] of KING_DELTAS) {
    let y = r + dr;
    let x = f + df;
    while (y >= 0 && y < 8 && x >= 0 && x < 8) {
      const q = b[y * 8 + x];
      if (q !== '.') {
        if (pieceColor(q) === byColor) {
          const p = q.toLowerCase();
          if (
            p === 'q' ||
            (p === 'r' && (!dr || !df)) ||
            (p === 'b' && dr && df)
          ) {
            return true;
          }
        }
        break;
      }
      y += dr;
      x += df;
    }
  }
  return false;
}

export function generatePseudoMoves(
  b: Board,
  t: Color,
  cs: CastlingRights,
): Move[] {
  const moves: Move[] = [];
  const opp = opponentOf(t);

  for (let i = 0; i < 64; i++) {
    const c = b[i];
    if (pieceColor(c) !== t) continue;
    const r = i >> 3;
    const f = i & 7;
    const p = c.toLowerCase();

    if (p === 'p') {
      const d = t === 'w' ? -8 : 8;
      const j = i + d;
      if (j >= 0 && j < 64 && b[j] === '.') {
        moves.push([i, j]);
        if (r === (t === 'w' ? 6 : 1) && b[j + d] === '.') {
          moves.push([i, j + d]);
        }
      }
      for (const df of [-1, 1]) {
        const x = f + df;
        if (x < 0 || x > 7) continue;
        const k = j + df;
        if (k >= 0 && k < 64 && pieceColor(b[k]) === opp) {
          moves.push([i, k]);
        }
      }
    } else if (p === 'n' || p === 'k') {
      const deltas = p === 'n' ? KNIGHT_DELTAS : KING_DELTAS;
      for (const [dr, df] of deltas) {
        const y = r + dr;
        const x = f + df;
        if (y < 0 || y > 7 || x < 0 || x > 7) continue;
        const j = y * 8 + x;
        if (pieceColor(b[j]) !== t) moves.push([i, j]);
      }
    } else {
      const deltas =
        p === 'r'
          ? KING_DELTAS.slice(0, 4)
          : p === 'b'
            ? KING_DELTAS.slice(4)
            : KING_DELTAS;
      for (const [dr, df] of deltas) {
        let y = r + dr;
        let x = f + df;
        while (y >= 0 && y < 8 && x >= 0 && x < 8) {
          const j = y * 8 + x;
          if (b[j] === '.') {
            moves.push([i, j]);
          } else {
            if (pieceColor(b[j]) !== t) moves.push([i, j]);
            break;
          }
          y += dr;
          x += df;
        }
      }
    }
  }

  const rowOffset = t === 'w' ? 56 : 0;
  const kingChar = t === 'w' ? 'K' : 'k';
  const rookChar = t === 'w' ? 'R' : 'r';
  const ks = t === 'w' ? 'K' : 'k';
  const qs = t === 'w' ? 'Q' : 'q';

  if (b[rowOffset + 4] === kingChar && !isSquareAttacked(b, rowOffset + 4, opp)) {
    if (
      cs[ks] &&
      b[rowOffset + 5] === '.' &&
      b[rowOffset + 6] === '.' &&
      b[rowOffset + 7] === rookChar &&
      !isSquareAttacked(b, rowOffset + 5, opp)
    ) {
      moves.push([rowOffset + 4, rowOffset + 6]);
    }
    if (
      cs[qs] &&
      b[rowOffset + 3] === '.' &&
      b[rowOffset + 2] === '.' &&
      b[rowOffset + 1] === '.' &&
      b[rowOffset] === rookChar &&
      !isSquareAttacked(b, rowOffset + 3, opp)
    ) {
      moves.push([rowOffset + 4, rowOffset + 2]);
    }
  }

  return moves;
}

export function applyMoveRaw(
  b: Board,
  [i, j]: Move,
  cs: CastlingRights,
): { b: Board; cs: CastlingRights } {
  const n = b.slice();
  const c = n[i];
  const p = c.toLowerCase();
  const s: CastlingRights = { ...cs };

  n[j] = c;
  n[i] = '.';

  if (p === 'p' && (j < 8 || j > 55)) {
    n[j] = pieceColor(c) === 'w' ? 'Q' : 'q';
  }
  if (p === 'k' && Math.abs(j - i) === 2) {
    if (j > i) {
      n[i + 1] = n[i + 3];
      n[i + 3] = '.';
    } else {
      n[i - 1] = n[i - 4];
      n[i - 4] = '.';
    }
  }

  const castleRules: Array<[number, Array<keyof CastlingRights>]> = [
    [60, ['K', 'Q']],
    [56, ['Q']],
    [63, ['K']],
    [4, ['k', 'q']],
    [0, ['q']],
    [7, ['k']],
  ];
  for (const [sq, keys] of castleRules) {
    if (i === sq || j === sq) {
      for (const k of keys) s[k] = 0;
    }
  }

  return { b: n, cs: s };
}

export function kingIndex(b: Board, t: Color): number {
  return b.indexOf(t === 'w' ? 'K' : 'k');
}

export function isInCheck(b: Board, t: Color): boolean {
  const kIdx = kingIndex(b, t);
  if (kIdx < 0) return false;
  return isSquareAttacked(b, kIdx, opponentOf(t));
}

export function generateLegalMoves(
  b: Board,
  t: Color,
  cs: CastlingRights,
): Move[] {
  return generatePseudoMoves(b, t, cs).filter(
    (m) => !isInCheck(applyMoveRaw(b, m, cs).b, t),
  );
}

function evaluateBoard(b: Board): number {
  let score = 0;
  for (let i = 0; i < 64; i++) {
    const c = b[i];
    if (c === '.') continue;
    const isWhite = pieceColor(c) === 'w';
    const p = c.toLowerCase();
    const r = i >> 3;
    const f = i & 7;
    let val = PIECE_VALUES[p] || 0;
    const center = 3.5 - Math.max(Math.abs(r - 3.5), Math.abs(f - 3.5));
    if (p === 'n' || p === 'b') val += center * 8;
    if (p === 'p') val += (isWhite ? 6 - r : r - 1) * 6 + center * 3;
    score += isWhite ? val : -val;
  }
  return score;
}

function negamax(
  b: Board,
  t: Color,
  cs: CastlingRights,
  depth: number,
  alpha: number,
  beta: number,
  mem: GrudgeMemory,
): number {
  if (!depth) return (t === 'w' ? 1 : -1) * evaluateBoard(b);

  const moves = generatePseudoMoves(b, t, cs);
  const seen = t === 'w' ? mem.seen[positionKey(b, t)] || {} : {};
  const movePriority = (m: Move): number =>
    (seen[String(m)] || 0) * 1e4 + (PIECE_VALUES[b[m[1]].toLowerCase()] || 0);
  moves.sort((a, z) => movePriority(z) - movePriority(a));

  let anyLegal = false;
  let a = alpha;
  for (const m of moves) {
    const next = applyMoveRaw(b, m, cs);
    if (isInCheck(next.b, t)) continue;
    anyLegal = true;
    const score = -negamax(next.b, opponentOf(t), next.cs, depth - 1, -beta, -a, mem);
    if (score > a) a = score;
    if (a >= beta) break;
  }

  if (!anyLegal) {
    return isInCheck(b, t) ? -99999 - depth : 0;
  }
  return a;
}

export function chooseAiMove(
  b: Board,
  cs: CastlingRights,
  mem: GrudgeMemory,
): Move | null {
  const legalMoves = generateLegalMoves(b, 'b', cs);
  if (legalMoves.length === 0) return null;

  const avoid = mem.avoid[positionKey(b, 'b')] || {};
  const depth = getSearchDepth(mem.losses);

  let bestMove: Move = legalMoves[0];
  let bestScore = -Infinity;

  for (const m of legalMoves) {
    const next = applyMoveRaw(b, m, cs);
    const penalty = (avoid[String(m)] || 0) * 150;
    const score =
      -negamax(next.b, 'w', next.cs, depth - 1, -Infinity, Infinity, mem) -
      penalty +
      Math.random() * 4;
    if (score > bestScore) {
      bestScore = score;
      bestMove = m;
    }
  }

  return bestMove;
}

export function squareName(idx: number): string {
  return 'abcdefgh'[idx & 7] + (8 - (idx >> 3));
}

export function executeMove(
  b: Board,
  turn: Color,
  cs: CastlingRights,
  move: Move,
): MoveResult {
  const isCastle =
    b[move[0]].toLowerCase() === 'k' && Math.abs(move[1] - move[0]) === 2;
  const pc = b[move[0]].toLowerCase();
  const captured = b[move[1]];
  const baseNotation = isCastle
    ? move[1] > move[0]
      ? 'O-O'
      : 'O-O-O'
    : (pc === 'p' ? '' : pc.toUpperCase()) +
      squareName(move[0]) +
      (captured !== '.' ? 'x' : '-') +
      squareName(move[1]) +
      (pc === 'p' && (move[1] < 8 || move[1] > 55) ? '=Q' : '');

  const next = applyMoveRaw(b, move, cs);
  const nextTurn = opponentOf(turn);
  const nextMoves = generateLegalMoves(next.b, nextTurn, next.cs);
  const check = isInCheck(next.b, nextTurn);
  const mate = nextMoves.length === 0 && check;
  const stalemate = nextMoves.length === 0 && !check;

  const suffix = check ? (mate ? '#' : '+') : '';

  return {
    board: next.b,
    castling: next.cs,
    notation: baseNotation + suffix,
    captured,
    isCastle,
    isCheck: check,
    isMate: mate,
    isStalemate: stalemate,
  };
}

export function getMaterialDiff(b: Board): {
  whiteCaptured: string[];
  blackCaptured: string[];
  advantage: number; // positive = white up
} {
  const startCounts: Record<string, number> = {
    p: 8,
    n: 2,
    b: 2,
    r: 2,
    q: 1,
  };
  const currentW: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0 };
  const currentB: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0 };
  let score = 0;

  for (const c of b) {
    if (c === '.') continue;
    const lower = c.toLowerCase();
    if (lower === 'k') continue;
    const val = PIECE_VALUES[lower] || 0;
    if (c === c.toUpperCase()) {
      currentW[lower] = (currentW[lower] || 0) + 1;
      score += val;
    } else {
      currentB[lower] = (currentB[lower] || 0) + 1;
      score -= val;
    }
  }

  const order = ['q', 'r', 'b', 'n', 'p'];
  const whiteCaptured: string[] = [];
  const blackCaptured: string[] = [];

  for (const p of order) {
    const missingB = Math.max(0, startCounts[p] - (currentB[p] || 0));
    for (let i = 0; i < missingB; i++) whiteCaptured.push(p);
    const missingW = Math.max(0, startCounts[p] - (currentW[p] || 0));
    for (let i = 0; i < missingW; i++) blackCaptured.push(p);
  }

  return {
    whiteCaptured,
    blackCaptured,
    advantage: Math.round(score / 100),
  };
}
