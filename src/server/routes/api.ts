import { Hono } from 'hono';
import { context, redis, reddit } from '@devvit/web/server';
import type {
  CommunityBoardSummary,
  ForgeBoardRequest,
  ForgeBoardResponse,
  InitGameResponse,
  LeaderboardEntry,
  PlayerDailyRecord,
  ShareScoreRequest,
  ShareScoreResponse,
  SubmitSolveRequest,
  SubmitSolveResponse,
  SubredditDayStats,
} from '../../shared/api';
import {
  computePercentileBeat,
  formatRedditShareComment,
  generateDailyPuzzle,
  getMedalForMoves,
  getPuzzleNumberForDate,
  getRecentDateKeys,
  getUtcDateKey,
  replayAndVerifySolve,
} from '../../shared/puzzle';

type ErrorResponse = {
  status: 'error';
  message: string;
};

export const api = new Hono();

const BLOCKED_TITLE_RE =
  /(https?:\/\/|www\.|discord\.gg|\bfuck\b|\bshit\b|\bslur\b|\bnazi\b|\bporn\b|\bscam\b)/i;

function isPreviousUtcDay(prevDateKey: string, currentDateKey: string): boolean {
  const prevMs = Date.parse(`${prevDateKey}T00:00:00Z`);
  const curMs = Date.parse(`${currentDateKey}T00:00:00Z`);
  if (Number.isNaN(prevMs) || Number.isNaN(curMs)) return false;
  return Math.round((curMs - prevMs) / 86_400_000) === 1;
}

async function loadMoveHistogram(dateKey: string): Promise<Record<string, number>> {
  const raw = await redis.hGetAll(`sb:hist:${dateKey}`);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const n = Number.parseInt(v ?? '0', 10);
    if (Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}

async function loadDayStats(dateKey: string): Promise<SubredditDayStats> {
  const key = `sb:stats:${dateKey}`;
  const [raw, moveHistogram] = await Promise.all([
    redis.hGetAll(key),
    loadMoveHistogram(dateKey),
  ]);
  const totalSolves = Number.parseInt(raw.totalSolves ?? '0', 10) || 0;
  const parSolves = Number.parseInt(raw.parSolves ?? '0', 10) || 0;
  const totalMoves = Number.parseInt(raw.totalMoves ?? '0', 10) || 0;

  let hottestTileIndex: number | null = null;
  let hottestCount = 0;
  for (let i = 0; i < 25; i++) {
    const cnt = Number.parseInt(raw[`tile_${i}`] ?? '0', 10) || 0;
    if (cnt > hottestCount) {
      hottestCount = cnt;
      hottestTileIndex = i;
    }
  }

  return {
    dateKey,
    puzzleNumber: getPuzzleNumberForDate(dateKey),
    totalSolves,
    parSolves,
    avgMoves: totalSolves > 0 ? Math.round((totalMoves / totalSolves) * 10) / 10 : 0,
    hottestTileIndex,
    moveHistogram,
  };
}

async function loadLeaderboard(dateKey: string): Promise<LeaderboardEntry[]> {
  const zKey = `sb:lb:${dateKey}`;
  const metaKey = `sb:lbmeta:${dateKey}`;
  const top = await redis.zRange(zKey, 0, 9, { by: 'rank' });
  if (top.length === 0) return [];
  const allMeta = await redis.hGetAll(metaKey);

  const out: LeaderboardEntry[] = [];
  for (const row of top) {
    const rawJson = allMeta[row.member];
    if (!rawJson) continue;
    try {
      const parsed: unknown = JSON.parse(rawJson);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'username' in parsed &&
        'moves' in parsed &&
        'timeSec' in parsed &&
        'par' in parsed &&
        'medal' in parsed &&
        'solvedAt' in parsed
      ) {
        out.push(parsed as LeaderboardEntry);
      }
    } catch {
      // Ignore malformed legacy entry
    }
  }
  return out;
}

