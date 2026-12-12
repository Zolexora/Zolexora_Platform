import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings } from 'lucide-react';

export type RowActionTone = 'default' | 'primary' | 'amber' | 'emerald' | 'rose' | 'cyan';

export interface RowActionItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  onClick?: () => void;
  href?: string;
  target?: string;
  rel?: string;
  disabled?: boolean;
  tone?: RowActionTone;
  hidden?: boolean;
}

interface RowActionsMenuProps {
  items: RowActionItem[];
  align?: 'left' | 'right';
  label?: string;
  fallback?: React.ReactNode;
}

const TONE_CLASSES: Record<RowActionTone, string> = {
  default: 'text-slate-200 hover:bg-slate-800 hover:text-white',
  primary: 'text-indigo-300 hover:bg-indigo-500/15 hover:text-indigo-200',
  amber: 'text-amber-300 hover:bg-amber-500/15 hover:text-amber-200',
  emerald: 'text-emerald-300 hover:bg-emerald-500/15 hover:text-emerald-200',
  rose: 'text-rose-300 hover:bg-rose-500/15 hover:text-rose-200',
  cyan: 'text-cyan-300 hover:bg-cyan-500/15 hover:text-cyan-200',
};

export function RowActionsMenu({
  items,
  align = 'right',
  label = 'Actions',
  fallback = null,
}: RowActionsMenuProps) {
  const visibleItems = useMemo(() => items.filter((item) => !item.hidden), [items]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 196,
  });

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = 204;
    const estimatedHeight = Math.min(320, visibleItems.length * 36 + 12);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUpward = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
    const top = openUpward
      ? Math.max(8, rect.top - estimatedHeight - 4)
      : Math.min(window.innerHeight - estimatedHeight - 8, rect.bottom + 4);
    const rawLeft = align === 'right' ? rect.right - width : rect.left;
    const left = Math.min(Math.max(8, rawLeft), Math.max(8, window.innerWidth - width - 8));
    setMenuPos({ top, left, width });
  };

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();

    const handleOutside = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    const handleScrollOrResize = () => updatePosition();

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [isOpen, visibleItems.length, align]);

  if (visibleItems.length === 0) {
    return <>{fallback}</>;
  }

  return (
    <div className={`inline-flex ${align === 'right' ? 'justify-end' : 'justify-start'}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={label}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`inline-flex items-center justify-center rounded-lg border p-1.5 transition ${
          isOpen
            ? 'border-cyan-500/60 bg-slate-800 text-white'
            : 'border-slate-700/80 bg-slate-800/80 text-slate-300 hover:border-slate-600 hover:bg-slate-700 hover:text-white'
        }`}
      >
        <Settings className="h-4 w-4" />
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{
              position: 'fixed',
              top: menuPos.top,
              left: menuPos.left,
              width: menuPos.width,
              zIndex: 9999,
            }}
            className="rounded-xl border border-slate-700 bg-slate-900 p-1.5 shadow-2xl"
          >
            {visibleItems.map((item) => {
              const cls = `flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition ${
                TONE_CLASSES[item.tone || 'default']
              } disabled:cursor-not-allowed disabled:opacity-45`;

              if (item.href) {
                return (
                  <a
                    key={item.key}
                    role="menuitem"
                    href={item.href}
                    target={item.target}
                    rel={item.rel}
                    onClick={() => setIsOpen(false)}
                    className={cls}
                  >
                    {item.icon && <span className="shrink-0">{item.icon}</span>}
                    <span className="truncate">{item.label}</span>
                  </a>
                );
              }

              return (
                <button
                  key={item.key}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    setIsOpen(false);
                    item.onClick?.();
                  }}
                  className={cls}
                >
                  {item.icon && <span className="shrink-0">{item.icon}</span>}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}
