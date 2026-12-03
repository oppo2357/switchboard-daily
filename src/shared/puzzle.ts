import type { DailyPuzzle, Direction, TileKind, TileSpec } from './api';

export const GRID_SIZE = 5;
export const LAUNCH_EPOCH_UTC = Date.UTC(2026, 10, 1); // 2026-11-01

const DAILY_THEMES = [
  'Copper Exchange',
  'Signal Bridge',
  'Pulse Junction',
  'Meridian Line',
  'Relay Corridor',
  'Crosstalk Loop',
  'Amber Trunk',
  'Night Patchboard',
  'Frequency Lock',
  'Harmonic Split',
  'Substation Nine',
  'Carrier Wave',
  'Duplex Array',
  'Shunt Matrix',
  'Echo Terminal',
  'Capacitor Run',
  'Backbone Shift',
  'Beacon Circuit',
  'Voltage Spine',
  'Parallel Feed',
  'Circuit Zero',
  'Direct Line',
  'Resonant Grid',
  'Twin Relay',
  'Switchyard Alpha',
  'Signal Arcade',
  'Phase Coupler',
  'Brass Terminal',
];

const BASE_PORTS: Record<TileKind, readonly Direction[]> = {
  source: [1], // East at rot=0
  target: [3], // West at rot=0
  straight: [0, 2], // N-S at rot=0
  corner: [0, 1], // N-E at rot=0
  tee: [0, 1, 2], // N-E-S at rot=0
  cross: [0, 1, 2, 3],
  block: [],
};

const DR = [-1, 0, 1, 0] as const;
const DC = [0, 1, 0, -1] as const;

export function oppositeDir(d: Direction): Direction {
  const opp = (d + 2) % 4;
  if (opp === 0) return 0;
  if (opp === 1) return 1;
  if (opp === 2) return 2;
  return 3;
}

export function rotateDir(d: Direction, rot: number): Direction {
  const r = (((d + rot) % 4) + 4) % 4;
  if (r === 0) return 0;
  if (r === 1) return 1;
  if (r === 2) return 2;
  return 3;
}

export function getTilePorts(kind: TileKind, rotation: number): Direction[] {
  const base = BASE_PORTS[kind];
  return base.map((d) => rotateDir(d, rotation));
}

export function getRotationalPeriod(kind: TileKind): number {
  if (kind === 'straight') return 2;
  if (kind === 'corner' || kind === 'tee') return 4;
  return 1;
}

export function clicksToMatch(kind: TileKind, fromRot: number, toRot: number): number {
  const period = getRotationalPeriod(kind);
  if (period === 1) return 0;
  const a = ((fromRot % period) + period) % period;
  const b = ((toRot % period) + period) % period;
  return (b - a + period) % period;
}

export type CircuitEvaluation = {
  energized: boolean[];
  depth: number[];
  targetEnergized: boolean;
  relaysTotal: number;
  relaysEnergized: number;
  solved: boolean;
};

export function evaluateCircuit(tiles: readonly TileSpec[], size = GRID_SIZE): CircuitEvaluation {
  const n = size * size;
  const energized = Array.from({ length: n }, () => false);
  const depth = Array.from({ length: n }, () => -1);
  const sourceIdx = tiles.findIndex((t) => t.kind === 'source');
  if (sourceIdx >= 0) {
    const queue: number[] = [sourceIdx];
    energized[sourceIdx] = true;
    depth[sourceIdx] = 0;
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      if (cur === undefined) break;
      const curTile = tiles[cur];
      if (!curTile) continue;
      const curDepth = depth[cur] ?? 0;
      const r = Math.floor(cur / size);
      const c = cur % size;
      const ports = getTilePorts(curTile.kind, curTile.rotation);
      for (const dir of ports) {
        const nr = r + (DR[dir] ?? 0);
        const nc = c + (DC[dir] ?? 0);
        if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
        const ni = nr * size + nc;
        if (energized[ni]) continue;
        const nextTile = tiles[ni];
        if (!nextTile) continue;
        const nextPorts = getTilePorts(nextTile.kind, nextTile.rotation);
        if (nextPorts.includes(oppositeDir(dir))) {
          energized[ni] = true;
          depth[ni] = curDepth + 1;
          queue.push(ni);
        }
      }
    }
  }

  let targetEnergized = false;
  let relaysTotal = 0;
  let relaysEnergized = 0;

  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    if (!t) continue;
    if (t.kind === 'target' && energized[i]) {
      targetEnergized = true;
    }
    if (t.relay) {
      relaysTotal += 1;
      if (energized[i]) relaysEnergized += 1;
    }
  }

  return {
    energized,
    depth,
    targetEnergized,
    relaysTotal,
    relaysEnergized,
    solved: targetEnergized && relaysEnergized === relaysTotal,
  };
}