async function loadCommunityBoards(): Promise<CommunityBoardSummary[]> {
  const [raw, playsMap] = await Promise.all([
    redis.get('sb:community:boards'),
    redis.hGetAll('sb:cb:plays'),
  ]);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return (parsed as CommunityBoardSummary[]).slice(0, 12).map((b) => {
        const atomicPlays = Number.parseInt(playsMap[b.id] ?? '', 10);
        return {
          ...b,
          plays: Number.isFinite(atomicPlays) ? Math.max(b.plays, atomicPlays) : b.plays,
        };
      });
    }
  } catch {
    return [];
  }
  return [];
}

async function loadPlayerProfile(
  username: string,
  todayKey: string
): Promise<{
  streak: number;
  bestStreak: number;
  totalSolved: number;
  lastSolvedDate: string;
}> {
  const raw = await redis.hGetAll(`sb:user:${username}`);
  const storedStreak = Number.parseInt(raw.streak ?? '0', 10) || 0;
  const bestStreak = Number.parseInt(raw.bestStreak ?? '0', 10) || 0;
  const totalSolved = Number.parseInt(raw.totalSolved ?? '0', 10) || 0;
  const lastSolvedDate = raw.lastSolvedDate ?? '';
  const streakActive =
    lastSolvedDate === todayKey || isPreviousUtcDay(lastSolvedDate, todayKey);
  return {
    streak: streakActive ? storedStreak : 0,
    bestStreak,
    totalSolved,
    lastSolvedDate,
  };
}

