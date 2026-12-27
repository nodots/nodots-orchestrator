import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Trust from '../src/views/Trust.jsx';
import Alarms from '../src/views/Alarms.jsx';

// G0.7: the Trust page over G0.4's routes (src/ui/routes/trust.js), and the
// Fix link a launch-trust alarm's detail has to it in the Alarms view.

const TOKEN = 'a'.repeat(64);
const FILE = '/home/op/.claude.json';
const API_KEY = '/srv/clones/api';
const WEB_KEY = '/srv/clones/web';

// GET /api/fleets/:id/trust, in the shape the route answers.
const untrusted = {
  file: FILE,
  targets: [
    { repo: 'acme/api', localPath: '/srv/clones/api', key: API_KEY, trusted: false, error: null, packages: [15, 99] },
    { repo: 'acme/web', localPath: '/srv/clones/web', key: WEB_KEY, trusted: true, error: null, packages: [] },
  ],
};
const accepted = { file: FILE, targets: [{ ...untrusted.targets[0], trusted: true, packages: [15, 99] }, untrusted.targets[1]] };
const packages = { packages: [{ id: 'P1.5', issue: 15 }] };

const json = (status, body) => new Response(JSON.stringify(body), { status });
let trust;
let postStatus;
let calls;
beforeEach(() => {
  sessionStorage.setItem('fleet-ui.token', TOKEN);
  trust = untrusted;
  postStatus = 200;
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (path, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, path, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    if (method === 'GET' && path === '/api/fleets/fleet/trust') {
      return trust instanceof Error ? json(500, { error: trust.message }) : json(200, trust);
    }
    if (method === 'POST' && path === '/api/fleets/fleet/actions/trust') {
      if (postStatus !== 200) return json(postStatus, { error: `${FILE} does not parse as JSON, so it is not written` });
      trust = accepted;
      return json(200, accepted);
    }
    return json(404, { error: 'not found' });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const view = () => render(<Trust fleet={{ id: 'fleet' }} packages={packages} />);
const rowOf = repo => within(screen.getByRole('table', { name: 'Targets' })).getAllByRole('row').find(r => r.getAttribute('data-repo') === repo);
const posts = () => calls.filter(c => c.method === 'POST');
const reads = () => calls.filter(c => c.method === 'GET' && c.path === '/api/fleets/fleet/trust');

async function openDialog() {
  view();
  await screen.findByRole('table', { name: 'Targets' });
  fireEvent.click(screen.getByRole('button', { name: 'Accept trust for acme/api' }));
  return screen.findByRole('dialog', { name: 'Accept trust for acme/api?' });
}

test('each target: repo, key, trusted or not, the packages held; an untrusted one has the button', async () => {
  view();
  expect(await screen.findByRole('heading', { name: 'Trust', level: 2 })).toBeTruthy();
  await screen.findByRole('table', { name: 'Targets' });
  const api = rowOf('acme/api');
  expect(api.getAttribute('data-trusted')).toBe('false');
  expect(api.textContent).toContain('acme/api');
  expect(api.textContent).toContain(API_KEY);
  expect(api.textContent).toContain('Not trusted');
  // A held package the fleet's packages name, and one they do not.
  expect(api.textContent).toContain('P1.5 (#15)');
  expect(api.textContent).toContain('#99');
  expect(within(api).getByRole('button', { name: 'Accept trust for acme/api' })).toBeTruthy();

  const web = rowOf('acme/web');
  expect(web.getAttribute('data-trusted')).toBe('true');
  expect(web.textContent).toContain(WEB_KEY);
  expect(web.textContent).toContain('Trusted');
  expect(web.textContent).not.toContain('Not trusted');
  expect(within(web).queryByRole('button')).toBeNull();
  // The file trust is recorded in.
  expect(document.body.textContent).toContain(FILE);
});

test('the dialog names the path, the file and the key it sets, and says what workers then use', async () => {
  const dialog = await openDialog();
  expect(dialog.textContent).toContain(API_KEY);
  expect(dialog.textContent).toContain(FILE);
  expect(dialog.textContent).toContain(`projects[${JSON.stringify(API_KEY)}].hasTrustDialogAccepted`);
  expect(dialog.textContent).toContain('permissions.allow');
  // Opening the dialog posts nothing.
  expect(posts()).toEqual([]);
});

test('confirm posts the key, and the list is read again', async () => {
  const dialog = await openDialog();
  expect(reads()).toHaveLength(1);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Accept trust' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(posts()).toEqual([{ method: 'POST', path: '/api/fleets/fleet/actions/trust', body: { key: API_KEY } }]);
  await waitFor(() => expect(rowOf('acme/api').getAttribute('data-trusted')).toBe('true'));
  expect(reads()).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Accept trust for acme/api' })).toBeNull();
});

test('cancel posts nothing and leaves the target untrusted', async () => {
  const dialog = await openDialog();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(posts()).toEqual([]);
  expect(reads()).toHaveLength(1);
  expect(rowOf('acme/api').getAttribute('data-trusted')).toBe('false');
  expect(screen.getByRole('button', { name: 'Accept trust for acme/api' })).toBeTruthy();
});

test('a refused write shows its error in the dialog, which stays open', async () => {
  postStatus = 409;
  const dialog = await openDialog();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Accept trust' }));
  expect((await within(dialog).findByRole('alert')).textContent).toContain('does not parse as JSON');
  expect(screen.getByRole('dialog', { name: 'Accept trust for acme/api?' })).toBeTruthy();
  // The table is behind the open dialog, hidden from roles: read the row itself.
  expect(document.querySelector('tr[data-repo="acme/api"]').getAttribute('data-trusted')).toBe('false');
  expect(reads()).toHaveLength(1);
});

test('a target whose trust file cannot be read shows the error', async () => {
  trust = { file: FILE, targets: [{ ...untrusted.targets[0], error: `cannot read ${FILE}: ENOENT` }] };
  view();
  await screen.findByRole('table', { name: 'Targets' });
  expect(rowOf('acme/api').textContent).toContain(`cannot read ${FILE}: ENOENT`);
});

test('a failed read shows its error', async () => {
  trust = new Error('fleet state is not readable');
  view();
  expect((await screen.findByRole('alert')).textContent).toContain('fleet state is not readable');
});

test('a peer has no clone here: a note, and nothing is read', async () => {
  render(<Trust fleet={{ id: 'fleet', peer: true }} packages={packages} />);
  expect(await screen.findByRole('heading', { name: 'Trust', level: 2 })).toBeTruthy();
  expect(document.body.textContent).toContain('not on this machine');
  expect(calls).toEqual([]);
});

// The Alarms view's detail panel.
const alarms = {
  newest: 'C2',
  open: [
    { code: 'launch-trust', issue: 15, firstSeen: 'C1', lastSeen: 'C2', detail: '/srv/clones/api is not a trusted workspace' },
    { code: 'unlaunchable', issue: 18, firstSeen: 'C2', lastSeen: 'C2', detail: 'SCOPE.json block is not valid JSON' },
  ],
  resolved: [
    { code: 'launch-trust', issue: 16, firstSeen: 'C1', lastSeen: 'C1', detail: '/srv/clones/web is not a trusted workspace' },
  ],
};
function alarmsView(fleet = { id: 'fleet' }) {
  vi.stubGlobal('fetch', vi.fn(async (path) => {
    const m = /^\/api\/fleets\/[^/]+\/(alarms|cycles|sessions)$/.exec(path);
    if (m) return json(200, { alarms, cycles: { cycles: [] }, sessions: { streak: 0, latched: null, sessions: [], dispatches: {} } }[m[1]]);
    return json(404, { error: 'not found' });
  }));
  return render(<Alarms fleet={fleet} packages={packages} />);
}
const params = () => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)));

