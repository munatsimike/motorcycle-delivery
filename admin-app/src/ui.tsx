import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from './lib/client';
import { label } from './lib/labels';

const GOOD = new Set(['APPROVED', 'VERIFIED', 'DELIVERED', 'AVAILABLE', 'ACTIVE', 'SENT', 'credited']);
const BAD = new Set(['REJECTED', 'NOT_APPROVED', 'SUSPENDED', 'REVOKED', 'CANCELLED', 'FAILED', 'credited_conflict', 'REVERSED']);
const WARN = new Set(['PENDING', 'UNRESOLVED', 'SEARCHING', 'NO_RIDER_FOUND', 'CREATED', 'verified_uncredited', 'EXPIRED']);
const INFO = new Set(['BUSY', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_PICKUP', 'ARRIVED_AT_DROPOFF']);

// Preserve the native link for keyboard navigation and browser link actions.
// A click on a non-interactive cell uses the same destination.
export function ClickableTableRow({ to, children }: { to?: string; children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <tr className={to ? 'clickable-table-row' : undefined} onClick={to ? (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      if (!(event.target instanceof Element) || event.target.closest('a, button, input, select, textarea, label, [role="button"], [role="link"], [contenteditable="true"]')) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.anchorNode && event.currentTarget.contains(selection.anchorNode)) return;
      navigate(to);
    } : undefined}>
      {children}
    </tr>
  );
}

export function Status({ value }: { value: string }) {
  const tone = GOOD.has(value) ? 'good' : BAD.has(value) ? 'bad' : WARN.has(value) ? 'warn' : INFO.has(value) ? 'info' : '';
  return <span className={`pill ${tone}`}>{label(value)}</span>;
}

export function Bars({ items }: { items: Array<{ label: string; value: number }> }) {
  const max = Math.max(1, ...items.map((item) => item.value));
  return (
    <ul className="bars">
      {items.map((item) => (
        <li key={item.label}>
          <span>{item.label}</span>
          <span className="track" aria-hidden="true">
            <span style={{ width: `${Math.round((item.value / max) * 100)}%` }} />
          </span>
          <b>{item.value}</b>
        </li>
      ))}
    </ul>
  );
}

export function textOf(error: unknown): string {
  if (error instanceof ApiError && error.status === 400 &&
    /^Validation failed \(uuid(?: v \d+)? is expected\)$/i.test(error.message.trim())) {
    return 'Invalid record ID.';
  }
  return error instanceof Error ? error.message : 'The request could not be completed.';
}

export function Loading({ label: text }: { label: string }) {
  return (
    <p className="note admin-loading" role="status">
      <span className="admin-loading-spinner" aria-hidden="true">
        {Array.from({ length: 12 }, (_, index) => (
          <span className="admin-loading-segment" key={index} />
        ))}
      </span>
      <span>{text}</span>
    </p>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="note">{children}</p>;
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <p className="error" role="alert">{children}</p>;
}

export function SuccessNote({ children }: { children: ReactNode }) {
  return <p className="success" role="status">{children}</p>;
}

export function Pager({ page, totalPages, onPage }: { page: number; totalPages: number; onPage: (page: number) => void }) {
  return (
    <div className="pager">
      <button className="button-secondary" type="button" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span>Page {page} of {Math.max(totalPages, 1)}</span>
      <button className="button-secondary" type="button" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

type DialogProps = {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busy?: boolean;
  danger?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onClose: () => void;
};

export function Dialog({ title, children, confirmLabel, busy, danger, confirmDisabled, onConfirm, onClose }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  const busyRef = useRef(busy);
  closeRef.current = onClose;
  busyRef.current = busy;
  useEffect(() => {
    const node = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    // Start on the safe action for confirmation dialogs.
    node?.querySelector<HTMLElement>('.dialog-actions .button-cancel')?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busyRef.current) {
        event.preventDefault();
        closeRef.current();
      }
      if (event.key !== 'Tab' || !node) {
        return;
      }
      const items = [...node.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href]')].filter((item) => !item.hasAttribute('disabled'));
      if (items.length === 0) {
        event.preventDefault();
        node.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (!items.includes(document.activeElement as HTMLElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, []);

  return (
    <div className="dialog-scrim">
      <div ref={ref} className="dialog" role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        <div className="dialog-body">{children}</div>
        <div className="dialog-actions">
          <button className="button-cancel" type="button" disabled={busy} onClick={onClose}>Cancel</button>
          <button className={danger ? 'button-danger' : 'button'} type="button" disabled={busy || confirmDisabled} onClick={onConfirm}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
