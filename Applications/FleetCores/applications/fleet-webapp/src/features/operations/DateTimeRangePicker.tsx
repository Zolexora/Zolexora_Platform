import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';

type DateTimeRangePickerProps = {
  from: string;
  to: string;
  onApply: (from: string, to: string) => void;
};

type DraftRange = {
  fromDate: string;
  toDate: string;
  fromHour: string;
  fromMinute: string;
  toHour: string;
  toMinute: string;
};

const pad = (value: number) => String(value).padStart(2, '0');
const toDateKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const monthStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1);
const shiftMonth = (date: Date, amount: number) => new Date(date.getFullYear(), date.getMonth() + amount, 1);
const DEFAULT_DRAFT: DraftRange = { fromDate: '', toDate: '', fromHour: '00', fromMinute: '00', toHour: '23', toMinute: '59' };

function readValue(value: string, defaultHour: string, defaultMinute: string) {
  if (!value) return { date: '', hour: defaultHour, minute: defaultMinute };
  const [date, time = ''] = value.split('T');
  const [hour = defaultHour, minute = defaultMinute] = time.split(':');
  return { date, hour: hour || defaultHour, minute: minute || defaultMinute };
}

function formatDate(date: string) {
  if (!date) return 'dd-mm-yyyy';
  const [year, month, day] = date.split('-');
  return `${day}-${month}-${year}`;
}

function CalendarMonth({
  month,
  fromDate,
  toDate,
  onSelect,
}: {
  month: Date;
  fromDate: string;
  toDate: string;
  onSelect: (day: Date) => void;
}) {
  const first = monthStart(month);
  const gridStart = new Date(first.getFullYear(), first.getMonth(), -first.getDay() + 1);
  const days = Array.from({ length: 42 }, (_, index) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index));
  const monthLabel = month.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });

  return <div className="min-w-0 flex-1">
    <h3 className="mb-3 text-center text-sm font-semibold text-[var(--ink)]">{monthLabel}</h3>
    <div className="grid grid-cols-7 text-center text-[11px] font-semibold text-[var(--muted)]">
      {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => <span key={day} className="py-1">{day}</span>)}
    </div>
    <div className="grid grid-cols-7 gap-y-1 text-center">
      {days.map((day) => {
        const key = toDateKey(day);
        const inMonth = day.getMonth() === month.getMonth();
        const isStart = key === fromDate;
        const isEnd = key === toDate;
        const inRange = Boolean(fromDate && toDate && key > fromDate && key < toDate);
        return <button key={key} type="button" onClick={() => onSelect(day)}
          aria-pressed={isStart || isEnd}
          className={`mx-auto grid h-8 w-8 place-items-center rounded-md text-xs transition ${
            isStart || isEnd ? 'bg-[var(--accent)] font-semibold text-white' :
            inRange ? 'rounded-none bg-[var(--accent)]/15 text-[var(--ink)]' :
            inMonth ? 'text-[var(--ink)] hover:bg-[var(--page-bg)]' : 'text-[var(--muted)]/60 hover:bg-[var(--page-bg)]'
          }`}>
          {day.getDate()}
        </button>;
      })}
    </div>
  </div>;
}

