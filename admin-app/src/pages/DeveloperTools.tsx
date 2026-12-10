import { useEffect, useState } from 'react';
import { DetailField, DetailFields } from '../DetailFields';
import { adminApi } from '../lib/client';

type DeveloperToolsAccess = {
  environment: 'development' | 'production';
  backendUrl: string;
  customerPwaUrl: string;
  otherAdminUrl: string;
};

export function useDeveloperToolsAccess(): DeveloperToolsAccess | null {
  const [access, setAccess] = useState<DeveloperToolsAccess | null>(null);

  useEffect(() => {
    let active = true;
    void adminApi.request<DeveloperToolsAccess | null>('/admin/developer-tools').then((result) => {
      if (active && (result?.environment === 'development' || result?.environment === 'production')) {
        setAccess(result);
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
