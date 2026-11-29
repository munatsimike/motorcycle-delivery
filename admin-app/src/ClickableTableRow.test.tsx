import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { ClickableTableRow } from './ui';

afterEach(cleanup);

function renderTable(to: string | undefined = '/riders/test') {
  const verify = vi.fn();
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<table><tbody>
          <ClickableTableRow to={to}>
            <td>Registration ABC</td>
            <td>{to ? <Link to={to}>Rider name</Link> : 'No rider'}</td>
            <td><button type="button" onClick={verify}>Verify</button></td>
          </ClickableTableRow>
          <ClickableTableRow><td>History record</td></ClickableTableRow>
        </tbody></table>} />
        <Route path="/riders/test" element={<p>Rider detail</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return verify;
}

describe('clickable table rows', () => {
  it('navigates from a non-link cell', () => {
    renderTable();
    fireEvent.click(screen.getByText('Registration ABC'));
    expect(screen.getByText('Rider detail')).toBeTruthy();
  });

  it('preserves the native detail link', () => {
    renderTable();
    const link = screen.getByRole('link', { name: 'Rider name' });
    expect(link.getAttribute('href')).toBe('/riders/test');
    fireEvent.click(link);
    expect(screen.getByText('Rider detail')).toBeTruthy();
  });

  it('keeps verification actions independent of row navigation', () => {
    const verify = renderTable();
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(verify).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Rider detail')).toBeNull();
  });

  it('does not navigate on a row without a destination', () => {
    renderTable();
    const record = screen.getByText('History record');
    expect(record.closest('tr')?.classList.contains('clickable-table-row')).toBe(false);
    fireEvent.click(record);
    expect(screen.queryByText('Rider detail')).toBeNull();
  });
});
