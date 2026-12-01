import type { ReactNode } from 'react';

/** Read-only label/value pairs. Keep editable form labels and table cells separate. */
export function DetailFields({ children }: { children: ReactNode }) {
  return <dl className="detail-fields">{children}</dl>;
}

export function DetailField({ label, children, valueClassName }: {
  label: string;
  children: ReactNode;
  valueClassName?: string;
}) {
  return <><dt>{label}</dt><dd className={valueClassName}>{children}</dd></>;
}
