import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface SearchableOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

export interface SearchableSelectProps
  extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'children'> {
  children?: React.ReactNode;
  options?: SearchableOption[];
  searchPlaceholder?: string;
  emptyText?: string;
  placeholder?: string;
}

const LAYOUT_TOKEN_RE =
  /^(?:(?:sm|md|lg|xl|2xl):)?(?:col-span-|row-span-|col-start-|col-end-|w-|min-w-|max-w-|flex-1|flex-auto|flex-none|flex-initial|shrink|grow|self-|m[trblxy]?-)/;

function splitLayoutClasses(rawClassName: string): {
  layoutClasses: string;
  buttonClasses: string;
} {
  const tokens = rawClassName.split(/\s+/).filter(Boolean);
  const layout: string[] = [];
  const visual: string[] = [];
  for (const t of tokens) {
    if (LAYOUT_TOKEN_RE.test(t)) {
      layout.push(t);
    } else {
      visual.push(t);
    }
  }
  return {
    layoutClasses: layout.join(' '),
    buttonClasses: visual.join(' '),
  };
}

function extractNodeText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return '';
}

function parseOptionsFromChildren(
  children: React.ReactNode,
  group?: string,
  out: SearchableOption[] = [],
): SearchableOption[] {
  React.Children.forEach(children, (child) => {
    if (!child) return;
    if (Array.isArray(child)) {
      parseOptionsFromChildren(child, group, out);
      return;
    }
    if (!React.isValidElement<Record<string, unknown>>(child)) return;

    if (child.type === React.Fragment) {
      parseOptionsFromChildren(child.props.children as React.ReactNode, group, out);
      return;
    }
    if (child.type === 'optgroup') {
      const grpLabel = typeof child.props.label === 'string' ? child.props.label : group;
      parseOptionsFromChildren(child.props.children as React.ReactNode, grpLabel, out);
      return;
    }
    if (child.type === 'option') {
      const label = extractNodeText(child.props.children as React.ReactNode).trim();
      const rawVal = child.props.value;
      const value =
        rawVal !== undefined && rawVal !== null ? String(rawVal) : label;
      out.push({
        value,
        label: label || value,
        disabled: Boolean(child.props.disabled),
        group,
      });
      return;
    }
    if (child.props?.children) {
      parseOptionsFromChildren(child.props.children as React.ReactNode, group, out);
    }
  });
  return out;
}