function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dirsToTile(dirs: Direction[]): { kind: TileKind; rotation: number } {
  const unique = Array.from(new Set(dirs)).sort((a, b) => a - b);
  if (unique.length === 4) {
    return { kind: 'cross', rotation: 0 };
  }
  if (unique.length === 3) {
    for (let rot = 0; rot < 4; rot++) {
      const p = getTilePorts('tee', rot).sort((a, b) => a - b);
      if (p.length === 3 && p[0] === unique[0] && p[1] === unique[1] && p[2] === unique[2]) {
        return { kind: 'tee', rotation: rot };
      }
    }
  }
  if (unique.length === 2) {
    const d0 = unique[0];
    const d1 = unique[1];
    if (d0 !== undefined && d1 !== undefined && oppositeDir(d0) === d1) {
      return { kind: 'straight', rotation: d0 === 0 ? 0 : 1 };
    }
    for (let rot = 0; rot < 4; rot++) {
      const p = getTilePorts('corner', rot).sort((a, b) => a - b);
      if (p.length === 2 && p[0] === unique[0] && p[1] === unique[1]) {
        return { kind: 'corner', rotation: rot };
      }
    }
  }
  return { kind: 'straight', rotation: 0 };
}

export function getUtcDateKey(date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getPuzzleNumberForDate(dateKey: string): number {
  const parts = dateKey.split('-').map((x) => Number.parseInt(x, 10));
  const y = parts[0] ?? 2026;
  const m = (parts[1] ?? 11) - 1;
  const d = parts[2] ?? 1;
  const ts = Date.UTC(y, m, d);
  const diffDays = Math.floor((ts - LAUNCH_EPOCH_UTC) / 86_400_000);
  return Math.max(1, diffDays + 1);
}

export function getRecentDateKeys(todayKey: string, count = 7): string[] {
  const parts = todayKey.split('-').map((x) => Number.parseInt(x, 10));
  const baseMs = Date.UTC(parts[0] ?? 2026, (parts[1] ?? 11) - 1, parts[2] ?? 1);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(getUtcDateKey(new Date(baseMs - i * 86_400_000)));
  }
  return out;
}

function getNeighbor(idx: number, dir: Direction, size: number): number | null {
  const r = Math.floor(idx / size);
  const c = idx % size;
  const nr = r + (DR[dir] ?? 0);
  const nc = c + (DC[dir] ?? 0);
  if (nr < 0 || nr >= size || nc < 0 || nc >= size) return null;
  return nr * size + nc;
}