export function DateTimeRangePicker({ from, to, onApply }: DateTimeRangePickerProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DraftRange>(DEFAULT_DRAFT);
  const [displayMonth, setDisplayMonth] = useState(() => monthStart(new Date()));
  const [position, setPosition] = useState({ top: 0, left: 0, width: 560 });

  const showPicker = () => {
    const start = readValue(from, '00', '00');
    const end = readValue(to, '23', '59');
    setDraft({ fromDate: start.date, toDate: end.date, fromHour: start.hour, fromMinute: start.minute, toHour: end.hour, toMinute: end.minute });
    setDisplayMonth(monthStart(start.date ? new Date(`${start.date}T12:00:00`) : new Date()));
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const width = Math.min(560, window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      const height = 430;
      const top = rect.bottom + height > window.innerHeight ? Math.max(8, rect.top - height - 8) : rect.bottom + 6;
      setPosition({ top, left, width });
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', closeOnOutside);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('mousedown', closeOnOutside);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  const chooseDate = (date: Date) => {
    const selected = toDateKey(date);
    setDraft((current) => {
      if (!current.fromDate || current.toDate) return { ...current, fromDate: selected, toDate: '' };
      if (selected < current.fromDate) return { ...current, fromDate: selected, toDate: current.fromDate };
      return { ...current, toDate: selected };
    });
  };

  const timeSelect = (value: string, onChange: (value: string) => void, label: string, max: number) => <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className="h-7 rounded border border-[var(--border)] bg-[var(--page-bg)] px-1 text-xs text-[var(--ink)]">
    {Array.from({ length: max + 1 }, (_, number) => <option key={number} value={pad(number)}>{pad(number)}</option>)}
  </select>;

  const rangeLabel = from || to
    ? `${formatDate(readValue(from, '00', '00').date)} ${from ? readValue(from, '00', '00').hour + ':' + readValue(from, '00', '00').minute : '00:00'} – ${formatDate(readValue(to, '23', '59').date)} ${to ? readValue(to, '23', '59').hour + ':' + readValue(to, '23', '59').minute : '23:59'}`
    : 'Select date and time range';

  return <>
    <button ref={triggerRef} type="button" onClick={showPicker} className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-2.5 text-xs text-[var(--ink)] hover:bg-[var(--surface)]">
      <CalendarDays className="h-3.5 w-3.5 text-[var(--muted)]" /><span>{rangeLabel}</span>
    </button>
    {open && createPortal(<div ref={panelRef} style={{ position: 'fixed', top: position.top, left: position.left, width: position.width, zIndex: 9999 }} className="rounded-xl border border-[var(--border)] bg-[var(--surface-solid)] p-4 text-[var(--ink)] shadow-2xl">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" aria-label="Previous month" onClick={() => setDisplayMonth((month) => shiftMonth(month, -1))} className="rounded-md p-1.5 text-[var(--muted)] hover:bg-[var(--page-bg)] hover:text-[var(--ink)]"><ChevronLeft className="h-4 w-4" /></button>
        <button type="button" aria-label="Next month" onClick={() => setDisplayMonth((month) => shiftMonth(month, 1))} className="rounded-md p-1.5 text-[var(--muted)] hover:bg-[var(--page-bg)] hover:text-[var(--ink)]"><ChevronRight className="h-4 w-4" /></button>
      </div>
      <div className="flex gap-5">
        <CalendarMonth month={displayMonth} fromDate={draft.fromDate} toDate={draft.toDate} onSelect={chooseDate} />
        <CalendarMonth month={shiftMonth(displayMonth, 1)} fromDate={draft.fromDate} toDate={draft.toDate} onSelect={chooseDate} />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-5 border-t border-[var(--border)] pt-3">
        <div className="flex items-center justify-center gap-1"><span className="sr-only">Start time</span>{timeSelect(draft.fromHour, (fromHour) => setDraft((current) => ({ ...current, fromHour })), 'Start hour', 23)}<span>:</span>{timeSelect(draft.fromMinute, (fromMinute) => setDraft((current) => ({ ...current, fromMinute })), 'Start minute', 59)}</div>
        <div className="flex items-center justify-center gap-1"><span className="sr-only">End time</span>{timeSelect(draft.toHour, (toHour) => setDraft((current) => ({ ...current, toHour })), 'End hour', 23)}<span>:</span>{timeSelect(draft.toMinute, (toMinute) => setDraft((current) => ({ ...current, toMinute })), 'End minute', 59)}</div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-[var(--border)] pt-3 text-xs">
        <span className="text-[var(--muted)]">{draft.fromDate ? `${formatDate(draft.fromDate)} ${draft.fromHour}:${draft.fromMinute}` : 'Start'} – {draft.toDate ? `${formatDate(draft.toDate)} ${draft.toHour}:${draft.toMinute}` : 'End'}</span>
        <div className="flex shrink-0 items-center gap-2"><button type="button" onClick={() => setOpen(false)} className="rounded-md border border-[var(--border)] px-3 py-1.5 text-[var(--muted)] hover:bg-[var(--page-bg)]">Cancel</button><button type="button" onClick={() => {
          const startDate = draft.fromDate || draft.toDate;
          const endDate = draft.toDate || draft.fromDate;
          onApply(startDate ? `${startDate}T${draft.fromHour}:${draft.fromMinute}` : '', endDate ? `${endDate}T${draft.toHour}:${draft.toMinute}` : '');
          setOpen(false);
        }} className="rounded-md bg-[var(--accent)] px-3 py-1.5 font-semibold text-white hover:opacity-90">Apply</button></div>
      </div>
    </div>, document.body)}
  </>;
}