export function SearchableSelect({
  children,
  options: propOptions,
  value,
  defaultValue,
  onChange,
  disabled = false,
  required = false,
  className = '',
  name,
  id,
  searchPlaceholder = 'Search...',
  emptyText = 'No matching options',
  placeholder,
  ...rest
}: SearchableSelectProps) {
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = useState<string>(() =>
    defaultValue !== undefined && defaultValue !== null ? String(defaultValue) : '',
  );
  const currentValue = isControlled
    ? value !== null && value !== undefined
      ? String(value)
      : ''
    : internalValue;

  const parsedOptions = useMemo(
    () => propOptions ?? parseOptionsFromChildren(children),
    [propOptions, children],
  );

  const selectedOption = useMemo(
    () => parsedOptions.find((opt) => opt.value === currentValue) ?? (placeholder && !currentValue ? undefined : parsedOptions[0]),
    [parsedOptions, currentValue, placeholder],
  );

  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [menuPos, setMenuPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ top: 0, left: 0, width: 240, maxHeight: 280 });

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return parsedOptions;
    return parsedOptions.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q) ||
        (opt.group ? opt.group.toLowerCase().includes(q) : false),
    );
  }, [parsedOptions, query]);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpward = spaceBelow < 210 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(150, Math.min(300, openUpward ? spaceAbove - 52 : spaceBelow - 52));
    const estimatedTotal = Math.min(340, maxHeight + 52);
    const top = openUpward
      ? Math.max(8, rect.top - estimatedTotal - 4)
      : Math.min(window.innerHeight - 60, rect.bottom + 4);
    const width = Math.max(rect.width, 200);
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    setMenuPos({ top, left, width, maxHeight });
  };

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 0);
    const handleOutside = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (wrapperRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setIsOpen(false);
    };
    const handleScrollOrResize = () => updatePosition();
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [isOpen]);

  useEffect(() => {
    setHighlightIndex(0);
  }, [query, isOpen]);

  const commitValue = (nextValue: string) => {
    if (!isControlled) {
      setInternalValue(nextValue);
    }
    if (onChange) {
      const syntheticEvent = {
        target: { value: nextValue, name: name ?? '' },
        currentTarget: { value: nextValue, name: name ?? '' },
      } as unknown as React.ChangeEvent<HTMLSelectElement>;
      onChange(syntheticEvent);
    }
    setIsOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!isOpen) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIndex((i) => Math.min(filteredOptions.length - 1, i + 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredOptions[highlightIndex];
      if (target && !target.disabled) {
        commitValue(target.value);
      }
    }
  };

  const displayLabel = selectedOption?.label ?? placeholder ?? 'Select...';
  const isEmptySelection = currentValue === '';
  const hasExplicitClass = className.trim().length > 0;
  const { layoutClasses, buttonClasses } = useMemo(
    () =>
      splitLayoutClasses(
        hasExplicitClass
          ? className
          : 'w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white',
      ),
    [className, hasExplicitClass],
  );

  return (
    <div ref={wrapperRef} className={`relative min-w-0 ${layoutClasses}`}>
      {required && (
        <select
          tabIndex={-1}
          aria-hidden="true"
          required
          disabled={disabled}
          name={name}
          value={currentValue}
          onChange={() => {}}
          className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
        >
          <option value="" />
          {parsedOptions.map((opt, idx) => (
            <option key={`${opt.value}-${idx}`} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      )}

      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={rest['aria-label']}
        title={rest.title ?? displayLabel}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        onClick={() => {
          if (!disabled) {
            setQuery('');
            setIsOpen((prev) => !prev);
          }
        }}
        onKeyDown={handleKeyDown}
        className={`${buttonClasses} w-full flex items-center justify-between gap-2 text-left`}
      >
        <span className={`truncate ${isEmptySelection ? 'text-slate-400' : ''}`}>
          {displayLabel}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              top: menuPos.top,
              left: menuPos.left,
              width: menuPos.width,
              zIndex: 9999,
            }}
            onKeyDown={handleKeyDown}
            className="rounded-xl border border-slate-700 bg-slate-900 shadow-2xl shadow-black/60 overflow-hidden"
          >
            <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-950/80 px-2.5 py-2">
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                className="w-full bg-transparent text-xs text-white placeholder-slate-500 focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                  className="text-slate-400 hover:text-white"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div
              role="listbox"
              style={{ maxHeight: menuPos.maxHeight }}
              className="overflow-y-auto py-1"
            >
              {filteredOptions.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-slate-500">
                  {emptyText}
                </div>
              ) : (
                filteredOptions.map((opt, idx) => {
                  const isSelected = opt.value === currentValue;
                  const isHighlighted = idx === highlightIndex;
                  const prevGroup = idx > 0 ? filteredOptions[idx - 1].group : undefined;
                  const showGroupHeader = Boolean(opt.group && opt.group !== prevGroup);
                  return (
                    <React.Fragment key={`${opt.value}-${idx}`}>
                      {showGroupHeader && (
                        <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-950/40">
                          {opt.group}
                        </div>
                      )}
                      <button
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={opt.disabled}
                        onMouseEnter={() => setHighlightIndex(idx)}
                        onClick={() => {
                          if (!opt.disabled) commitValue(opt.value);
                        }}
                        className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition ${
                          opt.disabled
                            ? 'cursor-not-allowed text-slate-600'
                            : isSelected
                            ? 'bg-navy-600/30 font-semibold text-white'
                            : isHighlighted
                            ? 'bg-slate-800 text-white'
                            : 'text-slate-200 hover:bg-slate-800/80'
                        }`}
                      >
                        <span className="truncate">{opt.label}</span>
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-silver-300" />}
                      </button>
                    </React.Fragment>
                  );
                })
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