export function generateDailyPuzzle(
  dateKey: string,
  options?: { salt?: string; titleOverride?: string; author?: string; customId?: string }
): DailyPuzzle {
  const size = GRID_SIZE;
  const n = size * size;
  const puzzleNumber = getPuzzleNumberForDate(dateKey);
  const rng = mulberry32(hashSeed(`switchboard-v1:${dateKey}:${options?.salt ?? 'daily'}`));

  const dayOfWeek = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  const difficulty: DailyPuzzle['difficulty'] =
    dayOfWeek === 0 || dayOfWeek === 6 ? 'Master' : dayOfWeek >= 3 ? 'Tactician' : 'Standard';
  const targetPathMin = difficulty === 'Master' ? 11 : difficulty === 'Tactician' ? 9 : 8;
  const targetBlocks = difficulty === 'Master' ? 3 : 4;

  // Choose source on left column and target on right column
  const sourceRow = Math.floor(rng() * size);
  const targetRow = Math.floor(rng() * size);
  const sourceIdx = sourceRow * size;
  const targetIdx = targetRow * size + (size - 1);

  // Carve a scenic non-self-intersecting path from sourceIdx to targetIdx via single randomized DFS
  let bestPath: number[] = [];
  {
    const visited = new Set<number>([sourceIdx]);
    const path: number[] = [sourceIdx];
    const dfs = (cur: number): boolean => {
      if (cur === targetIdx) {
        return path.length >= targetPathMin;
      }
      const dirs: Direction[] = [0, 1, 2, 3];
      for (let i = dirs.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = dirs[i];
        dirs[i] = dirs[j] ?? 0;
        dirs[j] = tmp ?? 0;
      }
      for (const d of dirs) {
        const nxt = getNeighbor(cur, d, size);
        if (nxt === null || visited.has(nxt)) continue;
        if (nxt === targetIdx && path.length + 1 < targetPathMin) continue;
        visited.add(nxt);
        path.push(nxt);
        if (dfs(nxt)) return true;
        path.pop();
        visited.delete(nxt);
      }
      return false;
    };

    if (dfs(sourceIdx)) {
      bestPath = path;
    }
  }

  // Fallback guaranteed path if DFS didn't reach targetPathMin
  if (bestPath.length === 0) {
    const path: number[] = [];
    for (let c = 0; c < size; c++) path.push(sourceRow * size + c);
    let r = sourceRow;
    while (r !== targetRow) {
      r += r < targetRow ? 1 : -1;
      path.push(r * size + (size - 1));
    }
    bestPath = path;
  }

  // Record adjacency edges for solution circuit
  const adj = Array.from({ length: n }, () => new Set<Direction>());
  const inCircuit = new Set<number>(bestPath);

  for (let i = 0; i < bestPath.length - 1; i++) {
    const a = bestPath[i];
    const b = bestPath[i + 1];
    if (a === undefined || b === undefined) continue;
    for (const d of [0, 1, 2, 3] as const) {
      if (getNeighbor(a, d, size) === b) {
        adj[a]?.add(d);
        adj[b]?.add(oppositeDir(d));
      }
    }
  }

  // Carve a short relay branch off the main path and include both spur1 and spur2 cleanly in-circuit
  const relayIndices = new Set<number>();
  if (bestPath.length >= 5) {
    const mainRelayIdx = bestPath[Math.floor(bestPath.length / 2)];
    if (mainRelayIdx !== undefined && mainRelayIdx !== sourceIdx && mainRelayIdx !== targetIdx) {
      relayIndices.add(mainRelayIdx);
    }

    const branchCandidates = bestPath.slice(2, bestPath.length - 2);
    for (const anchor of branchCandidates) {
      if ((adj[anchor]?.size ?? 0) >= 3) continue;
      for (const d of [0, 1, 2, 3] as const) {
        const spur1 = getNeighbor(anchor, d, size);
        if (spur1 === null || inCircuit.has(spur1)) continue;
        let spur2: number | null = null;
        let d2Found: Direction | null = null;
        for (const d2 of [0, 1, 2, 3] as const) {
          const cand = getNeighbor(spur1, d2, size);
          if (cand !== null && !inCircuit.has(cand) && cand !== anchor) {
            spur2 = cand;
            d2Found = d2;
            break;
          }
        }
        if (spur2 !== null && d2Found !== null) {
          adj[anchor]?.add(d);
          adj[spur1]?.add(oppositeDir(d));
          adj[spur1]?.add(d2Found);
          adj[spur2]?.add(oppositeDir(d2Found));
          // Keep spur2 as a clean conductive straight/corner extension in-circuit
          adj[spur2]?.add(d2Found);
          inCircuit.add(spur1);
          inCircuit.add(spur2);
          relayIndices.add(spur1);
          break;
        }
      }
      if (relayIndices.size >= 2) break;
    }
  }

  // Build solved board first
  const tiles: TileSpec[] = [];
  let blocksPlaced = 0;

  for (let i = 0; i < n; i++) {
    if (i === sourceIdx) {
      const outDir = Array.from(adj[i] ?? [])[0] ?? 1;
      const rot = (outDir - 1 + 4) % 4;
      tiles.push({
        kind: 'source',
        rotation: rot,
        locked: true,
        solutionRotation: rot,
        inSolution: true,
      });
      continue;
    }

    if (i === targetIdx) {
      const inDir = Array.from(adj[i] ?? [])[0] ?? 3;
      const rot = (inDir - 3 + 4) % 4;
      tiles.push({
        kind: 'target',
        rotation: rot,
        locked: true,
        solutionRotation: rot,
        inSolution: true,
      });
      continue;
    }

    if (inCircuit.has(i)) {
      const dirs = Array.from(adj[i] ?? []);
      const { kind, rotation } = dirsToTile(dirs);
      tiles.push({
        kind,
        rotation,
        locked: kind === 'cross',
        relay: relayIndices.has(i),
        solutionRotation: rotation,
        inSolution: true,
      });
      continue;
    }

    const roll = rng();
    if (blocksPlaced < targetBlocks && roll < 0.34) {
      blocksPlaced += 1;
      tiles.push({
        kind: 'block',
        rotation: 0,
        locked: true,
        solutionRotation: 0,
        inSolution: false,
      });
    } else {
      const decoyKinds: TileKind[] = ['corner', 'straight', 'corner', 'tee'];
      const kind = decoyKinds[Math.floor(rng() * decoyKinds.length)] ?? 'corner';
      const rot = Math.floor(rng() * getRotationalPeriod(kind));
      tiles.push({
        kind,
        rotation: rot,
        locked: false,
        solutionRotation: rot,
        inSolution: false,
      });
    }
  }

  // Scramble rotatable solution tiles so puzzle starts unsolved and has crisp par
  let par = 0;
  const circuitRotatables = tiles
    .map((t, idx) => ({ t, idx }))
    .filter(({ t }) => t.inSolution && !t.locked && getRotationalPeriod(t.kind) > 1);

  for (const { t } of circuitRotatables) {
    const period = getRotationalPeriod(t.kind);
    const shouldScramble = rng() < 0.78;
    if (!shouldScramble) continue;
    const offset = period === 2 ? 1 : 1 + Math.floor(rng() * 3);
    t.rotation = (t.solutionRotation + offset) % period;
    par += clicksToMatch(t.kind, t.rotation, t.solutionRotation);
  }

  if (evaluateCircuit(tiles, size).solved || par < 5) {
    par = 0;
    for (const { t } of circuitRotatables) {
      const period = getRotationalPeriod(t.kind);
      const offset = period === 2 ? 1 : 1 + Math.floor(rng() * 2);
      t.rotation = (t.solutionRotation + offset) % period;
      par += clicksToMatch(t.kind, t.rotation, t.solutionRotation);
    }
  }

  const theme = DAILY_THEMES[(puzzleNumber - 1) % DAILY_THEMES.length] ?? 'Copper Exchange';

  return {
    dateKey,
    puzzleNumber,
    title: options?.titleOverride ?? theme,
    difficulty,
    size,
    par: Math.max(1, par),
    tiles,
    ...(options?.author !== undefined ? { author: options.author } : {}),
    ...(options?.customId !== undefined ? { customId: options.customId } : {}),
  };
}

