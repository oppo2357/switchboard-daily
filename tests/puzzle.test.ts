import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySolvedState,
  buildSpoilerFreeSparkline,
  clicksToMatch,
  computePercentileBeat,
  evaluateCircuit,
  formatRedditShareComment,
  generateDailyPuzzle,
  getMedalForMoves,
  replayAndVerifySolve,
} from '../src/shared/puzzle.ts';

test('generateDailyPuzzle produces deterministic, unsolved, strictly solvable daily boards across 30 days', () => {
  for (let day = 1; day <= 30; day++) {
    const dateKey = `2026-11-${String(day).padStart(2, '0')}`;
    const p1 = generateDailyPuzzle(dateKey);
    const p2 = generateDailyPuzzle(dateKey);

    assert.deepEqual(p1, p2);
    assert.equal(p1.tiles.length, 25);
    assert.ok(p1.par >= 1);

    const startEval = evaluateCircuit(p1.tiles, p1.size);
    assert.equal(startEval.solved, false, `Puzzle ${dateKey} should start unsolved`);
    assert.equal(startEval.depth.length, 25);

    const rotations: number[] = [];
    for (let i = 0; i < p1.tiles.length; i++) {
      const t = p1.tiles[i];
      if (!t || !t.inSolution || t.locked) continue;
      const needed = clicksToMatch(t.kind, t.rotation, t.solutionRotation);
      for (let k = 0; k < needed; k++) {
        rotations.push(i);
      }
    }

    assert.equal(rotations.length, p1.par, `Clicks should equal par for ${dateKey}`);
    const replay = replayAndVerifySolve(p1, rotations);
    assert.equal(replay.solved, true, `Replay must solve ${dateKey}`);
    assert.ok(replay.moves >= 1 && replay.moves <= p1.par);
    assert.ok(replay.efficiencySparkline.includes('🟢'));

    const solvedTiles = applySolvedState(p1);
    const endEval = evaluateCircuit(solvedTiles, p1.size);
    assert.equal(endEval.solved, true, `Puzzle ${dateKey} must be solvable`);
    assert.equal(endEval.targetEnergized, true);
    assert.equal(endEval.relaysEnergized, endEval.relaysTotal);
  }
});

test('replayAndVerifySolve rejects forged or invalid sequences and supports undo encodings', () => {
  const p = generateDailyPuzzle('2026-12-03');
  assert.equal(replayAndVerifySolve(p, []).solved, false);
  assert.equal(replayAndVerifySolve(p, [99]).solved, false);
  assert.equal(replayAndVerifySolve(p, [-99]).solved, false);

  // Build valid solve with one clockwise + undo pair at the front
  const firstRotatable = p.tiles.findIndex((t) => !t.locked && t.inSolution);
  assert.ok(firstRotatable >= 0);
  const seq: number[] = [firstRotatable, -(firstRotatable + 1)];
  for (let i = 0; i < p.tiles.length; i++) {
    const t = p.tiles[i];
    if (!t || !t.inSolution || t.locked) continue;
    const needed = clicksToMatch(t.kind, t.rotation, t.solutionRotation);
    for (let k = 0; k < needed; k++) seq.push(i);
  }

  const verified = replayAndVerifySolve(p, seq);
  assert.equal(verified.solved, true);
  assert.ok(verified.moves >= 2, 'Undo must not refund moves');
});

test('medals cap below PAR when hints are used, and spoiler-free sparkline + percentile format cleanly', () => {
  assert.equal(getMedalForMoves(8, 8, 0), 'PAR');
  assert.equal(getMedalForMoves(8, 8, 1), 'SILVER');
  assert.equal(getMedalForMoves(10, 8, 0), 'SILVER');
  assert.equal(getMedalForMoves(11, 8, 0), 'SOLVED');
  assert.equal(getMedalForMoves(11, 8, 1), 'SOLVED');

  const spark = buildSpoilerFreeSparkline(['🟧', '⚡', '⬜', '🟢']);
  assert.equal(spark, '🟧⚡⬜🟢');

  const pct = computePercentileBeat({ '8': 2, '9': 3, '10': 5 }, 8);
  assert.equal(pct, 89);

  const comment = formatRedditShareComment({
    puzzleNumber: 33,
    boardTitle: 'Relay Corridor',
    moves: 8,
    par: 8,
    timeSec: 19,
    streak: 4,
    hintsUsed: 0,
    sparkline: spark,
    percentileBeat: pct,
    subredditName: 'SwitchboardDaily',
  });
  assert.ok(comment.includes('SWITCHBOARD #33'));
  assert.ok(comment.includes('Beat 89% of r/SwitchboardDaily'));
  assert.ok(comment.includes('zero board spoilers'));
  assert.ok(comment.includes('Can you solve **#33**'));
});
