import './index.css';

import { requestExpandedMode } from '@devvit/web/client';
import { StrictMode, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import type { DailyPuzzle, InitGameResponse, TileSpec } from '../shared/api';
import {
  applySolvedState,
  evaluateCircuit,
  generateDailyPuzzle,
  getUtcDateKey,
} from '../shared/puzzle';
import { TileSvg } from './components/TileSvg';

type SplashSummary = {
  puzzle: DailyPuzzle;
  totalSolves: number;
  parSolves: number;
  streak: number;
  alreadySolved: boolean;
  playerMoves: number | null;
};

function buildFallbackSummary(): SplashSummary {
  const today = getUtcDateKey();
  const puzzle = generateDailyPuzzle(today);
  return {
    puzzle,
    totalSolves: 0,
    parSolves: 0,
    streak: 0,
    alreadySolved: false,
    playerMoves: null,
  };
}

/**
 * Interactive 3-tile mini-circuit demo: 1 tap rotates the corner switch to close the circuit!
 */
const DEMO_SOURCE: TileSpec = {
  kind: 'source',
  rotation: 0,
  locked: true,
  solutionRotation: 0,
  inSolution: true,
};
const DEMO_TARGET: TileSpec = {
  kind: 'target',
  rotation: 3, // open North -> Wait: target base port is West(3); rot=1 => North(0), rot=0 => West(3)
  locked: true,
  solutionRotation: 0,
  inSolution: true,
};
const DEMO_TARGET_WEST: TileSpec = {
  ...DEMO_TARGET,
  rotation: 0,
};

export const Splash = () => {
  const [summary, setSummary] = useState<SplashSummary>(() => buildFallbackSummary());
  // Mini 1-tap teaser tile: starts rotated off-line (straight N-S at rot=0), 1 tap -> E-W (rot=1) closes IN -> OUT!
  const [teaserRot, setTeaserRot] = useState(0);
  const [teaserAngle, setTeaserAngle] = useState(0);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      try {
        const res = await fetch('/api/init');
        if (!res.ok) return;
        const data: InitGameResponse = await res.json();
        if (!mounted) return;
        setSummary({
          puzzle: data.puzzle,
          totalSolves: data.stats.totalSolves,
          parSolves: data.stats.parSolves,
          streak: data.streak,
          alreadySolved: Boolean(data.playerRecord?.solved),
          playerMoves: data.playerRecord?.moves ?? null,
        });
      } catch {
        // Standalone preview mode uses deterministic daily fallback
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, []);

  // Build an energized preview of a sample circuit (spoiler-free: uses a deterministic showcase seed, NOT today's solution!)
  const showcaseBoard = useMemo(() => {
    const previewPuzzle = generateDailyPuzzle(summary.puzzle.dateKey, {
      salt: 'splash-showcase-preview',
    });
    const solvedTiles = applySolvedState(previewPuzzle);
    const evalRes = evaluateCircuit(solvedTiles, previewPuzzle.size);
    return { tiles: solvedTiles, evalRes };
  }, [summary.puzzle.dateKey]);

  const teaserClosed = teaserRot % 2 === 1;
  const teaserMiddleTile: TileSpec = {
    kind: 'straight',
    rotation: teaserRot,
    locked: false,
    relay: true,
    solutionRotation: 1,
    inSolution: true,
  };

  const parPct =
    summary.totalSolves > 0 ? Math.round((summary.parSolves / summary.totalSolves) * 100) : null;

  return (
    <div className="min-h-screen w-full flex items-center justify-center p-3.5 bg-[#f6f1e7] text-[#1d2128]">
      <div className="w-full max-w-[440px] chassis-frame rounded-2xl p-4 sm:p-5 flex flex-col items-center gap-3.5 text-center">
        {/* Top brass nameplate */}
        <div className="w-full flex items-center justify-between text-[11px] font-semibold tracking-[0.14em] uppercase text-[#5d5950]">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[#d9441e] led-pulse" />
            Daily Relay #{summary.puzzle.puzzleNumber}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-[#f6f1e7] border border-[#cfc2aa] text-[#6d5320]">
            {summary.puzzle.difficulty} · Par {summary.puzzle.par}
          </span>
        </div>

        {/* Title & 1-line instant hook */}
        <div className="space-y-0.5">
          <h1 className="text-2xl font-extrabold tracking-tight text-[#1d2128]">SWITCHBOARD</h1>
          <p className="text-xs font-semibold text-[#8c6924]">{summary.puzzle.title}</p>
          <p className="text-xs text-[#5d5950]">
            Tap ceramic switches to route <strong className="text-[#d9441e]">IN</strong> through
            every <strong className="text-[#9a6309]">⚡ Relay</strong> to{' '}
            <strong className="text-[#0d7a5f]">OUT</strong>.
          </p>
        </div>

        {/* Live 5x5 animated BFS signal wave board preview (spoiler-free showcase seed) */}
        <div className="w-full flex items-center justify-center gap-3">
          <div
            className="w-[156px] h-[156px] rounded-xl p-1.5 bg-[#e5dbc7] border border-[#c9ba9e] shadow-inner grid grid-cols-5 gap-1 shrink-0"
            aria-label="Live animated Switchboard preview"
          >
            {showcaseBoard.tiles.map((tile, idx) => {
              const isLive = showcaseBoard.evalRes.energized[idx] ?? false;
              const d = showcaseBoard.evalRes.depth[idx] ?? 0;
              const style = isLive
                ? ({ '--wave-delay': `${Math.max(0, d) * 65}ms` } as CSSProperties)
                : undefined;
              return (
                <div
                  key={idx}
                  style={style}
                  className={`rounded-md overflow-hidden ${
                    tile.kind === 'block'
                      ? 'ceramic-tile-block'
                      : isLive
                      ? 'ceramic-tile ceramic-tile-live ceramic-tile-splash-wave'
                      : 'ceramic-tile'
                  }`}
                >
                  <TileSvg
                    tile={tile}
                    visualAngle={tile.rotation * 90}
                    energized={isLive}
                    solved={false}
                  />
                </div>
              );
            })}
          </div>

          {/* 1-Tap Interactive Micro-Demo */}
          <div className="flex-1 rounded-xl bg-[#fbf8f1] border border-[#d6cab3] p-2.5 flex flex-col items-center gap-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#8c6924]">
              {teaserClosed ? '✓ Signal Live!' : 'Try 1 Tap'}
            </div>
            <div className="grid grid-cols-3 gap-1 w-full max-w-[156px]">
              <div className="aspect-square rounded-lg ceramic-tile ceramic-tile-live overflow-hidden">
                <TileSvg tile={DEMO_SOURCE} visualAngle={0} energized={true} solved={teaserClosed} />
              </div>
              <button
                type="button"
                onClick={() => {
                  setTeaserRot((r) => (r + 1) % 2);
                  setTeaserAngle((a) => a + 90);
                }}
                aria-label="Rotate demo switch"
                className={`aspect-square rounded-lg ceramic-tile cursor-pointer overflow-hidden ${
                  teaserClosed ? 'ceramic-tile-solved' : 'ceramic-tile-hint'
                }`}
              >
                <TileSvg
                  tile={teaserMiddleTile}
                  visualAngle={teaserAngle}
                  energized={teaserClosed}
                  solved={teaserClosed}
                />
              </button>
              <div
                className={`aspect-square rounded-lg ceramic-tile overflow-hidden ${
                  teaserClosed ? 'ceramic-tile-solved' : ''
                }`}
              >
                <TileSvg
                  tile={DEMO_TARGET_WEST}
                  visualAngle={0}
                  energized={teaserClosed}
                  solved={teaserClosed}
                />
              </div>
            </div>
            <div className="text-[11px] leading-tight text-[#615a4d]">
              {teaserClosed
                ? 'Circuit closed! Ready for the full 5×5 board.'
                : 'Tap the glowing ⚡ switch to energize OUT.'}
            </div>
          </div>
        </div>

        {/* Live Subreddit & Streak Telemetry */}
        <div className="w-full grid grid-cols-3 gap-2">
          <div className="rounded-xl bg-[#fbf8f1] border border-[#d6cab3] py-2 px-2">
            <div className="text-sm font-bold tabular-nums text-[#1d2128]">
              {summary.totalSolves}
            </div>
            <div className="text-[10px] uppercase tracking-wider text-[#6e675b]">Solvers</div>
          </div>
          <div className="rounded-xl bg-[#fbf8f1] border border-[#d6cab3] py-2 px-2">
            <div className="text-sm font-bold tabular-nums text-[#0d7a5f]">
              {parPct !== null ? `${parPct}%` : `Par ${summary.puzzle.par}`}
            </div>
            <div className="text-[10px] uppercase tracking-wider text-[#6e675b]">
              {parPct !== null ? 'Hit Par' : 'Target'}
            </div>
          </div>
          <div className="rounded-xl bg-[#fbf8f1] border border-[#d6cab3] py-2 px-2">
            <div className="text-sm font-bold tabular-nums text-[#d9441e]">
              {summary.streak > 0 ? `🔥 ${summary.streak}` : '0'}
            </div>
            <div className="text-[10px] uppercase tracking-wider text-[#6e675b]">Streak</div>
          </div>
        </div>

        {/* Primary Launch CTA */}
        <button
          type="button"
          className="w-full py-3 px-5 rounded-xl bg-[#d9441e] hover:bg-[#c03917] active:scale-[0.99] text-white font-bold text-sm tracking-wide shadow-md cursor-pointer transition-all flex items-center justify-center gap-2"
          onClick={(e) => {
            try {
              void requestExpandedMode(e.nativeEvent, 'game');
            } catch {
              window.location.href = './game.html';
            }
          }}
        >
          {summary.alreadySolved
            ? `Solved (${summary.playerMoves}/${summary.puzzle.par}) · View Board & Ranks`
            : `Play Today's Switchboard`}
        </button>
      </div>
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Splash />
  </StrictMode>
);