export function applySolvedState(puzzle: DailyPuzzle): TileSpec[] {
  return puzzle.tiles.map((t) => ({ ...t, rotation: t.solutionRotation }));
}

export function getMedalForMoves(
  moves: number,
  par: number,
  hintsUsed = 0
): 'PAR' | 'SILVER' | 'SOLVED' {
  if (hintsUsed > 0) {
    return moves <= par + 2 ? 'SILVER' : 'SOLVED';
  }
  if (moves <= par) return 'PAR';
  if (moves <= par + 2) return 'SILVER';
  return 'SOLVED';
}

export type ReplayVerification = {
  solved: boolean;
  moves: number;
  rotatedTileCounts: number[];
  efficiencySparkline: string;
};

export function replayAndVerifySolve(
  puzzle: DailyPuzzle,
  rotations: readonly number[]
): ReplayVerification {
  const n = puzzle.size * puzzle.size;
  const tiles = puzzle.tiles.map((t) => ({ ...t }));
  const rotatedTileCounts = Array.from({ length: n }, () => 0);
  const stepMarks: string[] = [];

  let prevEval = evaluateCircuit(tiles, puzzle.size);

  for (const rawIdx of rotations) {
    if (!Number.isInteger(rawIdx)) {
      return { solved: false, moves: 0, rotatedTileCounts, efficiencySparkline: '' };
    }
    const isUndo = rawIdx < 0;
    const tileIdx = isUndo ? -rawIdx - 1 : rawIdx;
    if (tileIdx < 0 || tileIdx >= n) {
      return { solved: false, moves: 0, rotatedTileCounts, efficiencySparkline: '' };
    }
    const tile = tiles[tileIdx];
    if (!tile || tile.locked) continue;
    const period = getRotationalPeriod(tile.kind);
    if (period <= 1) continue;

    const beforeDist = tile.inSolution
      ? clicksToMatch(tile.kind, tile.rotation, tile.solutionRotation)
      : 0;
    tile.rotation = isUndo ? (tile.rotation + period - 1) % period : (tile.rotation + 1) % period;
    const afterDist = tile.inSolution
      ? clicksToMatch(tile.kind, tile.rotation, tile.solutionRotation)
      : 0;
    rotatedTileCounts[tileIdx] = (rotatedTileCounts[tileIdx] ?? 0) + 1;

    const nextEval = evaluateCircuit(tiles, puzzle.size);
    if (nextEval.solved) {
      stepMarks.push('🟢');
      prevEval = nextEval;
      break;
    } else if (nextEval.relaysEnergized > prevEval.relaysEnergized) {
      stepMarks.push('⚡');
    } else if (!isUndo && tile.inSolution && afterDist < beforeDist) {
      stepMarks.push('🟧');
    } else {
      stepMarks.push('⬜');
    }
    prevEval = nextEval;
  }

  return {
    solved: prevEval.solved,
    moves: stepMarks.length,
    rotatedTileCounts,
    efficiencySparkline: buildSpoilerFreeSparkline(stepMarks),
  };
}

