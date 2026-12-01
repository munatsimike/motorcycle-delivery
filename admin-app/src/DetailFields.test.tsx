// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DetailField, DetailFields } from './DetailFields';

afterEach(cleanup);

describe('DetailFields', () => {
  it('renders adjacent semantic labels and values, including rich and negative values', () => {
    const { container } = render(
      <DetailFields>
        <DetailField label="Balance" valueClassName="error">USD -0.40</DetailField>
        <DetailField label="Status"><span className="pill good">Active</span></DetailField>
        {false ? <DetailField label="Optional">Hidden</DetailField> : null}
        <DetailField label="Reference">—</DetailField>
      </DetailFields>,
    );
    expect(container.querySelector('dl.detail-fields')?.children.length).toBe(6);
    expect(screen.getByText('Balance', { selector: 'dt' }).nextElementSibling?.textContent).toBe('USD -0.40');
    expect(screen.getByText('USD -0.40').classList.contains('error')).toBe(true);
    expect(screen.getByText('Status', { selector: 'dt' }).nextElementSibling?.querySelector('.pill')?.textContent).toBe('Active');
    expect(screen.queryByText('Optional')).toBeNull();
    expect(screen.getByText('Reference', { selector: 'dt' }).nextElementSibling?.textContent).toBe('—');
  });
});
