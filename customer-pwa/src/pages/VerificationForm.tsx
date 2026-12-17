import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  resendWhatsAppLogin,
  resendWhatsAppRegistration,
  startWhatsAppLogin,
  startWhatsAppRegistration,
  verifyWhatsAppLogin,
  verifyWhatsAppRegistration,
} from '../auth/api';
import { isVerificationCode } from '../auth/code';
import type { AuthFlow, AuthSession } from '../auth/contracts';
import { normalizePhone } from '../auth/phone';
import { clearPendingVerification, readPendingVerification, savePendingVerification } from '../auth/pending';
import { saveRegistrationProof, storeProof } from '../auth/proof';
import { clearReturnPath, readReturnPath, safeReturnPath } from '../auth/returnPath';
import { useSession } from '../auth/sessionContext';
import { prefetchHomePage } from '../app/lazyRoute';
import { beginPageTransition, beginPreparedPageTransition } from '../motion/pageTransition';
import { AuthBack } from '../components/AuthBack';
import { BrandMark } from '../components/BrandMark';
import { Button } from '../components/Button';
import { ButtonSpinner } from '../components/ButtonSpinner';
import { pageActionFeedback } from '../components/buttonState';
import { ErrorMessage } from '../components/ErrorMessage';
import { OtpCodeBoxes } from '../components/OtpCodeBoxes';
import { ZimbabwePhoneField } from '../components/ZimbabwePhoneField';
import { Loading } from '../components/Loading';
import { Page } from '../components/Page';

const RESEND_COOLDOWN_MS = 60_000;
const ACCOUNT_NOT_FOUND = 'No account found. Sign up.';
const SIGN_IN_INSTEAD = 'Account already exists. Sign in.';

type VerificationFormProps = {
  flow: AuthFlow;
  title: string;
};

export function VerificationForm({ flow, title }: VerificationFormProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const { status, saveSession } = useSession();
  const step = params.get('step') === 'code' ? 'code' : 'phone';
  const returnPath = safeReturnPath(fromState(location.state)) ?? readReturnPath();
  const notice = noticeFrom(location.state);

  useEffect(() => {
    if (status !== 'signed-in') {
      return;
    }
    clearReturnPath();
    navigate(returnPath ?? '/home', { replace: true });
  }, [navigate, returnPath, status]);

  if (status === 'loading') {
    return (
      <Page title={title}>
        <Loading label="Checking your session" />
      </Page>
    );
  }

  if (status === 'signed-in') {
    return (
      <Page title={title}>
        <Loading label="Opening your account" />
      </Page>
    );
  }

  if (step === 'code') {
    return <CodeStep flow={flow} title={title} returnPath={returnPath} onSession={saveSession} />;
  }

  return <PhoneStep flow={flow} title={title} notice={notice} />;
}

function PhoneStep({ flow, title, notice }: { flow: AuthFlow; title: string; notice: string | null }) {
  const navigate = useNavigate();
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isLoading) {
      return;
    }
    setError(null);
    let normalized = '';
    try {
      normalized = normalizePhone(phone);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Enter a valid phone number.');
      return;
    }
    setIsLoading(true);
    try {
      if (flow === 'whatsapp_login') {
        const started = await startWhatsAppLogin(normalized);
        if (started.status === 'unavailable') {
          setError(ACCOUNT_NOT_FOUND);
          return;
        }
      } else {
        await startWhatsAppRegistration(normalized);
      }
      savePendingVerification({ flow, phone: normalized });
      const destination = flow === 'whatsapp_login' ? '/sign-in?step=code' : '/create-account?step=code';
      beginPageTransition(() => navigate(destination, { replace: true }), destination);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not send the code. Try again.');
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Page title={title} leading={<BrandMark />}>
      <p className="lede auth-phone-lede">We will send a verification code on WhatsApp.</p>
      <form className="stack" onSubmit={(event) => { void submit(event); }}>
        <ZimbabwePhoneField
          id={flow === 'whatsapp_login' ? 'sign-in-phone' : 'create-phone'}
          label="WhatsApp number"
          placeholder="WhatsApp number"
          value={phone}
          onChange={setPhone}
          disabled={isLoading}
          required
          error={error}
          notice={notice}
        />
        <Button type="submit" disabled={isLoading}>
          {isLoading ? <><ButtonSpinner />{pageActionFeedback('sendCode', true)?.label}</> : 'Send code'}
        </Button>
        <p className="auth-switch">
          {flow === 'whatsapp_login' ? (
            <>Don't have an account? <Link to="/create-account">Sign up</Link></>
          ) : (
            <>Already have an account? <Link to="/sign-in">Sign in</Link></>
          )}
        </p>
      </form>
    </Page>
  );
}

