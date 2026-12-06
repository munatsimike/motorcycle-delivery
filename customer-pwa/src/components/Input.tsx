import type { InputHTMLAttributes } from 'react';
import { ErrorMessage } from './ErrorMessage';

type InputProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  id: string;
  error?: string | null;
};

export function Input({ label, id, error = null, ...props }: InputProps) {
  const errorId = error ? `${id}-error` : undefined;
  return (
    <label className="field" htmlFor={id}>
      {label}
      <span className="field-control">
        <input id={id} {...props} aria-invalid={error ? true : undefined} aria-describedby={errorId} />
        {errorId ? <ErrorMessage id={errorId}>{error}</ErrorMessage> : null}
      </span>
    </label>
  );
}
