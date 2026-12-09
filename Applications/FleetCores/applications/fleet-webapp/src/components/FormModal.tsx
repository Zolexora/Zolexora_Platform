import type { FormEvent, ReactNode } from 'react';
import { AlertCircle, X } from 'lucide-react';

export type FormModalSize = 'wide' | 'compact';

export interface FormModalProps {
  isOpen?: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  headerActions?: ReactNode;
  size?: FormModalSize;
  error?: ReactNode;
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  noValidate?: boolean;
  zIndexClass?: string;
  footer?: ReactNode;
  bodyClassName?: string;
  locked?: boolean;
  children: ReactNode;
}

const SIZE_STYLES: Record<FormModalSize, { overlay: string; dialog: string }> = {
  wide: {
    overlay: 'p-4 sm:p-8 lg:p-[50px]',
    dialog: 'flex max-h-full w-full max-w-none flex-col rounded-2xl border border-slate-800 bg-slate-900 p-6 sm:p-8 shadow-2xl',
  },
  compact: {
    overlay: 'p-4',
    dialog: 'flex max-h-[90vh] w-full max-w-xl flex-col rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl',
  },
};

/**
 * Unified modal shell providing two standard Booking-inspired form templates:
 * - `wide`: full-viewport padded workspace for complex, multi-section forms.
 * - `compact`: smaller focused modal for quick create/edit/action forms.
 */
export function FormModal({
  isOpen = true,
  onClose,
  title,
  subtitle,
  headerActions,
  size = 'compact',
  error,
  onSubmit,
  noValidate,
  zIndexClass = 'z-50',
  footer,
  bodyClassName = 'space-y-4',
  locked = false,
  children,
}: FormModalProps) {
  if (!isOpen) return null;

  const styles = SIZE_STYLES[size];

  const bodyAndFooter = (
    <>
      <div className={`min-h-0 flex-1 overflow-y-auto pr-2 ${bodyClassName}`}>
        {children}
      </div>
      {footer && (
        <div className="mt-4 flex shrink-0 items-center justify-end gap-3 border-t border-slate-800 pt-4">
          {footer}
        </div>
      )}
    </>
  );

  return (
    <div className={`fixed inset-0 ${zIndexClass} flex items-center justify-center overflow-hidden bg-black/70 backdrop-blur-sm ${styles.overlay}`}>
      <div className={styles.dialog}>
        <div className="mb-4 flex shrink-0 items-center justify-between border-b border-slate-800 pb-4">
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-white">{title}</h3>
            {subtitle && <p className="text-xs text-slate-400">{subtitle}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {headerActions}
            <button
              type="button"
              disabled={locked}
              onClick={locked ? undefined : onClose}
              aria-label="Close modal"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white disabled:pointer-events-none disabled:opacity-40"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-4 flex shrink-0 items-center gap-2 rounded-xl border border-rose-500/20 bg-rose-500/10 p-3 text-sm text-rose-400">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {onSubmit ? (
          <form noValidate={noValidate} onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
            {bodyAndFooter}
          </form>
        ) : (
          bodyAndFooter
        )}
      </div>
    </div>
  );
}