function CodeStep({
  flow,
  title,
  returnPath,
  onSession,
}: {
  flow: AuthFlow;
  title: string;
  returnPath: string | null;
  onSession: (session: AuthSession) => void;
}) {
  const navigate = useNavigate();
  const phone = readPendingVerification(flow);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [resendAvailableAt, setResendAvailableAt] = useState(() => Date.now() + RESEND_COOLDOWN_MS);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    prefetchHomePage();
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  if (!phone) {
    return (
      <>
        <AuthBack to={flow === 'whatsapp_login' ? '/sign-in' : '/create-account'} />
        <Page title={title}>
          <div className="message-with-action">
            <ErrorMessage>Request a new code.</ErrorMessage>
          </div>
        </Page>
      </>
    );
  }

  const verifiedPhone = phone;
  const secondsRemaining = Math.max(0, Math.ceil((resendAvailableAt - now) / 1000));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isLoading) {
      return;
    }
    if (!isVerificationCode(code)) {
      setError('Enter the code.');
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const result = flow === 'whatsapp_login'
        ? await verifyWhatsAppLogin(verifiedPhone, code)
        : await verifyWhatsAppRegistration(verifiedPhone, code);
      if ('accessToken' in result) {
        clearPendingVerification();
        const destination = returnPath ?? '/home';
        void beginPreparedPageTransition(destination, () => {
          onSession(result);
          navigate(destination, { replace: true });
        }, destination);
        return;
      }
      if (result.status === 'sign_in') {
        setError(SIGN_IN_INSTEAD);
        return;
      }
      const proof = storeProof(result.registrationToken, result.fullName ?? '', result.address ?? '');
      if (!proof) {
        setError('Verify your number again.');
        return;
      }
      clearPendingVerification();
      saveRegistrationProof(proof);
      beginPageTransition(() => navigate('/create-account?step=details', { replace: true }), '/create-account?step=details');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not verify code. Try again.');
    } finally {
      setIsLoading(false);
    }
  }

  async function resend() {
    if (isLoading || isResending || secondsRemaining > 0) {
      return;
    }
    setIsResending(true);
    setError(null);
    try {
      if (flow === 'whatsapp_login') {
        const started = await resendWhatsAppLogin(verifiedPhone);
        if (started.status === 'unavailable') {
          setError(ACCOUNT_NOT_FOUND);
          return;
        }
      } else {
        await resendWhatsAppRegistration(verifiedPhone);
      }
      setResendAvailableAt(Date.now() + RESEND_COOLDOWN_MS);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not send a new code. Try again.');
    } finally {
      setIsResending(false);
    }
  }

  return (
    <>
    <AuthBack to={flow === 'whatsapp_login' ? '/sign-in' : '/create-account'} />
    <Page title={title}>
      <p className="lede">Enter the WhatsApp code for {phone}.</p>
      <form className="stack" onSubmit={(event) => { void submit(event); }}>
        <div className="field-control">
        <OtpCodeBoxes
          id={flow === 'whatsapp_login' ? 'sign-in-code' : 'create-code'}
          value={code}
          onChange={setCode}
          disabled={isLoading}
          invalid={Boolean(error)}
          describedBy={error ? 'verification-code-error' : undefined}
        />
        {error ? <ErrorMessage id="verification-code-error">{error}</ErrorMessage> : null}
        {error === SIGN_IN_INSTEAD ? <Link to="/sign-in">Go to sign in</Link> : null}
        </div>
        <Button type="submit" disabled={isLoading || isResending || code.length !== 6}>
          {isLoading ? <><ButtonSpinner />{pageActionFeedback(flow === 'whatsapp_login' ? 'signIn' : 'verify', true)?.label}</> : 'Verify code'}
        </Button>
      </form>
      <Button type="button" variant="secondary" className={flow === 'whatsapp_login' ? 'auth-resend' : undefined} disabled={isLoading || isResending || secondsRemaining > 0} onClick={() => { void resend(); }}>
        {isResending ? <><ButtonSpinner />{pageActionFeedback('sendCode', true)?.label}</> : secondsRemaining > 0 ? `Resend code in ${secondsRemaining}s` : 'Resend code'}
      </Button>
      <button
        type="button"
        className="button auth-different-number"
        onClick={() => {
          clearPendingVerification();
          const destination = flow === 'whatsapp_login' ? '/sign-in' : '/create-account';
          beginPageTransition(() => navigate(destination, { replace: true }), destination);
        }}
      >
        Use a different number
      </button>
    </Page>
    </>
  );
}

function fromState(state: unknown): unknown {
  if (!state || typeof state !== 'object' || !('from' in state)) {
    return null;
  }
  return state.from;
}

function noticeFrom(state: unknown): string | null {
  if (!state || typeof state !== 'object' || !('notice' in state)) {
    return null;
  }
  return typeof state.notice === 'string' && state.notice.trim() ? state.notice.trim() : null;
}