/**
 * Truly spoiler-free share card: encodes move-by-move signal efficiency
 * WITHOUT leaking any spatial tile coordinates from the 5x5 solution route.
 */
export function buildSpoilerFreeSparkline(stepMarks: readonly string[]): string {
  if (stepMarks.length === 0) return '🟢';
  const rows: string[] = [];
  const rowWidth = 10;
  for (let i = 0; i < stepMarks.length; i += rowWidth) {
    rows.push(stepMarks.slice(i, i + rowWidth).join(''));
  }
  return rows.join('\n');
}

export function computePercentileBeat(
  histogram: Record<string, number>,
  moves: number
): number | null {
  let total = 0;
  let worse = 0;
  for (const [k, count] of Object.entries(histogram)) {
    const m = Number.parseInt(k, 10);
    if (!Number.isFinite(m) || count <= 0) continue;
    total += count;
    if (m > moves) worse += count;
  }
  if (total <= 1) return null;
  return Math.round((worse / (total - 1)) * 100);
}

export function formatRedditShareComment(params: {
  puzzleNumber: number;
  boardTitle: string;
  moves: number;
  par: number;
  timeSec: number;
  streak: number;
  hintsUsed?: number;
  sparkline: string;
  percentileBeat?: number | null;
  subredditName?: string;
}): string {
  const medal = getMedalForMoves(params.moves, params.par, params.hintsUsed ?? 0);
  const badge =
    medal === 'PAR'
      ? '⚡ PAR CIRCUIT'
      : medal === 'SILVER'
      ? '🟠 CLEAN ROUTE'
      : '🟢 CIRCUIT CLOSED';
  const streakPart = params.streak > 0 ? ` · 🔥 ${params.streak}-day streak` : '';
  const pctPart =
    params.percentileBeat !== null && params.percentileBeat !== undefined
      ? ` · Beat ${params.percentileBeat}% of ${params.subredditName ? `r/${params.subredditName.replace(/^r\//, '')}` : 'operators'}`
      : '';
  const hintPart = (params.hintsUsed ?? 0) > 0 ? ` · ${params.hintsUsed} hint` : '';
  return [
    `**SWITCHBOARD #${params.puzzleNumber}** — *${params.boardTitle}*`,
    `${badge} · **${params.moves}/${params.par} moves** · ${params.timeSec}s${hintPart}${streakPart}${pctPart}`,
    '',
    '```',
    params.sparkline,
    '```',
    `*(🟧 = on-line · ⚡ = relay lock · ⬜ = off-line · 🟢 = circuit closed — zero board spoilers)*`,
    `Can you solve **#${params.puzzleNumber}** in Par (${params.par}) or fewer?`,
  ].join('\n');
}
