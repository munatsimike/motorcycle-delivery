import flag from '../assets/zimbabwe-flag.webp';
import { localPhoneEntry } from '../auth/phone';
import { ErrorMessage } from './ErrorMessage';

type ZimbabwePhoneFieldProps = {
  id: string;
  label?: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  autoComplete?: string;
  error?: string | null;
  notice?: string | null;
};

export function ZimbabwePhoneField({
  id,
  label = 'Phone number',
  placeholder = 'Phone number',
  value,
  onChange,
  disabled = false,
  required = false,
  autoComplete = 'tel',
  error = null,
  notice = null,
}: ZimbabwePhoneFieldProps) {
  const noticeId = notice && notice !== error ? `${id}-notice` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [noticeId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <label className="field" htmlFor={id}>
      {label}
      <span className="field-control">
      <span className="phone-field">
        <span className="phone-field-prefix">
          <img src={flag} alt="" width={28} height={22} />
          <span>+263</span>
        </span>
        <span className="phone-field-divider" aria-hidden="true" />
        <input
          id={id}
          type="tel"
          inputMode="tel"
          autoComplete={autoComplete}
          placeholder={placeholder}
          maxLength={16}
          value={value}
          disabled={disabled}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => onChange(localPhoneEntry(event.target.value))}
        />
      </span>
      {noticeId ? <ErrorMessage id={noticeId}>{notice}</ErrorMessage> : null}
      {errorId ? <ErrorMessage id={errorId}>{error}</ErrorMessage> : null}
      </span>
    </label>
  );
}
