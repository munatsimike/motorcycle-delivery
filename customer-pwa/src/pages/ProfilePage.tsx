import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { deleteProfilePhoto, loadProfilePhoto, uploadProfilePhoto } from '../account/profileApi';
import { loadSessionAccount } from '../account/sessionDataCache';
import { ApiError, isDiscardedRequest } from '../api/client';
import { RecoverableRead, deferredRecovery, type ReadFollowUp, type ReadReason } from '../api/screenRecovery';
import { customerAvatarColors, customerPhotoFileIssue, profileAvatarMark, profileRows } from '../account/profile';
import { clearStoredProfilePhoto, readStoredProfile, storeProfileAccount, storeProfilePhoto } from '../account/profileLoad';
import { isSessionRejection, type CustomerAccount } from '../auth/contracts';
import { isReplacementSignOut } from '../auth/replacementSignOut';
import { holdCustomerLogout } from '../auth/logoutHold';
import { rememberReturnPath } from '../auth/returnPath';
import { useSession } from '../auth/sessionContext';
import { Button } from '../components/Button';
import { ChevronIcon } from '../components/icons';
import { ButtonSpinner } from '../components/ButtonSpinner';
import { pageActionFeedback } from '../components/buttonState';
import { ErrorMessage } from '../components/ErrorMessage';
import { TopSpinner } from '../components/TopSpinner';
import { appearanceLabel, profileSignOutRequest, type AppearanceMode } from '../theme/appearance';
import { useAppearance } from '../theme/appearanceContext';
import { firebasePushConfigured } from '../config/firebaseWeb';
import { notificationAccountIdFromAccessToken, notificationSettingsAction, pushNotificationsDisabled, subscribePushPreference } from '../pwa/pushPolicy';
import { readCustomerPushPermission, subscribeCustomerPushPermission } from '../pwa/pushPermission';
import { setCustomerNotificationsEnabled } from '../pwa/pushSync';
import { beginPageTransition } from '../motion/pageTransition';
import { useInstallPromptAvailable, useIosInstallDevice } from '../pwa/InstallPromptHost';
import { completeIosInstallGuide, installSelection, IOS_INSTALL_DISMISS, IOS_INSTALL_STEPS, IOS_INSTALL_TITLE, requestAppInstall } from '../pwa/installPrompt';
import { DIALOG_CLOSE_MS, motionClass, usePresence } from '../motion/usePresence';
import { useContainedScroll } from '../app/useContainedScroll';
import { readBrowserLocation } from '../home/browserLocation';
import {
  moreLocationRecoveryGuide,
  moreLocationRowVisible,
  observeGeolocationPermission,
  readGeolocationPermission,
  readLocationAccess,
  requestHomeLocation,
  subscribeLocationAccess,
  type GeolocationPermission,
  type LocationRecoveryGuide,
} from '../home/locationNotice';

function MoreRowIcon({ kind }: { kind: string }) {
  const paths: Record<string, ReactNode> = {
    phone: <path d="M6.6 3.5 9 6.8 7.5 9c1.4 3 3.5 5.1 6.5 6.5l2.2-1.5 3.3 2.4-.7 3c-.2.8-1 1.3-1.8 1.2C9.8 19.4 4.6 14.2 3.4 7c-.1-.8.4-1.6 1.2-1.8l2-.7Z" />,
    notifications: <><path d="M6 9a6 6 0 1 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9"/><path d="M10 21a2 2 0 0 0 4 0"/></>,
    appearance: <><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16V4Z"/></>,
    address: <><path d="M4 4h16v16H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M4 17h16"/><circle cx="12" cy="9" r="2"/><path d="M8.5 14c.3-1.7 1.5-2.5 3.5-2.5s3.2.8 3.5 2.5"/></>,
    support: <><path d="M3 13v-2a9 9 0 0 1 18 0v2M3 13a2 2 0 0 1 2-2h1a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm13 0a2 2 0 0 1 2-2h1a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2ZM19 18c0 2-2 3-5 3h-2"/></>,
    logout: <><path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5"/><path d="M14 8l4 4-4 4m4-4H8"/></>,
    location: <><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></>,
    install: <><rect x="5" y="2" width="14" height="20" rx="3"/><path d="M12 6v9m-4-4 4 4 4-4M10 19h4"/></>,
  };
  return <svg className="more-row-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind] ?? paths.phone}</svg>;
}

