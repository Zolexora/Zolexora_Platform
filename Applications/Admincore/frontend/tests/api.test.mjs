import test, { beforeEach } from 'node:test';
import assert from 'node:assert';
import { SESSION_EXPIRED_EVENT } from '@zolexora/auth-client';
import { createConnection, deleteConnection, fetchAccounts, fetchDatabaseHealth, fetchEmailQuotas, fetchSystemHealth } from '../src/lib/api.ts';

let calls;
let events;
let nextResponse;

// Minimal browser event sink; session auth lives in the HttpOnly cookie.
beforeEach(() => {
  calls = [];
  events = [];
  nextResponse = { status: 200, body: {} };
  globalThis.window = {
    dispatchEvent: (e) => events.push(e.type),
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url, credentials: init.credentials, headers: init.headers });
    const { status, body } = nextResponse;
    if (status === 0) throw new TypeError('fetch failed');
    return { ok: status < 400, status, json: async () => body, text: async () => (body === undefined ? '' : JSON.stringify(body)) };
  };
});

test('calls the API on the same origin using credentials cookie and no Authorization header', async () => {
  nextResponse.body = { providers: [], timestamp: 't' };
  await fetchEmailQuotas();
  assert.strictEqual(calls[0].url, '/api/email/quotas');
  assert.strictEqual(calls[0].credentials, 'same-origin');
  assert.strictEqual(calls[0].headers.Authorization, undefined);
});

test('401 sends the user back to the login form', async () => {
  nextResponse = { status: 401, body: { detail: 'Invalid or expired session' } };
  await assert.rejects(fetchAccounts(), /Invalid or expired session/);
  assert.deepStrictEqual(events, [SESSION_EXPIRED_EVENT]);
});

test('403 does not sign the user out', async () => {
  nextResponse = { status: 403, body: {} };
  await assert.rejects(fetchAccounts(), /API error 403 on \/api\/accounts/);
  assert.deepStrictEqual(events, []);
});

test('backend offline: health helpers degrade instead of throwing', async () => {
  nextResponse = { status: 0 };
  const health = await fetchSystemHealth();
  assert.strictEqual(health.status, 'degraded');
  const db = await fetchDatabaseHealth();
  assert.strictEqual(db.overall_status, 'degraded');
  assert.deepStrictEqual(db.targets, {});
});

test('delete connection handles 204 No Content', async () => {
  nextResponse = { status: 204, body: undefined };
  assert.strictEqual(await deleteConnection('abc'), undefined);
  assert.strictEqual(calls[0].url, '/api/connections/abc');
});

test('backend error detail reaches the form', async () => {
  nextResponse = { status: 422, body: { detail: 'Missing: API key' } };
  await assert.rejects(createConnection({ provider: 'supabase', name: 'x', keys: {} }), /Missing: API key/);
});