async function loadPlayerDayRecord(
  username: string,
  dateKey: string
): Promise<PlayerDailyRecord | null> {
  const raw = await redis.get(`sb:rec:${dateKey}:${username}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

api.get('/init', async (c) => {
  const { postId, subredditName } = context;
  const todayKey = getUtcDateKey();
  const recentArchiveKeys = getRecentDateKeys(todayKey, 7);
  const requestedDate = c.req.query('date');
  const activeDateKey =
    requestedDate && recentArchiveKeys.includes(requestedDate) ? requestedDate : todayKey;

  try {
    const currentUsername = await reddit.getCurrentUsername();
    const isGuest = !currentUsername;
    const username = currentUsername ?? 'guest';
    const puzzle = generateDailyPuzzle(activeDateKey);

    const [stats, leaderboard, playerRecord, profile, communityBoards] = await Promise.all([
      loadDayStats(activeDateKey),
      loadLeaderboard(activeDateKey),
      isGuest ? Promise.resolve(null) : loadPlayerDayRecord(username, activeDateKey),
      isGuest
        ? Promise.resolve({ streak: 0, bestStreak: 0, totalSolved: 0, lastSolvedDate: '' })
        : loadPlayerProfile(username, todayKey),
      loadCommunityBoards(),
    ]);

    return c.json<InitGameResponse>({
      username,
      isGuest,
      subredditName: subredditName ?? 'switchboard',
      postId: postId ?? 'local-post',
      todayKey,
      puzzle,
      stats,
      leaderboard,
      playerRecord,
      streak: profile.streak,
      bestStreak: profile.bestStreak,
      totalSolved: profile.totalSolved,
      recentArchiveKeys,
      communityBoards,
    });
  } catch (error) {
    console.error('Switchboard /api/init error:', error);
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to initialize Switchboard',
      },
      500
    );
  }
});

api.post('/solve', async (c) => {
  try {
    const body = await c.req.json<SubmitSolveRequest>();
    const currentUsername = await reddit.getCurrentUsername();
    const todayKey = getUtcDateKey();
    const recentKeys = getRecentDateKeys(todayKey, 7);
    const rotations = Array.isArray(body.rotations) ? body.rotations : [];
    if (rotations.length === 0 || rotations.length > 500) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'Invalid move sequence submitted' },
        400
      );
    }

    const rawTime = Number(body.timeSec);
    const timeSec = Number.isFinite(rawTime) ? Math.max(1, Math.min(86400, Math.floor(rawTime))) : 1;
    const rawHints = Number(body.hintsUsed);
    const hintsUsed = Number.isFinite(rawHints) ? Math.max(0, Math.min(50, Math.floor(rawHints))) : 0;

    // Community board solve verification + atomic play count
    if (body.customId) {
      const boards = await loadCommunityBoards();
      const targetBoard = boards.find((b) => b.id === body.customId);
      if (!targetBoard) {
        return c.json<ErrorResponse>({ status: 'error', message: 'Community board not found' }, 404);
      }
      const verified = replayAndVerifySolve(targetBoard.puzzle, rotations);
      if (!verified.solved || verified.moves <= 0) {
        return c.json<ErrorResponse>(
          { status: 'error', message: 'Submitted move sequence does not solve this board' },
          400
        );
      }
      const medal = getMedalForMoves(verified.moves, targetBoard.puzzle.par, hintsUsed);
      if (currentUsername) {
        const playGuardKey = `sb:cb:played:${body.customId}:${currentUsername}`;
        const alreadyPlayed = await redis.get(playGuardKey);
        if (!alreadyPlayed) {
          await redis.set(playGuardKey, '1');
          await redis.hIncrBy('sb:cb:plays', body.customId, 1);
        }
      }
      const [stats, leaderboard, profile] = await Promise.all([
        loadDayStats(todayKey),
        loadLeaderboard(todayKey),
        currentUsername
          ? loadPlayerProfile(currentUsername, todayKey)
          : Promise.resolve({ streak: 0, bestStreak: 0, totalSolved: 0, lastSolvedDate: '' }),
      ]);
      return c.json<SubmitSolveResponse>({
        ok: true,
        record: {
          dateKey: targetBoard.puzzle.dateKey,
          solved: true,
          moves: verified.moves,
          timeSec,
          hintsUsed,
          medal,
          sharedToComments: false,
          efficiencySparkline: verified.efficiencySparkline,
          percentileBeat: null,
        },
        streak: profile.streak,
        bestStreak: profile.bestStreak,
        totalSolved: profile.totalSolved,
        stats,
        leaderboard,
      });
    }

    // Daily board: strictly validate dateKey within 7-day archive window
    const dateKey = typeof body.dateKey === 'string' && recentKeys.includes(body.dateKey)
      ? body.dateKey
      : '';
    if (!dateKey) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'Invalid or expired puzzle date' },
        400
      );
    }

    const canonicalPuzzle = generateDailyPuzzle(dateKey);
    const verified = replayAndVerifySolve(canonicalPuzzle, rotations);
    if (!verified.solved || verified.moves <= 0) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'Submitted move sequence does not solve the circuit' },
        400
      );
    }

    const par = canonicalPuzzle.par;
    const moves = verified.moves;
    const medal = getMedalForMoves(moves, par, hintsUsed);

    // Guest users: return verified local result without polluting Redis leaderboard or shared stats
    if (!currentUsername) {
      const [stats, leaderboard] = await Promise.all([
        loadDayStats(dateKey),
        loadLeaderboard(dateKey),
      ]);
      return c.json<SubmitSolveResponse>({
        ok: true,
        record: {
          dateKey,
          solved: true,
          moves,
          timeSec,
          hintsUsed,
          medal,
          sharedToComments: false,
          efficiencySparkline: verified.efficiencySparkline,
          percentileBeat: computePercentileBeat(stats.moveHistogram, moves),
        },
        streak: 0,
        bestStreak: 0,
        totalSolved: 0,
        stats,
        leaderboard,
      });
    }

    const username = currentUsername;
    const profile = await loadPlayerProfile(username, todayKey);
    const existing = await loadPlayerDayRecord(username, dateKey);

    // Enforce one official attempt per daily board (prevents replay-farming PAR after seeing solution)
    if (existing && existing.solved) {
      const [stats, leaderboard] = await Promise.all([
        loadDayStats(dateKey),
        loadLeaderboard(dateKey),
      ]);
      return c.json<SubmitSolveResponse>({
        ok: true,
        alreadySolved: true,
        record: {
          ...existing,
          percentileBeat: computePercentileBeat(stats.moveHistogram, existing.moves),
        },
        streak: profile.streak,
        bestStreak: profile.bestStreak,
        totalSolved: profile.totalSolved,
        stats,
        leaderboard,
      });
    }

    const statsKey = `sb:stats:${dateKey}`;
    await redis.hIncrBy(statsKey, 'totalSolves', 1);
    await redis.hIncrBy(statsKey, 'totalMoves', moves);
    await redis.hIncrBy(`sb:hist:${dateKey}`, String(moves), 1);
    if (medal === 'PAR') {
      await redis.hIncrBy(statsKey, 'parSolves', 1);
    }
    for (let i = 0; i < Math.min(25, verified.rotatedTileCounts.length); i++) {
      const clicks = verified.rotatedTileCounts[i] ?? 0;
      if (clicks > 0) {
        await redis.hIncrBy(statsKey, `tile_${i}`, clicks);
      }
    }

    const nextTotal = profile.totalSolved + 1;
    let nextStreak = profile.streak;
    let nextBest = profile.bestStreak;

    if (dateKey === todayKey) {
      if (profile.lastSolvedDate === todayKey) {
        nextStreak = Math.max(1, profile.streak);
      } else if (isPreviousUtcDay(profile.lastSolvedDate, todayKey)) {
        nextStreak = profile.streak + 1;
      } else {
        nextStreak = 1;
      }
      nextBest = Math.max(profile.bestStreak, nextStreak);
      await redis.hSet(`sb:user:${username}`, {
        streak: String(nextStreak),
        bestStreak: String(nextBest),
        totalSolved: String(nextTotal),
        lastSolvedDate: todayKey,
      });
    } else {
      await redis.hSet(`sb:user:${username}`, {
        totalSolved: String(nextTotal),
      });
    }

    const [stats, leaderboardAfter] = await Promise.all([
      loadDayStats(dateKey),
      (async () => {
        const compositeScore = moves * 10000 + Math.min(9999, timeSec);
        await redis.zAdd(`sb:lb:${dateKey}`, { member: username, score: compositeScore });
        const lbEntry: LeaderboardEntry = {
          username,
          moves,
          timeSec,
          par,
          medal,
          solvedAt: new Date().toISOString(),
        };
        await redis.hSet(`sb:lbmeta:${dateKey}`, {
          [username]: JSON.stringify(lbEntry),
        });
        return loadLeaderboard(dateKey);
      })(),
    ]);

    const record: PlayerDailyRecord = {
      dateKey,
      solved: true,
      moves,
      timeSec,
      hintsUsed,
      medal,
      sharedToComments: false,
      efficiencySparkline: verified.efficiencySparkline,
      percentileBeat: computePercentileBeat(stats.moveHistogram, moves),
    };
    await redis.set(`sb:rec:${dateKey}:${username}`, JSON.stringify(record));

    return c.json<SubmitSolveResponse>({
      ok: true,
      record,
      streak: nextStreak,
      bestStreak: nextBest,
      totalSolved: nextTotal,
      stats,
      leaderboard: leaderboardAfter,
    });
  } catch (error) {
    console.error('Switchboard /api/solve error:', error);
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to save solve',
      },
      400
    );
  }
});

api.post('/share', async (c) => {
  const { postId, subredditName } = context;
  if (!postId) {
    return c.json<ErrorResponse>(
      { status: 'error', message: 'Cannot comment outside a Reddit post context' },
      400
    );
  }
  try {
    const username = await reddit.getCurrentUsername();
    if (!username) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'Log in to Reddit to post your scorecard comment' },
        401
      );
    }

    const body = await c.req.json<ShareScoreRequest>();
    const todayKey = getUtcDateKey();
    const recentKeys = getRecentDateKeys(todayKey, 7);
    const dateKey = typeof body.dateKey === 'string' && recentKeys.includes(body.dateKey)
      ? body.dateKey
      : '';
    if (!dateKey) {
      return c.json<ErrorResponse>({ status: 'error', message: 'Invalid puzzle date' }, 400);
    }

    const existing = await loadPlayerDayRecord(username, dateKey);
    if (!existing || !existing.solved) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'Solve this board before sharing to comments' },
        400
      );
    }
    if (existing.sharedToComments) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'Scorecard already shared to comments for this board' },
        409
      );
    }

    const [profile, stats] = await Promise.all([
      loadPlayerProfile(username, todayKey),
      loadDayStats(dateKey),
    ]);
    const puzzle = generateDailyPuzzle(dateKey);

    const text = formatRedditShareComment({
      puzzleNumber: puzzle.puzzleNumber,
      boardTitle: puzzle.title,
      moves: existing.moves,
      par: puzzle.par,
      timeSec: existing.timeSec,
      streak: profile.streak,
      hintsUsed: existing.hintsUsed,
      sparkline: existing.efficiencySparkline ?? '🟢',
      percentileBeat: computePercentileBeat(stats.moveHistogram, existing.moves),
      subredditName: subredditName ?? 'switchboard',
    });

    const comment = await reddit.submitComment({
      id: postId,
      text,
      runAs: 'USER',
    });

    await redis.set(
      `sb:rec:${dateKey}:${username}`,
      JSON.stringify({ ...existing, sharedToComments: true })
    );

    return c.json<ShareScoreResponse>({
      ok: true,
      commentId: comment.id,
      message: 'Posted verified spoiler-free circuit card to comments!',
    });
  } catch (error) {
    console.error('Switchboard /api/share error:', error);
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to post comment',
      },
      400
    );
  }
});

api.post('/forge', async (c) => {
  try {
    const username = await reddit.getCurrentUsername();
    if (!username) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'Log in to Reddit to publish a community board' },
        401
      );
    }

    const body = await c.req.json<ForgeBoardRequest>();
    const cleanTitle = (body.title ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 36);
    if (cleanTitle.length < 3) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'Board title must be at least 3 characters' },
        400
      );
    }
    if (BLOCKED_TITLE_RE.test(cleanTitle)) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'Board title contains disallowed links or words' },
        400
      );
    }

    const todayKey = getUtcDateKey();
    const rateKey = `sb:forge:${todayKey}:${username}`;
    const alreadyForged = await redis.get(rateKey);
    if (alreadyForged) {
      return c.json<ErrorResponse>(
        { status: 'error', message: 'You can forge 1 community board per day (UTC)' },
        429
      );
    }

    const safeSeed = Number.isFinite(Number(body.seedOffset))
      ? Math.abs(Math.floor(Number(body.seedOffset))) % 9999
      : 101;
    const id = `cb_${Date.now().toString(36)}_${safeSeed}`;
    const puzzle = generateDailyPuzzle(todayKey, {
      salt: `community:${username}:${safeSeed}:${cleanTitle}`,
      titleOverride: cleanTitle,
      author: username,
      customId: id,
    });
    const board: CommunityBoardSummary = {
      id,
      title: cleanTitle,
      author: username,
      par: puzzle.par,
      plays: 0,
      createdAt: new Date().toISOString(),
      puzzle,
    };

    const existing = await loadCommunityBoards();
    const nextList = [board, ...existing].slice(0, 12);
    await redis.set('sb:community:boards', JSON.stringify(nextList));
    await redis.set(rateKey, id);

    return c.json<ForgeBoardResponse>({
      ok: true,
      board,
    });
  } catch (error) {
    console.error('Switchboard /api/forge error:', error);
    return c.json<ErrorResponse>(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to forge community board',
      },
      400
    );
  }
});