const APPEARANCE_OPTIONS: AppearanceMode[] = ['system', 'light', 'dark'];

export function ProfilePage() {
  const navigate = useNavigate();
  const { accessToken, signOut } = useSession();
  const { mode, scheme, setMode } = useAppearance();
  const remembered = readStoredProfile();
  const [account, setAccount] = useState<CustomerAccount | null>(remembered?.account ?? null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(remembered?.photoUrl ?? null);
  const [error, setError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(remembered == null);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'removing'>('idle');
  const [progress, setProgress] = useState(0);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const removeMotion = usePresence(removeOpen, DIALOG_CLOSE_MS);
  const logoutMotion = usePresence(logoutOpen, DIALOG_CLOSE_MS);
  const appearanceMotion = usePresence(appearanceOpen, DIALOG_CLOSE_MS);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const photoRequest = useRef(0);
  const logoutRequest = useRef(false);
  const screenRef = useContainedScroll<HTMLElement>();

  useEffect(() => {
    const screen = new RecoverableRead();
    let active = true;

    async function load(reason: ReadReason) {
      const started = screen.start(reason);
      if (!started) return;
      let followUp: ReadFollowUp = 'idle';
      const settle = (result: 'ok' | 'error' | 'discarded') => {
        followUp = screen.finish(started.flight, result);
      };
      if (!readStoredProfile()) setIsLoading(true);
      setError(null);
      try {
        const token = await accessToken();
        if (!active || started.signal.aborted) {
          settle('discarded');
          return;
        }
        if (!token) {
          settle('discarded');
          if (logoutRequest.current) return;
          rememberReturnPath('/more');
          navigate('/sign-in', { replace: true, state: { from: '/more' } });
          return;
        }
        const next = await loadSessionAccount(token, started.signal, reason);
        if (!active || started.signal.aborted) {
          settle('discarded');
          return;
        }
        const painted = storeProfileAccount(next);
        setAccount(next);
        setPhotoUrl(painted.photoUrl);
        setIsLoading(false);
        if (!painted.fetchPhoto) {
          settle('ok');
          return;
        }
        const request = ++photoRequest.current;
        const url = await photoObjectUrl(token, started.signal);
        if (request !== photoRequest.current) {
          if (url) URL.revokeObjectURL(url);
          settle('discarded');
          return;
        }
        storeProfilePhoto(next.id, url);
        if (active) setPhotoUrl(url);
        settle('ok');
      } catch (caught) {
        if (!active || isDiscardedRequest(caught)) {
          settle('discarded');
          return;
        }
        if (isSessionRejection(caught)) {
          settle('discarded');
          if (logoutRequest.current) return;
          rememberReturnPath('/more');
          const signedOut = await signOut();
          if (!signedOut) return;
          navigate('/sign-in', {
            replace: true,
            state: isReplacementSignOut(caught) ? { from: '/more' } : { from: '/more', notice: 'Your session ended. Sign in again.' },
          });
          return;
        }
        settle('error');
        if (!readStoredProfile()) {
          setError(caught instanceof Error ? caught.message : 'Could not load your account.');
        }
      } finally {
        if (active) setIsLoading(false);
        if (deferredRecovery(followUp, active, navigator.onLine)) void load('recovery');
      }
    }

    void load('mount');
    const onOnline = () => { void load('recovery'); };
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      screen.cancel();
      window.removeEventListener('online', onOnline);
    };
  }, [accessToken, navigate, signOut]);

  useEffect(() => {
    if (!logoutOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !logoutRequest.current) setLogoutOpen(false);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [logoutOpen]);

  function dismissLogout() {
    if (logoutRequest.current) return;
    setLogoutOpen(false);
  }

  async function handleSignOut() {
    if (logoutRequest.current) return;
    logoutRequest.current = true;
    setIsSigningOut(true);
    holdCustomerLogout(true);
    const destination = profileSignOutRequest();
    const signedOut = await signOut();
    if (!signedOut) {
      holdCustomerLogout(false);
      logoutRequest.current = false;
      setIsSigningOut(false);
      return;
    }
    beginPageTransition(() => {
      navigate(destination.path, { replace: destination.replace, state: { leftAccount: destination.leftAccount } });
    }, destination.path);
  }

  async function changePhoto(file: File | undefined) {
    const issue = customerPhotoFileIssue(file?.size);
    if (!file || issue) {
      setPhotoError(issue ?? 'Choose a profile photo');
      return;
    }
    photoRequest.current += 1;
    setPhase('uploading');
    setProgress(0);
    setPhotoError(null);
    const preview = URL.createObjectURL(file);
    setPhotoUrl(preview);
    try {
      const token = await accessToken();
      if (!token) throw new Error('Could not update the photo.');
      await uploadProfilePhoto(token, file, setProgress);
      let stored: Blob | null = null;
      try {
        stored = await loadProfilePhoto(token);
      } catch (error) {
        if (isSessionRejection(error)) throw error;
        console.warn('Profile photo could not be loaded', error);
      }
      URL.revokeObjectURL(preview);
      const nextUrl = stored ? URL.createObjectURL(stored) : null;
      storeProfilePhoto(account?.id ?? null, nextUrl);
      setPhotoUrl(nextUrl);
      setAccount((current) => current ? { ...current, hasProfilePhoto: nextUrl != null } : current);
    } catch (caught) {
      URL.revokeObjectURL(preview);
      setPhotoUrl(readStoredProfile()?.photoUrl ?? null);
      setPhotoError(caught instanceof Error ? caught.message : 'Could not update the photo.');
    } finally {
      setPhase('idle');
    }
  }

  async function removePhoto() {
    photoRequest.current += 1;
    setRemoveOpen(false);
    setPhase('removing');
    setPhotoError(null);
    try {
      const token = await accessToken();
      if (!token) throw new Error('Could not update the photo.');
      await deleteProfilePhoto(token);
      clearStoredProfilePhoto(account?.id ?? null);
      setPhotoUrl(null);
      setAccount((current) => current ? { ...current, hasProfilePhoto: false } : current);
    } catch (caught) {
      setPhotoError(caught instanceof Error ? caught.message : 'Could not update the photo.');
    } finally {
      setPhase('idle');
    }
  }

  const rows = account ? profileRows({ ...account, appearance: appearanceLabel(mode) }) : [];
  const contactRows = rows.filter((row) => row.action !== 'appearance');
  const appearanceRows = rows.filter((row) => row.action === 'appearance');
  const colors = account ? customerAvatarColors(account.id) : null;

  return (
    <main id="main" ref={screenRef} className="profile-screen">
      <div className={`profile-wash ${scheme === 'dark' ? 'is-dark' : ''}`} aria-hidden="true" />
      <div className="profile-sheet">
        {isLoading && !account ? (
          <div className="profile-loading">
            <TopSpinner active label="Loading profile" />
            <p aria-hidden="true">Loading profile</p>
          </div>
        ) : (
          <TopSpinner active={isLoading} label="Loading your profile" />
        )}
        {account ? (
          <>
            <div className="profile-identity">
              {phase === 'uploading' ? <p className="profile-photo-status">Uploading {progress}%</p> : null}
              <h1>{account.name}</h1>
            </div>
            <div className="profile-avatar-slot">
              <button type="button" className={phase === 'removing' ? 'profile-avatar is-removing' : 'profile-avatar'} aria-label="Change profile photo" disabled={phase !== 'idle'} onClick={() => fileInput.current?.click()}>
                {photoUrl ? <img src={photoUrl} alt="" onError={() => { console.warn('Profile photo could not be loaded'); storeProfilePhoto(account.id, null); setPhotoUrl(null); }} /> : <span style={{ background: colors?.backgroundColor, color: colors?.color }}>{profileAvatarMark(account) ?? <ProfileUserIcon />}</span>}
                {phase === 'removing' ? <span className="profile-avatar-spinner"><ButtonSpinner /></span> : null}
              </button>
              {phase === 'removing' || (phase === 'idle' && (account.hasProfilePhoto || photoUrl)) ? (
                <button type="button" className="profile-remove" aria-label="Remove photo" disabled={phase !== 'idle'} onClick={() => setRemoveOpen(true)}>
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                    <path fill="currentColor" d="M9 3h6v1h5v2h-1v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6H4V4h5V3Zm-2 3v13h10V6H7Zm2 2h2v9H9V8Zm4 0h2v9h-2V8Z" />
                  </svg>
                </button>
              ) : null}
              <input ref={fileInput} className="profile-file" type="file" accept="image/jpeg,image/png,image/webp" disabled={phase !== 'idle'} onChange={(event) => { void changePhoto(event.target.files?.[0]); event.target.value = ''; }} />
            </div>
            <div className="profile-settings">
              {contactRows.map((row) => (
                <div key={row.label}>
                  {row.action === 'appearance' ? (
                    <button type="button" className="profile-row" onClick={() => setAppearanceOpen(true)}>
                      <MoreRowIcon kind="appearance" /><span><small>{row.label}</small><strong>{row.value}</strong></span>
                      <span aria-hidden="true" className="profile-chevron">
                        <ChevronIcon direction="up" />
                      </span>
                    </button>
                  ) : (
                    <div className="profile-row">
                      <MoreRowIcon kind="phone" /><span><small>{row.label}</small><strong>{row.value}</strong></span>
                    </div>
                  )}
                </div>
              ))}
              <Link className="profile-row profile-addresses" to="/addresses"><MoreRowIcon kind="address" /><span><strong>Address Book</strong></span><span aria-hidden="true" className="more-address-chevron"><ChevronIcon direction="right" /></span></Link>
              {appearanceRows.map((row) => (
                <div key={row.label}>
                      <button type="button" className="profile-row" onClick={() => setAppearanceOpen(true)}>
                    <MoreRowIcon kind="appearance" /><span><small>{row.label}</small><strong>{row.value}</strong></span>
                    <span aria-hidden="true" className="profile-chevron"><ChevronIcon direction="up" /></span>
                  </button>
                </div>
              ))}
              <NotificationsRow />
              <EnableLocationRow />
              <InstallAppRow />
              <Link className="profile-row profile-addresses" to="/help-support"><MoreRowIcon kind="support" /><span><strong>Help &amp; Support</strong></span><span aria-hidden="true" className="more-address-chevron"><ChevronIcon direction="right" /></span></Link>
            </div>
          </>
        ) : isLoading ? null : <><h1>More</h1><div className="profile-settings"><NotificationsRow /><EnableLocationRow /><InstallAppRow /><Link className="profile-row profile-addresses" to="/help-support"><MoreRowIcon kind="support" /><span><strong>Help &amp; Support</strong></span><span aria-hidden="true" className="more-address-chevron"><ChevronIcon direction="right" /></span></Link></div></>}
        <div className="message-with-action profile-actions">
        {error ? <ErrorMessage>{error}</ErrorMessage> : null}
        {photoError ? <ErrorMessage>{photoError}</ErrorMessage> : null}
        <Button type="button" variant="destructive" className="profile-logout" disabled={isSigningOut} onClick={() => setLogoutOpen(true)}>
          <MoreRowIcon kind="logout" />Log out
        </Button>
        </div>
      </div>
      {logoutMotion.mounted ? (
        <div className={motionClass('confirm-dialog-backdrop', 'dialog', logoutMotion.visible)} onClick={dismissLogout}>
          <div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="logout-title" aria-describedby="logout-copy" onClick={(event) => event.stopPropagation()}>
            <h2 id="logout-title">Log out?</h2>
            <p id="logout-copy">Are you sure you want to log out of your account?</p>
            <div className="confirm-dialog-actions">
              <button type="button" className="confirm-keep confirm-dismiss" disabled={isSigningOut} onClick={dismissLogout}>Cancel</button>
              <button type="button" className="confirm-cancel" disabled={isSigningOut} onClick={() => { void handleSignOut(); }}>
                {isSigningOut ? <><ButtonSpinner />{pageActionFeedback('signOut', true)?.label}</> : 'Log out'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {removeMotion.mounted ? (
        <div className={motionClass('confirm-dialog-backdrop', 'dialog', removeMotion.visible)} onClick={() => setRemoveOpen(false)}>
          <div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="remove-photo-title" aria-describedby="remove-photo-copy" onClick={(event) => event.stopPropagation()}>
            <h2 id="remove-photo-title">Remove profile photo?</h2>
            <p id="remove-photo-copy">Your initials will be shown instead.</p>
            <div className="confirm-dialog-actions">
              <button type="button" className="confirm-keep confirm-dismiss" onClick={() => setRemoveOpen(false)}>Keep photo</button>
              <button type="button" className="confirm-cancel" onClick={() => { void removePhoto(); }}>Remove photo</button>
            </div>
          </div>
        </div>
      ) : null}
      {appearanceMotion.mounted ? (
        <div className={motionClass('profile-sheet-backdrop', 'sheet', appearanceMotion.visible)} onClick={() => setAppearanceOpen(false)}>
          <div className="profile-appearance" role="dialog" aria-modal="true" aria-label="Appearance" onClick={(event) => event.stopPropagation()}>
            <h2>Appearance</h2>
            <div role="radiogroup">
              {APPEARANCE_OPTIONS.map((option) => {
                const selected = option === mode;
                return (
                  <button key={option} type="button" role="radio" aria-checked={selected} className={selected ? 'is-selected' : undefined} onClick={() => { setMode(option); setAppearanceOpen(false); }}>
                    <span>{appearanceLabel(option)}</span>
                    <span className="profile-radio" aria-hidden="true">
                      {selected ? (
                        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                          <path d="M5 12.5 9.2 17 19 7" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

function EnableLocationRow() {
  const supported = typeof navigator !== 'undefined' && !!navigator.geolocation;
  const access = useSyncExternalStore(subscribeLocationAccess, readLocationAccess);
  const [permission, setPermission] = useState<GeolocationPermission | null>(null);
  const [busy, setBusy] = useState(false);
  const [guide, setGuide] = useState<LocationRecoveryGuide | null>(null);
  const [error, setError] = useState(false);
  const active = useRef(false);
  const inFlight = useRef(false);
  const recoverOnReturn = useRef(false);
  const leftForSettings = useRef(false);
  const visible = supported && moreLocationRowVisible(permission, access);
  const guideMotion = usePresence(visible && guide !== null, DIALOG_CLOSE_MS);

  useEffect(() => {
    if (!supported) return undefined;
    active.current = true;
    const stop = observeGeolocationPermission(navigator.permissions, (next) => {
      setPermission(next);
      if (!moreLocationRowVisible(next, readLocationAccess())) {
        recoverOnReturn.current = false;
        leftForSettings.current = false;
        setGuide(null);
        setError(false);
        return;
      }
      // Only verify a known device-level block when returning from deliberate recovery.
      // Visiting More by itself must never request location.
      if (next !== 'granted' || !recoverOnReturn.current || !leftForSettings.current || inFlight.current) return;
      recoverOnReturn.current = false;
      leftForSettings.current = false;
      inFlight.current = true;
      setBusy(true);
      void requestHomeLocation('retry', async () => next, () => readBrowserLocation(0)).then((result) => {
        if (!active.current) return;
        if (result.status === 'ready') {
          recoverOnReturn.current = false;
          setGuide(null);
          setError(false);
        }
      }).catch(() => { /* Keep recovery available if the browser cannot check. */ }).finally(() => {
        inFlight.current = false;
        if (active.current) setBusy(false);
      });
    }, (refresh) => {
      const onLeave = () => {
        if (recoverOnReturn.current) leftForSettings.current = true;
      };
      const onVisible = () => {
        if (document.visibilityState === 'visible') refresh();
        else onLeave();
      };
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('focus', onVisible);
      window.addEventListener('blur', onLeave);
      return () => {
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('focus', onVisible);
        window.removeEventListener('blur', onLeave);
      };
    });
    return () => {
      active.current = false;
      stop();
    };
  }, [supported]);

  async function enable() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(false);
    setGuide(null);
    recoverOnReturn.current = false;
    leftForSettings.current = false;
    try {
      const before = await readGeolocationPermission(navigator.permissions);
      const result = await requestHomeLocation('retry', async () => before, () => readBrowserLocation(0));
      const after = await readGeolocationPermission(navigator.permissions);
      if (!active.current) return;
      // A successful fix counts as enabled even on browsers that cannot query permissions.
      setPermission(result.status === 'ready' ? 'granted' : after);
      const recovery = moreLocationRecoveryGuide(before, result.status);
      recoverOnReturn.current = recovery !== null;
      setGuide(recovery);
      setError(result.status === 'position-unavailable' && moreLocationRowVisible(after, readLocationAccess()));
    } catch {
      if (active.current) setError(true);
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(false);
    }
  }

  return (
    <>
      {visible ? (
        <button type="button" className="profile-row profile-addresses" disabled={busy} aria-busy={busy} onClick={() => { void enable(); }}>
          <MoreRowIcon kind="location" /><span><strong>Enable location</strong></span>
          <span aria-hidden="true" className="more-address-chevron">{busy ? <ButtonSpinner /> : <ChevronIcon direction="right" />}</span>
        </button>
      ) : null}
      {visible && error ? <p className="notification-toggle-error" role="alert">Could not get your location. Try again.</p> : null}
      {guideMotion.mounted ? (
        <div className={motionClass('profile-sheet-backdrop', 'sheet', guideMotion.visible)} onClick={() => setGuide(null)}>
          <div className="profile-appearance profile-guide" role="dialog" aria-modal="true" aria-labelledby="location-guide-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="location-guide-title">Enable location</h2>
            <ol className="profile-guide-steps">
              {guide === 'permissions' ? (
                <li>Allow location for Riders in your browser’s site settings, and allow your browser to use location in your phone settings.</li>
              ) : null}
              <li>Turn on location in your phone settings.</li>
              <li>Return to Riders.</li>
            </ol>
            <Button type="button" onClick={() => setGuide(null)}>Got it</Button>
          </div>
        </div>
      ) : null}
    </>
  );
}

function InstallAppRow() {
  const available = useInstallPromptAvailable();
  const iosDevice = useIosInstallDevice();
  const [guideOpen, setGuideOpen] = useState(false);
  const guideMotion = usePresence(guideOpen, DIALOG_CLOSE_MS);
  if (!available) return null;
  function closeGuide() {
    completeIosInstallGuide();
    setGuideOpen(false);
  }
  return (
    <>
      <button type="button" className="profile-row" onClick={() => {
        if (installSelection(iosDevice) === 'guide') setGuideOpen(true);
        else void requestAppInstall();
      }}>
        <MoreRowIcon kind="install" /><span><strong>Install app</strong></span>
      </button>
      {guideMotion.mounted ? (
        <div className={motionClass('profile-sheet-backdrop', 'sheet', guideMotion.visible)} onClick={closeGuide}>
          <div className="profile-appearance install-guide" role="dialog" aria-modal="true" aria-labelledby="install-guide-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="install-guide-title">{IOS_INSTALL_TITLE}</h2>
            <ol className="install-guide-steps">
              {IOS_INSTALL_STEPS.map((step) => <li key={step}>{step}</li>)}
            </ol>
            <Button type="button" onClick={closeGuide}>{IOS_INSTALL_DISMISS}</Button>
          </div>
        </div>
      ) : null}
    </>
  );
}

function NotificationsRow() {
  const { session, accessToken } = useSession();
  const accountId = notificationAccountIdFromAccessToken(session?.accessToken ?? null);
  const [permission, setPermission] = useState(readCustomerPushPermission);
  const [preferenceTick, setPreferenceTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<Promise<unknown> | null>(null);
  useEffect(() => subscribeCustomerPushPermission(setPermission), []);
  useEffect(() => subscribePushPreference(() => setPreferenceTick((value) => value + 1)), []);
  const available = notificationSettingsAction({
    configured: firebasePushConfigured(),
    permission,
  }) !== 'unavailable';
  if (!available || !accountId) return null;
  const disabled = preferenceTick >= 0 && pushNotificationsDisabled(localStorage, accountId);
  const on = permission === 'granted' && !disabled;
  const blocked = permission === 'denied';
  const label = blocked ? 'Blocked in browser settings' : on ? 'On' : 'Off';
  const control = (
    <>
      <NotificationBell off={!on} />
      <span><small>Notifications</small><strong>{label}</strong></span>
      <span className={on ? 'notification-switch is-on' : 'notification-switch'} aria-hidden="true"><span /></span>
    </>
  );
  return (
    <>
      {blocked ? (
        <div className="profile-row">{control}</div>
      ) : (
        <button
          type="button"
          className="profile-row"
          aria-pressed={on}
          onClick={() => {
            const pending = setCustomerNotificationsEnabled({
              target: on ? 'off' : 'on',
              accountId,
              accessToken,
            });
            latest.current = pending;
            setError(null);
            void pending.then((result) => {
              if (latest.current !== pending) return;
              setPermission(readCustomerPushPermission());
              setError(result === 'failed' ? 'Could not update notifications. Try again.' : null);
            });
          }}
        >
          {control}
        </button>
      )}
      {error ? <p className="notification-toggle-error" role="alert">{error}</p> : null}
    </>
  );
}

function NotificationBell({ off }: { off: boolean }) {
  return (
    <svg className="more-row-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 9a6 6 0 1 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9" />
      <path d="M10 21a2 2 0 0 0 4 0" />
      {off ? <path d="M4.5 4.5 19.5 19.5" /> : null}
    </svg>
  );
}

function ProfileUserIcon() {
  return (
    <svg viewBox="0 0 24 24" width="36" height="36" aria-hidden="true">
      <circle cx="12" cy="8.5" r="3.2" fill="currentColor" />
      <path fill="currentColor" d="M5.5 18.5c.7-3 2.9-4.5 6.5-4.5s5.8 1.5 6.5 4.5H5.5Z" />
    </svg>
  );
}

async function photoObjectUrl(token: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const blob = await loadProfilePhoto(token, signal);
    return blob ? URL.createObjectURL(blob) : null;
  } catch (error) {
    if (isDiscardedRequest(error)) throw error;
    if (error instanceof ApiError && error.status === 404) return null;
    if (isSessionRejection(error)) throw error;
    console.warn('Profile photo could not be loaded', error);
    return null;
  }
}
