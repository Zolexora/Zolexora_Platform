import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

export interface CsvImportProgressState {
  progress: number;
  elapsedSeconds: number;
}

/**
 * Tracks simulated progress + elapsed seconds and guards against tab navigation while a CSV upload runs.
 */
export function useCsvImportProgress(active: boolean): CsvImportProgressState {
  const [progress, setProgress] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    if (!active) {
      setProgress(0);
      setElapsedSeconds(0);
      return;
    }

    setProgress(8);
    setElapsedSeconds(0);

    const progressTimer = window.setInterval(() => {
      setProgress((prev) => Math.min(94, prev + Math.max(0.5, (94 - prev) * 0.08)));
    }, 250);
    const elapsedTimer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.clearInterval(progressTimer);
      window.clearInterval(elapsedTimer);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [active]);

  return { progress, elapsedSeconds };
}

interface CsvImportProgressOverlayProps {
  active: boolean;
  title: string;
  subtitle?: string;
  progress?: number;
  elapsedSeconds?: number;
  stages?: [string, string, string];
}

const DEFAULT_STAGES: [string, string, string] = [
  'Validating CSV rows and required fields...',
  'Checking rules and references...',
  'Saving records to database...',
];

/**
 * Blocking full-screen progress overlay matching BookingsPage CSV import behavior.
 */
export function CsvImportProgressOverlay({
  active,
  title,
  subtitle,
  progress: controlledProgress,
  elapsedSeconds: controlledElapsed,
  stages = DEFAULT_STAGES,
}: CsvImportProgressOverlayProps) {
  const internal = useCsvImportProgress(active && controlledProgress === undefined);
  const progress = controlledProgress ?? internal.progress;
  const elapsedSeconds = controlledElapsed ?? internal.elapsedSeconds;

  if (!active) return null;

  const pct = Math.round(progress);
  const stageLabel = pct < 35 ? stages[0] : pct < 70 ? stages[1] : stages[2];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-md cursor-wait"
    >
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-cyan-500/30 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-300">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
          <div>
            <h4 className="text-sm font-semibold text-white">{title}</h4>
            <p className="text-xs text-slate-400">
              {subtitle ? `${subtitle} · ` : ''}
              {elapsedSeconds}s elapsed
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-cyan-200">{stageLabel}</span>
            <span className="font-mono font-semibold text-white">{pct}%</span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-emerald-400 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        <p className="text-[11px] text-slate-400">
          All controls are locked until the import finishes or is rejected. Do not close or refresh this tab.
        </p>
      </div>
    </div>
  );
}
