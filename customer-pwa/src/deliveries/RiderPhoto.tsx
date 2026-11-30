import { useEffect, useRef, useState } from 'react';
import { isDiscardedRequest } from '../api/client.ts';
import { loadAuthenticatedImage } from '../account/profileApi.ts';
import { customerAccountId } from '../privacy/privateCache.ts';
import { riderInitials, riderPhotoPresentation } from './tracking.ts';
import { riderPhotoResult } from './riderPhotoResult.ts';
import { PhotoViewer } from '../components/PhotoViewer';

type RiderPhotoProps = {
  name: string;
  hasProfilePhoto: boolean;
  path: string | null;
  accessToken: string | null;
  tile?: boolean;
};

export function RiderPhoto(props: RiderPhotoProps) {
  const accountId = customerAccountId(props.accessToken);
  // Keep the photo across token refreshes, never across account or photo-path changes.
  return <RiderPhotoContent key={JSON.stringify([accountId, props.path, props.hasProfilePhoto])} {...props} />;
}

function RiderPhotoContent({ name, hasProfilePhoto, path, accessToken, tile = false }: RiderPhotoProps) {
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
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
  const className = tile ? 'track-avatar offer-avatar' : 'track-avatar';
  const photoError = () => {
    console.warn('Profile photo could not be loaded');
    setViewerOpen(false);
    setFailed(true);
  };
  if (mode === 'photo' && photoUrl) {
    return (
      <>
        <button type="button" className={`${className} rider-photo-trigger`} aria-label={`Enlarge ${name} profile photo`} aria-haspopup="dialog" onClick={() => setViewerOpen(true)}>
          <img src={photoUrl} alt="" onError={photoError} />
        </button>
        {viewerOpen ? <PhotoViewer src={photoUrl} name={name} onClose={() => setViewerOpen(false)} onError={photoError} /> : null}
      </>
    );
  }
  return <span className={className} aria-label={`${name} initials`}>{riderInitials(name)}</span>;
}
