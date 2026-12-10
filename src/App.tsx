import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Maximize2,
  Minimize2,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  chooseAiMove,
  createInitialBoard,
  createInitialCastling,
  executeMove,
  generateLegalMoves,
  getMaterialDiff,
  getSearchDepth,
  getStudiedPositionCount,
  isInCheck,
  loadGrudgeMemory,
  opponentOf,
  pieceColor,
  positionKey,
  recordLossInMemory,
  resetGrudgeMemory,
  type Board,
  type CastlingRights,
  type Color,
  type GrudgeMemory,
  type HistoryEntry,
  type Move,
} from './chess/engine';
import {
  playCheckSound,
  playClockClickSound,
  playWoodPlaceSound,
} from './audio/sound';
import { GrudgeChessScene, type CameraPreset } from './three/ChessScene';
import { ChessClock } from './components/ChessClock';

const INITIAL_CLOCK_MS = 10 * 60 * 1000;

interface GameState {
  board: Board;
  turn: Color;
  castling: CastlingRights;
  history: HistoryEntry[];
  movesLog: string[];
  selected: number | null;
  lastMove: Move | null;
  over: boolean;
  status: string;
}

function createFreshGameState(): GameState {
  return {
    board: createInitialBoard(),
    turn: 'w',
    castling: createInitialCastling(),
    history: [],
    movesLog: [],
    selected: null,
    lastMove: null,
    over: false,
    status: 'Your move.',
  };
}

