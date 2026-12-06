import type { ReactNode } from 'react';

export function ErrorMessage({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} className="message message-error" role="alert">
      {children}
    </p>
  );
}
