import React from 'react';

interface ChessClockProps {
  label: string;
  subtitle?: string;
  timeMs: number;
  isActive: boolean;
  isPressed: boolean;
  isPrompting?: boolean;
  isInteractive?: boolean;
  capturedPieces?: string[];
  materialAdvantage?: number;
  onPress?: () => void;
}

const CAPTURE_GLYPHS: Record<string, string> = {
  q: '♛',
  r: '♜',
  b: '♝',
  n: '♞',
  p: '♟',
};

export function formatClockMs(ms: number): string {
  const sec = Math.ceil(Math.max(0, ms) / 1000);
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export const ChessClock: React.FC<ChessClockProps> = ({
  label,
  subtitle,
  timeMs,
  isActive,
  isPressed,
  isPrompting = false,
  isInteractive = false,
  capturedPieces = [],
  materialAdvantage = 0,
  onPress,
}) => {
  const lowTime = timeMs > 0 && timeMs < 60_000;

  const baseClasses = [
    'clock-lever w-full flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-left border-b-[6px] select-none',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e0a526]',
    isActive
      ? 'bg-[#f0d9b5] text-[#241810] border-[#a8875b]'
      : 'bg-[#2c2118] text-[#e6d7c0] border-[#19120c]',
    isPrompting ? 'ring-2 ring-[#baca2b] ring-offset-2 ring-offset-[#12151a]' : '',
    isPressed ? 'is-pressed' : '',
    isInteractive ? 'cursor-pointer hover:brightness-105' : 'cursor-default',
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      <div className="min-w-0 flex flex-col">
        <div className="flex items-center gap-2">
          <span className="font-display font-bold text-base tracking-tight whitespace-nowrap">
            {label}
          </span>
          {subtitle && (
            <span
              className={`text-xs whitespace-nowrap ${
                isActive ? 'text-[#5b432e]' : 'text-[#a39480]'
              }`}
            >
              {subtitle}
            </span>
          )}
        </div>
        {(capturedPieces.length > 0 || materialAdvantage > 0) && (
          <div
            className={`mt-0.5 flex items-center gap-1 text-xs leading-none ${
              isActive ? 'text-[#4c3724]' : 'text-[#b6a691]'
            }`}
            aria-label="Captured material"
          >
            <span className="tracking-tighter">
              {capturedPieces.map((p, idx) => (
                <span key={`${p}-${idx}`}>{CAPTURE_GLYPHS[p] || ''}</span>
              ))}
            </span>
            {materialAdvantage > 0 && (
              <span className="font-mono-tabular font-semibold text-[11px] ml-0.5">
                +{materialAdvantage}
              </span>
            )}
          </div>
        )}
      </div>

      <span
        className={`font-mono-tabular text-2xl sm:text-[1.75rem] font-semibold tracking-tight leading-none shrink-0 ${
          lowTime
            ? isActive
              ? 'text-[#9e221b]'
              : 'text-[#f87171]'
            : ''
        }`}
      >
        {formatClockMs(timeMs)}
      </span>
    </>
  );

  if (isInteractive) {
    return (
      <button
        type="button"
        onClick={onPress}
        className={baseClasses}
        aria-label={`${label} clock${isPrompting ? ', press to start opponent turn' : ''}`}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={baseClasses} aria-label={`${label} clock`}>
      {content}
    </div>
  );
};
