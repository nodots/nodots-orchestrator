import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import ActionResult from '../src/components/actions/ActionResult.jsx';

afterEach(cleanup);

test('a report with refusals shows each one, with the exit code', () => {
  render(<ActionResult result={{ exit: 1, report: { issue: 872, refusals: ['/srv/wt has 1 commit(s) origin/feat/x lacks; push or drop them first'] }, stdoutTail: '{}', stderrTail: '' }} />);
  expect(screen.getByText('Exit code 1')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toBe('Refused, nothing written: /srv/wt has 1 commit(s) origin/feat/x lacks; push or drop them first');
});

test('a report with no refusals shows no alert', () => {
  render(<ActionResult result={{ exit: 0, report: { refusals: [] }, stdoutTail: '', stderrTail: '' }} />);
  expect(screen.queryByRole('alert')).toBeNull();
});