test('Alarms: an open launch-trust alarm\'s detail has a Fix link to the Trust page of its fleet', async () => {
  window.history.replaceState(null, '', '#view=alarms&nav=rail');
  alarmsView({ id: 'fleet one' });
  await screen.findByRole('table', { name: 'Alarms' });
  fireEvent.click(screen.getByRole('button', { name: 'launch-trust #15' }));
  const link = within(screen.getByRole('region', { name: 'Alarm detail' })).getByRole('link', { name: 'Fix: accept workspace trust' });
  // The href opens the same place in a new tab; the other parameters are kept.
  expect(Object.fromEntries(new URLSearchParams(link.getAttribute('href').slice(1)))).toEqual({ view: 'trust', fleet: 'fleet one', nav: 'rail' });
  fireEvent.click(link);
  expect(params()).toEqual({ view: 'trust', fleet: 'fleet one', nav: 'rail' });
});

test('Alarms: no Fix link on another code, on a resolved launch-trust, or on a read-only fleet', async () => {
  alarmsView();
  await screen.findByRole('table', { name: 'Alarms' });
  fireEvent.click(screen.getByRole('button', { name: 'unlaunchable #18' }));
  expect(screen.getByRole('region', { name: 'Alarm detail' }).textContent).toContain('SCOPE.json block is not valid JSON');
  expect(screen.queryByRole('link', { name: /Fix/ })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Resolved (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'launch-trust #16' }));
  expect(screen.getByRole('region', { name: 'Alarm detail' }).textContent).toContain('/srv/clones/web');
  expect(screen.queryByRole('link', { name: /Fix/ })).toBeNull();
  cleanup();

  // A drop fleet is a peer's snapshot: its clones are not on this machine.
  alarmsView({ id: 'fleet', peer: true, drop: true });
  await screen.findByRole('table', { name: 'Alarms' });
  fireEvent.click(screen.getByRole('button', { name: 'launch-trust #15' }));
  expect(screen.getByRole('region', { name: 'Alarm detail' }).textContent).toContain('/srv/clones/api');
  expect(screen.queryByRole('link', { name: /Fix/ })).toBeNull();
});