export default function App() {
  const [game, setGame] = useState<GameState>(createFreshGameState);
  const [memory, setMemory] = useState<GrudgeMemory>(() => loadGrudgeMemory());
  const [eraseArmed, setEraseArmed] = useState(false);

  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('seated');
  const [muted, setMuted] = useState(false);
  const [autoPressClock, setAutoPressClock] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [webglError, setWebglError] = useState(false);

  // Clock state
  const [clockDisplay, setClockDisplay] = useState<{ w: number; b: number }>({
    w: INITIAL_CLOCK_MS,
    b: INITIAL_CLOCK_MS,
  });
  const [runningClock, setRunningClock] = useState<Color | null>('w');
  const [pendingClockPress, setPendingClockPress] = useState(false);
  const [pressedClock, setPressedClock] = useState<Color | null>(null);

  // Refs for stable access inside Three.js callbacks and timers
  const gameRef = useRef(game);
  gameRef.current = game;
  const memoryRef = useRef(memory);
  memoryRef.current = memory;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const autoPressRef = useRef(autoPressClock);
  autoPressRef.current = autoPressClock;

  const clocksRemainingRef = useRef<{ w: number; b: number }>({
    w: INITIAL_CLOCK_MS,
    b: INITIAL_CLOCK_MS,
  });
  const runningClockRef = useRef<Color | null>('w');
  const clockStartRef = useRef<number>(Date.now());
  const pendingClockRef = useRef<boolean>(false);

  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<GrudgeChessScene | null>(null);
  const logListRef = useRef<HTMLOListElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const aiMoveTimerRef = useRef<number | null>(null);
  const aiPressTimerRef = useRef<number | null>(null);
  const autoPressTimerRef = useRef<number | null>(null);
  const pressAnimTimerRef = useRef<number | null>(null);
  const eraseResetTimerRef = useRef<number | null>(null);

  const clearGameTimers = useCallback(() => {
    if (aiMoveTimerRef.current !== null) {
      window.clearTimeout(aiMoveTimerRef.current);
      aiMoveTimerRef.current = null;
    }
    if (aiPressTimerRef.current !== null) {
      window.clearTimeout(aiPressTimerRef.current);
      aiPressTimerRef.current = null;
    }
    if (autoPressTimerRef.current !== null) {
      window.clearTimeout(autoPressTimerRef.current);
      autoPressTimerRef.current = null;
    }
  }, []);

  const triggerClockPressVisual = useCallback((side: Color) => {
    setPressedClock(side);
    playClockClickSound(mutedRef.current);
    if (pressAnimTimerRef.current !== null) {
      window.clearTimeout(pressAnimTimerRef.current);
    }
    pressAnimTimerRef.current = window.setTimeout(() => {
      setPressedClock(null);
    }, 180);
  }, []);

  const stopClock = useCallback(() => {
    const active = runningClockRef.current;
    if (active) {
      clocksRemainingRef.current[active] -= Date.now() - clockStartRef.current;
      runningClockRef.current = null;
      setRunningClock(null);
    }
  }, []);

  const startClock = useCallback((side: Color) => {
    runningClockRef.current = side;
    clockStartRef.current = Date.now();
    setRunningClock(side);
  }, []);

  const syncClockDisplay = useCallback(() => {
    const active = runningClockRef.current;
    const elapsed = active ? Date.now() - clockStartRef.current : 0;
    setClockDisplay({
      w: clocksRemainingRef.current.w - (active === 'w' ? elapsed : 0),
      b: clocksRemainingRef.current.b - (active === 'b' ? elapsed : 0),
    });
  }, []);

  const syncScene = useCallback(
    (state: GameState, lossesOverride?: number) => {
      const legalTargets =
        state.selected !== null && !state.over && state.turn === 'w'
          ? generateLegalMoves(state.board, 'w', state.castling)
              .filter((m) => m[0] === state.selected)
              .map((m) => m[1])
          : [];
      sceneRef.current?.renderState({
        board: state.board,
        selectedSquare: state.selected,
        legalTargets,
        lastMove: state.lastMove,
        losses: lossesOverride ?? memoryRef.current.losses,
      });
    },
    [],
  );

  const playMoveRef = useRef<(move: Move) => void>(() => {});

  const aiPressClock = useCallback(() => {
    const g = gameRef.current;
    if (g.over) return;
    triggerClockPressVisual('b');
    stopClock();
    startClock('w');
    syncClockDisplay();
    const check = isInCheck(g.board, 'w');
    setGame((prev) => ({
      ...prev,
      status: check ? 'Check. Your move.' : 'Your move.',
    }));
  }, [startClock, stopClock, syncClockDisplay, triggerClockPressVisual]);

  const pressWhiteClock = useCallback(() => {
    if (gameRef.current.over || !pendingClockRef.current) return;
    pendingClockRef.current = false;
    setPendingClockPress(false);
    triggerClockPressVisual('w');
    stopClock();
    startClock('b');
    syncClockDisplay();
    setGame((prev) => ({ ...prev, status: 'Thinking…' }));

    aiMoveTimerRef.current = window.setTimeout(() => {
      aiMoveTimerRef.current = null;
      const current = gameRef.current;
      if (current.over || current.turn !== 'b') return;
      const aiMove = chooseAiMove(
        current.board,
        current.castling,
        memoryRef.current,
      );
      if (aiMove) {
        playMoveRef.current(aiMove);
      }
    }, 220);
  }, [startClock, stopClock, syncClockDisplay, triggerClockPressVisual]);

  const playMove = useCallback(
    (move: Move) => {
      const prev = gameRef.current;
      if (prev.over) return;

      const movedPiece = prev.board[move[0]];
      const entry: HistoryEntry = {
        k: positionKey(prev.board, prev.turn),
        m: String(move),
        t: prev.turn,
      };
      const nextHistory = [...prev.history, entry];
      const result = executeMove(prev.board, prev.turn, prev.castling, move);
      const nextTurn = opponentOf(prev.turn);

      let nextOver = false;
      let nextStatus = '';
      let updatedMemory = memoryRef.current;

      if (result.isMate || result.isStalemate) {
        nextOver = true;
        stopClock();
        pendingClockRef.current = false;
        setPendingClockPress(false);

        if (result.isMate) {
          if (nextTurn === 'b') {
            updatedMemory = recordLossInMemory(memoryRef.current, nextHistory);
            memoryRef.current = updatedMemory;
            setMemory(updatedMemory);
            nextStatus =
              'Checkmate, you win. It’s studying your game for next time.';
          } else {
            nextStatus = 'Checkmate. It got you this time.';
          }
        } else {
          nextStatus = 'Stalemate.';
        }
      } else if (nextTurn === 'b') {
        nextStatus = autoPressRef.current ? 'Thinking…' : 'Press your clock.';
      } else {
        nextStatus = 'Thinking…';
      }

      const nextGame: GameState = {
        board: result.board,
        turn: nextTurn,
        castling: result.castling,
        history: nextHistory,
        movesLog: [...prev.movesLog, result.notation],
        selected: null,
        lastMove: move,
        over: nextOver,
        status: nextStatus,
      };

      gameRef.current = nextGame;
      setGame(nextGame);

      // Sound feedback
      playWoodPlaceSound(result.captured !== '.', mutedRef.current);
      if (result.isCheck) {
        playCheckSound(result.isMate, mutedRef.current);
      }

      // Render & animate 3D pieces + hands
      syncScene(nextGame, updatedMemory.losses);
      sceneRef.current?.animateMove(move[0], move[1], movedPiece, true);
      if (result.isCastle) {
        const kingside = move[1] > move[0];
        const rFrom = kingside ? move[0] + 3 : move[0] - 4;
        const rTo = kingside ? move[0] + 1 : move[0] - 1;
        sceneRef.current?.animateMove(
          rFrom,
          rTo,
          result.board[rTo],
          false,
        );
      }

      if (!nextOver) {
        if (nextTurn === 'b') {
          pendingClockRef.current = true;
          setPendingClockPress(true);
          if (autoPressRef.current) {
            autoPressTimerRef.current = window.setTimeout(() => {
              autoPressTimerRef.current = null;
              pressWhiteClock();
            }, 420);
          }
        } else {
          aiPressTimerRef.current = window.setTimeout(() => {
            aiPressTimerRef.current = null;
            aiPressClock();
          }, 1100);
        }
      }
    },
    [aiPressClock, pressWhiteClock, stopClock, syncScene],
  );

  playMoveRef.current = playMove;

  const handleSquareTap = useCallback(
    (sqIndex: number) => {
      const g = gameRef.current;
      if (
        g.over ||
        g.turn !== 'w' ||
        runningClockRef.current !== 'w' ||
        pendingClockRef.current
      ) {
        return;
      }

      if (g.selected !== null) {
        const legal = generateLegalMoves(g.board, 'w', g.castling)
          .filter((m) => m[0] === g.selected)
          .map((m) => m[1]);
        if (legal.includes(sqIndex)) {
          playMoveRef.current([g.selected, sqIndex]);
          return;
        }
      }

      const nextSelected = pieceColor(g.board[sqIndex]) === 'w' ? sqIndex : null;
      if (nextSelected !== g.selected) {
        const updated = { ...g, selected: nextSelected };
        gameRef.current = updated;
        setGame(updated);
        syncScene(updated);
      }
    },
    [syncScene],
  );

  const startNewGame = useCallback(() => {
    clearGameTimers();
    const fresh = createFreshGameState();
    gameRef.current = fresh;
    setGame(fresh);

    clocksRemainingRef.current = { w: INITIAL_CLOCK_MS, b: INITIAL_CLOCK_MS };
    pendingClockRef.current = false;
    setPendingClockPress(false);
    startClock('w');
    syncClockDisplay();
    syncScene(fresh);
  }, [clearGameTimers, startClock, syncClockDisplay, syncScene]);

  const handleEraseMemory = useCallback(() => {
    if (!eraseArmed) {
      setEraseArmed(true);
      if (eraseResetTimerRef.current !== null) {
        window.clearTimeout(eraseResetTimerRef.current);
      }
      eraseResetTimerRef.current = window.setTimeout(() => {
        setEraseArmed(false);
      }, 4000);
      return;
    }
    if (eraseResetTimerRef.current !== null) {
      window.clearTimeout(eraseResetTimerRef.current);
    }
    setEraseArmed(false);
    const wiped = resetGrudgeMemory();
    memoryRef.current = wiped;
    setMemory(wiped);
    syncScene(gameRef.current, wiped.losses);
  }, [eraseArmed, syncScene]);

  const toggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => {
      const next = !prev;
      try {
        if (next && rootRef.current?.requestFullscreen) {
          rootRef.current.requestFullscreen().catch(() => {});
        } else if (!next && document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
      } catch {
        // CSS fullscreen fallback works inside iframes
      }
      return next;
    });
  }, []);

  // Mount Three.js scene once
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;

    try {
      const scene = new GrudgeChessScene(host, {
        onSquareTap: (sq) => handleSquareTap(sq),
        onContextLost: () => setWebglError(true),
        onContextRestored: () => setWebglError(false),
      });
      sceneRef.current = scene;
      syncScene(gameRef.current, memoryRef.current.losses);

      return () => {
        scene.dispose();
        sceneRef.current = null;
      };
    } catch {
      setWebglError(true);
    }
  }, [handleSquareTap, syncScene]);

  // Update camera preset cleanly without re-creating scene
  useEffect(() => {
    sceneRef.current?.setCameraPreset(cameraPreset);
  }, [cameraPreset]);

  // Clock tick loop (200ms)
  useEffect(() => {
    const id = window.setInterval(() => {
      const active = runningClockRef.current;
      const g = gameRef.current;
      const elapsed = active ? Date.now() - clockStartRef.current : 0;
      const wLeft =
        clocksRemainingRef.current.w - (active === 'w' ? elapsed : 0);
      const bLeft =
        clocksRemainingRef.current.b - (active === 'b' ? elapsed : 0);

      setClockDisplay({ w: wLeft, b: bLeft });

      if (active && !g.over && (active === 'w' ? wLeft : bLeft) <= 0) {
        stopClock();
        pendingClockRef.current = false;
        setPendingClockPress(false);
        clearGameTimers();

        let nextStatus = 'Your time ran out. It wins.';
        let updatedMem = memoryRef.current;
        if (active === 'b') {
          updatedMem = recordLossInMemory(memoryRef.current, g.history);
          memoryRef.current = updatedMem;
          setMemory(updatedMem);
          nextStatus =
            'Its time ran out, you win. It’s studying your game.';
        }

        const ended: GameState = {
          ...g,
          over: true,
          selected: null,
          status: nextStatus,
        };
        gameRef.current = ended;
        setGame(ended);
        syncScene(ended, updatedMem.losses);
      }
    }, 200);

    return () => window.clearInterval(id);
  }, [clearGameTimers, stopClock, syncScene]);

  // Spacebar shortcut to press player's clock
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && pendingClockRef.current && !gameRef.current.over) {
        e.preventDefault();
        pressWhiteClock();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pressWhiteClock]);

  // Sync browser fullscreen exit (e.g. Escape key)
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Auto-scroll move history
  useEffect(() => {
    if (logListRef.current) {
      logListRef.current.scrollTop = logListRef.current.scrollHeight;
    }
  }, [game.movesLog.length]);

  // Cleanup all timers on unmount
  useEffect(() => {
    return () => {
      clearGameTimers();
      if (pressAnimTimerRef.current !== null) {
        window.clearTimeout(pressAnimTimerRef.current);
      }
      if (eraseResetTimerRef.current !== null) {
        window.clearTimeout(eraseResetTimerRef.current);
      }
    };
  }, [clearGameTimers]);

  const material = useMemo(() => getMaterialDiff(game.board), [game.board]);
  const searchDepth = getSearchDepth(memory.losses);
  const studiedCount = getStudiedPositionCount(memory);

  const movePairs = useMemo(() => {
    const pairs: Array<{ moveNum: number; white: string; black: string }> = [];
    for (let i = 0; i < game.movesLog.length; i += 2) {
      pairs.push({
        moveNum: i / 2 + 1,
        white: game.movesLog[i] || '',
        black: game.movesLog[i + 1] || '',
      });
    }
    return pairs;
  }, [game.movesLog]);

  return (
    <div
      ref={rootRef}
      className="min-h-screen lg:h-screen flex flex-col bg-[#12151a] text-[#edeae4] overflow-x-hidden lg:overflow-hidden"
    >
      {/* Top Bar Contract: 3 clean zones (Brand — quiet unboxed metadata — 1 primary CTA) */}
      {!isFullscreen && (
        <header className="flex items-center justify-between gap-8 px-4 sm:px-6 py-3.5 border-b border-white/10 bg-[#14181e] shrink-0">
          <span className="font-display font-bold text-xl tracking-tight text-[#f5f2eb] whitespace-nowrap shrink-0">
            Grudge Chess
          </span>

          <div className="hidden sm:flex items-center gap-3 text-sm text-[#9ca6b4] whitespace-nowrap">
            <span>
              Times beaten{' '}
              <strong className="font-mono-tabular text-[#edeae4] font-semibold">
                {memory.losses}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Search depth{' '}
              <strong className="font-mono-tabular text-[#edeae4] font-semibold">
                {searchDepth}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Positions studied{' '}
              <strong className="font-mono-tabular text-[#edeae4] font-semibold">
                {studiedCount}
              </strong>
            </span>
          </div>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={startNewGame}
              className="px-4 py-2 rounded-lg bg-[#e0a526] text-[#17120a] font-semibold text-sm hover:bg-[#eab33c] active:translate-y-px transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e0a526]"
            >
              New game
            </button>
          </div>
        </header>
      )}

      {/* Main Workspace */}
      <main
        className={`flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[1fr_370px] ${
          isFullscreen ? 'fixed inset-0 z-50 bg-[#12151a]' : ''
        }`}
      >
        {/* Left / Primary Stage: 3D Chess Board & Opponent */}
        <section className="relative flex flex-col min-h-0 bg-[#1b120b]">
          {/* Mobile AI Clock above board */}
          <div className="lg:hidden px-3 pt-3 pb-1.5 bg-[#12151a]">
            <ChessClock
              label="Opponent"
              subtitle={`Depth ${searchDepth}`}
              timeMs={clockDisplay.b}
              isActive={runningClock === 'b'}
              isPressed={pressedClock === 'b'}
              capturedPieces={material.blackCaptured}
              materialAdvantage={material.advantage < 0 ? -material.advantage : 0}
            />
          </div>

          {/* 3D Canvas Host (100% unobstructed center) */}
          <div className="relative w-full aspect-[4/5] sm:aspect-[16/13] lg:aspect-auto lg:flex-1 min-h-[340px] lg:min-h-0">
            <div
              ref={canvasHostRef}
              className="w-full h-full cursor-pointer select-none"
              aria-label="3D chessboard"
            />

            {webglError && (
              <div className="absolute inset-0 flex items-center justify-center p-6 bg-[#1b120b] text-center">
                <div className="max-w-sm space-y-2">
                  <p className="font-display font-bold text-lg text-[#f0d9b5]">
                    3D graphics unavailable
                  </p>
                  <p className="text-sm text-[#c4b6a3]">
                    WebGL could not start in this browser context. Open this page
                    in Chrome or Safari with hardware acceleration enabled.
                  </p>
                </div>
              </div>
            )}

            {/* Compact Bottom-Centered Viewport Dock (solid surface, zero backdrop-blur over WebGL) */}
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1 p-1 rounded-xl bg-[#161a21]/95 border border-white/12 shadow-lg">
              <button
                type="button"
                onClick={() =>
                  setCameraPreset((p) => (p === 'seated' ? 'overhead' : 'seated'))
                }
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#e4e0d8] hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Switch camera angle"
              >
                <Camera className="w-3.5 h-3.5 text-[#e0a526]" />
                <span>{cameraPreset === 'seated' ? 'Overhead' : 'Seated view'}</span>
              </button>

              <span className="w-px h-4 bg-white/12" aria-hidden="true" />

              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#e4e0d8] hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                aria-label={muted ? 'Unmute sound' : 'Mute sound'}
              >
                {muted ? (
                  <VolumeX className="w-3.5 h-3.5 text-[#9ca6b4]" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-[#e0a526]" />
                )}
                <span>{muted ? 'Muted' : 'Sound'}</span>
              </button>

              <span className="w-px h-4 bg-white/12" aria-hidden="true" />

              <button
                type="button"
                onClick={toggleFullscreen}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#e4e0d8] hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5 text-[#e0a526]" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5 text-[#e0a526]" />
                )}
                <span>{isFullscreen ? 'Exit full screen' : 'Full screen'}</span>
              </button>
            </div>
          </div>

          {/* Mobile Your Clock directly under board */}
          <div className="lg:hidden px-3 pt-1.5 pb-3 bg-[#12151a]">
            <ChessClock
              label="You"
              subtitle={pendingClockPress ? 'Press clock' : 'White'}
              timeMs={clockDisplay.w}
              isActive={runningClock === 'w'}
              isPressed={pressedClock === 'w'}
              isPrompting={pendingClockPress && !game.over}
              isInteractive
              capturedPieces={material.whiteCaptured}
              materialAdvantage={material.advantage > 0 ? material.advantage : 0}
              onPress={pressWhiteClock}
            />
          </div>
        </section>

        {/* Right / Match Sidebar */}
        <aside className="flex flex-col min-h-0 bg-[#161a21] border-t lg:border-t-0 lg:border-l border-white/10 p-4 sm:p-5 gap-4 overflow-y-auto">
          {/* Desktop Clocks */}
          <div className="hidden lg:flex flex-col gap-2.5">
            <ChessClock
              label="Opponent"
              subtitle={`Depth ${searchDepth}`}
              timeMs={clockDisplay.b}
              isActive={runningClock === 'b'}
              isPressed={pressedClock === 'b'}
              capturedPieces={material.blackCaptured}
              materialAdvantage={material.advantage < 0 ? -material.advantage : 0}
            />
            <ChessClock
              label="You"
              subtitle={pendingClockPress ? 'Press clock (Space)' : 'White'}
              timeMs={clockDisplay.w}
              isActive={runningClock === 'w'}
              isPressed={pressedClock === 'w'}
              isPrompting={pendingClockPress && !game.over}
              isInteractive
              capturedPieces={material.whiteCaptured}
              materialAdvantage={material.advantage > 0 ? material.advantage : 0}
              onPress={pressWhiteClock}
            />
          </div>

          {/* Match Status */}
          <div className="py-2 border-y border-white/10 flex items-center justify-between gap-3">
            <p
              className={`text-sm font-medium leading-snug ${
                pendingClockPress && !game.over
                  ? 'text-[#d9e550]'
                  : game.over
                    ? 'text-[#f0d9b5]'
                    : 'text-[#e2ded5]'
              }`}
              role="status"
              aria-live="polite"
            >
              {game.status}
            </p>
            {isFullscreen && (
              <button
                type="button"
                onClick={startNewGame}
                className="px-3 py-1.5 rounded-lg bg-[#e0a526] text-[#17120a] font-semibold text-xs hover:bg-[#eab33c] whitespace-nowrap shrink-0 cursor-pointer"
              >
                New game
              </button>
            )}
          </div>

          {/* Clock Mode Toggle */}
          <label className="flex items-center justify-between gap-3 text-xs text-[#9ca6b4] cursor-pointer select-none">
            <span>Auto-press your clock after moving</span>
            <input
              type="checkbox"
              checked={autoPressClock}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoPressClock(next);
                if (next && pendingClockRef.current && !gameRef.current.over) {
                  pressWhiteClock();
                }
              }}
              className="h-4 w-4 accent-[#e0a526] rounded cursor-pointer"
            />
          </label>

          {/* Move History */}
          <div className="flex-1 min-h-[140px] flex flex-col">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-xs font-semibold text-[#9ca6b4] tracking-wide">
                Move history
              </h2>
              <span className="text-xs font-mono-tabular text-[#737d8c]">
                {game.movesLog.length} ply
              </span>
            </div>

            {movePairs.length === 0 ? (
              <div className="flex-1 rounded-lg bg-[#11141a] border border-white/6 flex items-center justify-center p-4 text-xs text-[#737d8c]">
                Tap a white piece on the board to open.
              </div>
            ) : (
              <ol
                ref={logListRef}
                className="flex-1 max-h-[220px] lg:max-h-none overflow-y-auto rounded-lg bg-[#11141a] border border-white/6 p-2.5 space-y-1 font-mono-tabular text-sm"
              >
                {movePairs.map((pair) => (
                  <li
                    key={pair.moveNum}
                    className="grid grid-cols-[2.2rem_1fr_1fr] items-center px-1.5 py-0.5 rounded hover:bg-white/4"
                  >
                    <span className="text-xs text-[#6f7987]">{pair.moveNum}.</span>
                    <span className="text-[#edeae4]">{pair.white}</span>
                    <span className="text-[#b8c0cc]">{pair.black}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>

          {/* Grudge Memory Section */}
          {!isFullscreen && (
            <div className="pt-3 border-t border-white/10 space-y-3">
              <div>
                <h2 className="text-xs font-semibold text-[#9ca6b4] mb-2">
                  Opponent memory
                </h2>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <div className="font-mono-tabular text-xl font-semibold text-[#f5f2eb]">
                      {memory.losses}
                    </div>
                    <div className="text-xs text-[#8b95a4]">Times beaten</div>
                  </div>
                  <div>
                    <div className="font-mono-tabular text-xl font-semibold text-[#f5f2eb]">
                      {searchDepth}
                    </div>
                    <div className="text-xs text-[#8b95a4]">Search depth</div>
                  </div>
                  <div>
                    <div className="font-mono-tabular text-xl font-semibold text-[#f5f2eb]">
                      {studiedCount}
                    </div>
                    <div className="text-xs text-[#8b95a4]">Positions</div>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleEraseMemory}
                  className={`w-full flex items-center justify-center gap-2 px-4 py-2 rounded-lg border text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    eraseArmed
                      ? 'border-[#e05252] bg-[#e05252]/15 text-[#fca5a5]'
                      : 'border-white/15 bg-transparent text-[#c8cfd8] hover:bg-white/6'
                  }`}
                >
                  <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {eraseArmed ? 'Tap again to erase' : 'Erase its memory'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </aside>
      </main>
    </div>
  );
}
