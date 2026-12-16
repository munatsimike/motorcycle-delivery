import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { completeWhatsAppRegistration } from '../auth/api';
import { ApiError } from '../api/client';
import { registrationDetailsIssue, registrationNameFieldError } from '../auth/name';
import { formatPersonName } from '../text/format';
import { clearRegistrationProof, readRegistrationProof, saveRegistrationProof, verifiedRegistrationPhone } from '../auth/proof';
import { readReturnPath, safeReturnPath } from '../auth/returnPath';
import { useSession } from '../auth/sessionContext';
import { prefetchHomePage } from '../app/lazyRoute';
import { beginPreparedPageTransition } from '../motion/pageTransition';
import { VerificationForm } from './VerificationForm';
import { AuthBack } from '../components/AuthBack';
import { AuthScreen } from '../components/AuthScreen';
import { Button } from '../components/Button';
import { ButtonSpinner } from '../components/ButtonSpinner';
import { pageActionFeedback } from '../components/buttonState';
import { ErrorMessage } from '../components/ErrorMessage';
import { Input } from '../components/Input';
import { Page } from '../components/Page';

export function CreateAccountPage() {
  const [params] = useSearchParams();
  if (params.get('step') === 'details') {
    return <RegistrationDetails />;
  }
  return (
    <AuthScreen>
      <VerificationForm flow="whatsapp_registration" title="Create account" />
    </AuthScreen>
  );
}

function RegistrationDetails() {
  const navigate = useNavigate();
  const location = useLocation();
  const { saveSession } = useSession();
  const proof = readRegistrationProof();
  const [fullName, setFullName] = useState(proof?.fullName ?? '');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const phone = proof ? verifiedRegistrationPhone(proof.registrationToken) : null;

  useEffect(() => {
    prefetchHomePage();
  }, []);

  if (!proof) {
    return (
      <AuthScreen>
        <AuthBack to="/" />
        <Page title="Create account">
          <div className="message-with-action">
            <ErrorMessage>Verify your number again.</ErrorMessage>
            <Button to="/create-account" variant="secondary">Start again</Button>
          </div>
        </Page>
      </AuthScreen>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isLoading || !proof) {
      return;
    }
    const name = formatPersonName(fullName);
    setFullName(name);
    const issue = registrationDetailsIssue(name);
    if (issue) {
      setError(issue);
      return;
    }
    saveRegistrationProof({ ...proof, fullName: name, address: '' });
    setIsLoading(true);
    setError(null);
    try {
      const session = await completeWhatsAppRegistration({
        registrationToken: proof.registrationToken,
        fullName: name,
      });
      clearRegistrationProof();
      const destination = safeReturnPath(fromState(location.state)) ?? readReturnPath() ?? '/home';
      void beginPreparedPageTransition(destination, () => {
        saveSession(session);
        navigate(destination, { replace: true });
      }, destination);
    } catch (caught) {
      if (caught instanceof ApiError && (caught.status === 401 || caught.status === 403)) {
        clearRegistrationProof();
        setError('Verify your number again.');
        return;
      }
      setError(caught instanceof Error ? caught.message : 'Could not create the account. Try again.');
    } finally {
      setIsLoading(false);
    }
  }

  const nameError = registrationNameFieldError(error);
  const actionError = error && error !== nameError ? error : null;

  return (
    <AuthScreen>
      <AuthBack to="/create-account" />
      <Page title="Your details">
        <p className="lede">Your number is verified. Add the details for this customer account.</p>
        {phone ? <p className="message message-info">Phone number verified.</p> : null}
        <form className="stack" onSubmit={(event) => { void submit(event); }}>
          <Input
            id="create-name"
            label="Full name"
            placeholder="e.g. John Muti"
            autoComplete="name"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            onBlur={() => setFullName((current) => formatPersonName(current))}
            disabled={isLoading}
            required
            error={nameError}
          />
          <div className="message-with-action">
          {actionError ? <ErrorMessage>{actionError}</ErrorMessage> : null}
          <Button type="submit" disabled={isLoading}>
            {isLoading ? <><ButtonSpinner />{pageActionFeedback('createAccount', true)?.label}</> : 'Create account'}
          </Button>
          </div>
        </form>
      </Page>
    </AuthScreen>
  );
}

function fromState(state: unknown): unknown {
  if (!state || typeof state !== 'object' || !('from' in state)) {
    return null;
  }
  return state.from;
}
