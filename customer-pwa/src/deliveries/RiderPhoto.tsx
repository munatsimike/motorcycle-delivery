import { useEffect, useRef, useState } from 'react';
import { isDiscardedRequest } from '../api/client.ts';
import { loadAuthenticatedImage } from '../account/profileApi.ts';
import { customerAccountId } from '../privacy/privateCache.ts';
import { riderInitials, riderPhotoPresentation } from './tracking.ts';
import { riderPhotoResult } from './riderPhotoResult.ts';

export function RiderPhoto({
  name,
  hasProfilePhoto,
  path,
  accessToken,
  tile = false,
}: {
  name: string;
  hasProfilePhoto: boolean;
  path: string | null;
  accessToken: string | null;
  tile?: boolean;
}) {
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const shown = useRef<string | null>(null);
  const request = useRef(0);
  const token = useRef(accessToken);
  token.current = accessToken;
  const accountId = customerAccountId(accessToken);
  useEffect(() => {
    setFailed(false);
    const access = token.current;
    if (!hasProfilePhoto || !path || !access || !accountId) {
      setPhotoUrl(null);
      return undefined;
    }
    const current = ++request.current;
    let active = true;
    let objectUrl = '';
    const controller = new AbortController();
    void loadAuthenticatedImage(path, access, controller.signal).then((blob) => {
      const url = blob ? URL.createObjectURL(blob) : null;
      const result = riderPhotoResult({ active, request: current, current: request.current, url });
      if (result.release) URL.revokeObjectURL(result.release);
      if (!result.show && !result.failed) return;
      objectUrl = result.show ?? '';
      shown.current = result.show;
      setPhotoUrl(result.show);
      setFailed(result.failed);
    }).catch((error: unknown) => {
      const result = riderPhotoResult({ active, request: current, current: request.current, url: null });
      if (!active || isDiscardedRequest(error) || !result.failed) return;
      console.warn('Profile photo could not be loaded', error);
      setPhotoUrl(null);
      setFailed(true);
    });
    return () => {
      active = false;
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        if (shown.current === objectUrl) shown.current = null;
      }
    };
  }, [accountId, hasProfilePhoto, path]);
  const mode = riderPhotoPresentation({ hasProfilePhoto, photoUrl, failed });
  return (
    <span className={tile ? 'track-avatar offer-avatar' : 'track-avatar'} aria-label={mode === 'photo' ? `${name} profile photo` : `${name} initials`}>
      {mode === 'photo' && photoUrl ? <img src={photoUrl} alt="" onError={() => { console.warn('Profile photo could not be loaded'); setFailed(true); }} /> : riderInitials(name)}
    </span>
  );
}
