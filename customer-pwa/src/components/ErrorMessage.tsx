import type { ReactNode } from 'react';
import { customerFacingMessage } from './customerMessage';

export function ErrorMessage({ children, id }: { children: ReactNode; id?: string }) {
  const text = typeof children === 'string' ? customerFacingMessage(children) : children;
  return (
    <p id={id} className="message message-error" role="alert">
      {text}
    </p>
  );
}
