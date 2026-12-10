import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { Loading } from '../ui';
import { DetailField, DetailFields } from '../DetailFields';
import { adminApi } from '../lib/client';

type DeveloperToolsAccess = {
  environment: 'development' | 'production';
  backendUrl: string;
  customerPwaUrl: string;
  otherAdminUrl: string;
};

export function useDeveloperToolsAccess(): DeveloperToolsAccess | null | undefined {
  const [access, setAccess] = useState<DeveloperToolsAccess | null | undefined>(undefined);

  useEffect(() => {
    let active = true;
    void adminApi.request<DeveloperToolsAccess | null>('/admin/developer-tools').then((result) => {
      if (active && (result?.environment === 'development' || result?.environment === 'production')) {
        setAccess(result);
      } else if (active) {
        setAccess(null);
      }
    }).catch(() => {
      if (active) setAccess(null);
    });
    return () => { active = false; };
  }, []);

  return access;
}

export function DeveloperTools({ access }: { access: DeveloperToolsAccess }) {
  const isDevelopment = access.environment === 'development';

  return (
    <section className="panel stack" aria-labelledby="developer-tools-heading">
      <h2 id="developer-tools-heading">Developer Tools</h2>
      <DetailFields>
        <DetailField label="Connected environment">{isDevelopment ? 'Development' : 'Production'}</DetailField>
        <DetailField label="Connected backend">{access.backendUrl}</DetailField>
      </DetailFields>
      <div className="settings-editor-actions">
        <a className="button" href={access.otherAdminUrl} referrerPolicy="no-referrer">
          Open {isDevelopment ? 'Production' : 'Development'} Admin
        </a>
        <a className="button-secondary" href={access.customerPwaUrl} target="_blank" rel="noopener noreferrer">
          Open Customer PWA (new tab)
        </a>
      </div>
    </section>
  );
}

export function DeveloperToolsPage() {
  const access = useOutletContext<DeveloperToolsAccess | null | undefined>();
  if (access === undefined) return <Loading label="Checking Developer Tools access" />;
  if (!access) return <p>Developer Tools access is unavailable.</p>;
  return (
    <div className="stack settings-page">
      <header className="settings-heading">
        <p className="eyebrow">Platform</p>
        <h1>Developer Tools</h1>
        <p className="muted">Manage application environments.</p>
      </header>
      <DeveloperTools access={access} />
    </div>
  );
}
