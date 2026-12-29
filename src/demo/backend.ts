import { createClient, type Session } from '@supabase/supabase-js';
import { fromByteArray } from 'base64-js';
import { createCourses } from './courses';
import { createJobs } from './jobs';
import { createMessages } from './messages';
import { createProfiles, createState } from './profiles';
import type { DemoOp, DemoHandler } from './types';

const origin = 'https://students.invalid';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// This is the entire transport. Never forward an unrecognized operation,
// including Auth, Storage, Edge Functions, or a hosted project's URL.
function transport(handlers: DemoHandler[]): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    const path = /^\/rest\/v1\/(rpc\/)?([a-z0-9_]+)$/.exec(url.pathname);
    if (url.origin !== origin || !path) return json({ message: 'Unavailable in the demo' }, 403);
    const op: DemoOp = {
      name: path[2], rpc: !!path[1], method: init?.method ?? 'GET',
      query: url.searchParams, args: init?.body ? JSON.parse(String(init.body)) : {},
    };
    if (op.rpc && op.method === 'GET') url.searchParams.forEach((v, k) => { op.args[k] = v; });
    try {
      for (const handle of handlers) {
        const result = handle(op);
        if (result === undefined) continue;
        const single = new Headers(init?.headers).get('Accept')?.includes('application/vnd.pgrst.object');
        if (single && Array.isArray(result)) {
          if (result.length !== 1) return json({ code: 'PGRST116', details: 'The result contains ' + result.length + ' rows' }, 406);
          return json(result[0]);
        }
        return json(result);
      }
      return json({ message: 'Unavailable in the demo', code: '42501' }, 403);
    } catch (error) {
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'P0001';
      return json({ message: error instanceof Error ? error.message : 'Check the sample data', code }, 400);
    }
  };
}

export function createStudentDemo(now: () => number) {
  const state = createState(now);
  const fetch = transport([createProfiles(state), createMessages(state), createCourses(state), createJobs(state)]);
  const client = createClient(origin, 'offline', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch },
  });
  // The draft and form libraries check continuity by reading sub/session_id.
  // This deliberately invalid marker works only with the in-memory client.
  const identity = JSON.stringify({ sub: state.me, session_id: state.id() });
  const marker = fromByteArray(Uint8Array.from(identity.split('').map(c => c.charCodeAt(0))));
  const session: Session = {
    access_token: 'demo.' + marker + '.offline', refresh_token: '', token_type: 'bearer', expires_in: 86400,
    user: { id: state.me, email: 'alex@students.invalid', aud: 'demo', created_at: new Date(now()).toISOString(),
      app_metadata: {}, user_metadata: {} },
  };
  Object.assign(client.auth, {
    getSession: async () => ({ data: { session }, error: null }),
    getUser: async () => ({ data: { user: session.user }, error: null }),
  });
  // Simulate a friend verifying the sample invite, entirely within this wallet.
  function invite() {
    if (state.history.some(row => row.kind === 'referral_reward')) return false;
    state.balance += 50;
    state.history.unshift({ id: state.id(), kind: 'referral_reward', amount: 50,
      request_id: null, created_at: new Date(now()).toISOString() });
    return true;
  }
  return { session, client, invite };
}
