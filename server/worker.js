/**
 * nona server (Cloudflare Worker). Holds the engine keys so visitors never see them.
 *
 * Secrets (Settings → Variables and Secrets, type "Secret"):
 *   GOOGLE_API_KEY   key for the Google engine
 *   CLAUDE_API_KEY   key for the Claude engine
 *   ACCESS_CODE      optional. If set, visitors must type it; if not, anyone on the site can use the keys
 * Optional: a KV namespace bound as USAGE, plus DAILY_LIMIT (requests per day, default 30).
 */
const ORIGINS = ['https://my-aorm-apps.marwanbarbood.com'];
const APPS_ORIGIN = 'https://my-aorm-dev.marwanbarbood.com'; // shows published apps, and may do nothing else
const ISSUER = 'https://open-goldfish-2410.clerk.accounts.dev'; // Clerk: who signs the session tokens
const GOOGLE_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.5-flash'];
const CLAUDE_MODELS = { pro: 'claude-haiku-5-5' }; // max is locked: add max: 'claude-sonnet-5-5' to open it
// Each account's allowance, counted here so it is the same on every device.
const DAY = { tokens: 50000, ms: 24 * 60 * 60 * 1000 };
const MONTH = { tokens: 260000, ms: 30 * 24 * 60 * 60 * 1000 };
const CHAT_COST = 250; // ordinary talk: half a percent of a day
const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const RESERVED = ['index', 'app', 's', 'sw', '404', 'style', 'manifest', 'server', 'icon', 'readme', 'nona', 'api', 'admin', 'login'];

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const path = new URL(request.url).pathname;
    const viewer = origin === APPS_ORIGIN && request.method === 'GET' && path.startsWith('/app/');
    const allowed = ORIGINS.includes(origin) || viewer;
    const cors = {
      'Access-Control-Allow-Origin': allowed ? origin : ORIGINS[0],
      'Access-Control-Allow-Headers': 'Content-Type, x-nona-code, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      Vary: 'Origin'
    };
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!allowed) return reply(403, { error: 'origin' });
    // Published apps are public: anyone with the link can open them.
    if (request.method === 'GET' && path.startsWith('/app/')) {
      const record = env.USAGE && (await env.USAGE.get('app:' + path.slice(5), 'json'));
      return record ? reply(200, { html: record.html, icon: record.icon || null, nobadge: !!record.nobadge }) : reply(404, { error: 'not_found' });
    }
    if (env.ACCESS_CODE && !(await same(request.headers.get('x-nona-code') || '', env.ACCESS_CODE))) return reply(401, { error: 'code' });

    if (request.method === 'GET' && path === '/status') return reply(200, { google: !!env.GOOGLE_API_KEY, claude: !!env.CLAUDE_API_KEY });
    // Everything below needs a signed-in account.
    const user = await signedIn(request, env);
    if (!user) return reply(401, { error: 'login' });
    // Accounts listed in the UNLIMITED_USERS variable have no limits.
    const free = String(env.UNLIMITED_USERS || '').split(/[\s,]+/).includes(user);
    if (request.method === 'GET' && path === '/quota') return reply(200, { quota: { ...view(await quotaOf(env, user)), unlimited: free } });
    if (request.method === 'POST' && path === '/sync') return sync(request, env, user, reply);
    if (request.method === 'POST' && path === '/publish') return publish(request, env, reply, String(env.NO_BADGE_USERS || '').split(/[\s,]+/).includes(user));
    if (request.method !== 'POST' || path !== '/chat') return reply(404, { error: 'not_found' });

    let input;
    try {
      const raw = await request.text();
      if (raw.length > 4000000) return reply(413, { error: 'too_big' });
      input = JSON.parse(raw);
    } catch { return reply(400, { error: 'bad_request' }); }

    const { engine = 'saver', system = '', messages } = input;
    const valid = Array.isArray(messages) && messages.length > 0 && messages.length <= 20 && typeof system === 'string' &&
      messages.every((m) => (m.role === 'user' || m.role === 'ai') && typeof m.text === 'string' && m.text) &&
      messages[messages.length - 1].role === 'user';
    if (!valid) return reply(400, { error: 'bad_request' });
    const files = messages.flatMap((m) => (Array.isArray(m.files) ? m.files : []));
    if (files.length > 8 || !files.every((f) => f && FILE_TYPES.includes(f.type) && typeof f.data === 'string' && f.data)) return reply(400, { error: 'bad_request' });
    const fileChars = files.reduce((n, f) => n + f.data.length, 0);
    const textChars = system.length + messages.reduce((n, m) => n + m.text.length, 0);
    if (fileChars > 3000000 || textChars > 400000) return reply(413, { error: 'too_big' });

    const quota = await quotaOf(env, user);
    if (!free && (quota.day.used >= DAY.tokens || quota.month.used >= MONTH.tokens)) return reply(429, { error: 'quota', quota: view(quota) });

    if (env.USAGE && !free) {
      const day = 'day:' + new Date().toISOString().slice(0, 10);
      const count = Number(await env.USAGE.get(day)) || 0;
      if (count >= (Number(env.DAILY_LIMIT) || 30)) return reply(429, { error: 'daily_limit' });
      await env.USAGE.put(day, String(count + 1), { expirationTtl: 172800 });
    }

    try {
      let res;
      if (engine === 'saver') res = await google(env, system, messages, reply);
      else if (CLAUDE_MODELS[engine]) res = await claude(env, CLAUDE_MODELS[engine], system, messages, reply);
      else return reply(400, { error: 'bad_request' });
      if (!res.ok) return res;
      const out = await res.json();
      const after = await spend(env, user, free ? 0 : cost(out, files.length > 0));
      return reply(200, { ...out, quota: { ...view(after), unlimited: free } });
    } catch {
      return reply(502, { error: 'upstream' });
    }
  }
};

/** An account's usage. A window starts with its first use and empties when it ends. */
async function quotaOf(env, user) {
  const saved = (env.USAGE && (await env.USAGE.get('q:' + user, 'json'))) || {};
  const live = (r, span) => (r && Date.now() - r.start < span ? r : { start: 0, used: 0 });
  return { day: live(saved.day, DAY.ms), month: live(saved.month, MONTH.ms) };
}

/** What one answer costs: an app costs its real tokens, talk a small flat amount, a hand-over nothing. */
function cost({ text = '', used = 0 }, withFiles) {
  if (/<!doctype html|<html/i.test(text)) return used;
  if (text.includes('[BUILD]') && text.length < 200) return 0;
  if (withFiles) return Math.max(CHAT_COST, used); // reading pictures and documents costs real tokens
  return text.length <= 6000 ? CHAT_COST : used; // a very long answer is not small talk
}

async function spend(env, user, tokens) {
  const quota = await quotaOf(env, user);
  if (!env.USAGE || !(tokens > 0)) return quota;
  for (const r of [quota.day, quota.month]) {
    r.start = r.start || Date.now();
    r.used += Math.round(tokens);
  }
  // A failed write must not lose an answer that was already made.
  try { await env.USAGE.put('q:' + user, JSON.stringify(quota), { expirationTtl: MONTH.ms / 1000 + 86400 }); } catch { /* over the storage limit */ }
  return quota;
}

/** Time left is sent instead of dates, so a device with a wrong clock still shows it correctly. */
function view(quota) {
  const one = (r, span) => ({ used: r.used, resetIn: r.start ? Math.max(0, r.start + span - Date.now()) : 0 });
  return { day: one(quota.day, DAY.ms), month: one(quota.month, MONTH.ms) };
}

/** Saves an app under a short name. Only the device that created a name (it holds the token) can update it. */
async function publish(request, env, reply, nobadge) {
  if (!env.USAGE) return reply(503, { error: 'no_storage' });
  let input;
  try {
    const raw = await request.text();
    if (raw.length > 700000) return reply(413, { error: 'too_big' });
    input = JSON.parse(raw);
  } catch { return reply(400, { error: 'bad_request' }); }
  const { html, name, slug, token, icon } = input;
  if (typeof html !== 'string' || !html || html.length > 300000) return reply(413, { error: 'too_big' });
  // The home screen picture: a small PNG, JPEG or WebP picture as a data address.
  const pic = typeof icon === 'string' ? icon : '';
  if (pic && (pic.length > 150000 || !/^data:image\/(png|jpeg|webp);base64,/.test(pic))) return reply(400, { error: 'bad_icon' });

  const day = 'pub:' + new Date().toISOString().slice(0, 10);
  const count = Number(await env.USAGE.get(day)) || 0;
  if (count >= (Number(env.PUBLISH_LIMIT) || 30)) return reply(429, { error: 'daily_limit' });

  // list() is used to look for names so that a "not found" answer is never cached for the new link.
  const taken = async (s) => (await env.USAGE.list({ prefix: 'app:' + s })).keys.some((k) => k.name === 'app:' + s);

  let final = '';
  let secret = '';
  let keep = '';
  if (typeof slug === 'string' && typeof token === 'string' && /^[a-z0-9-]{2,34}$/.test(slug)) {
    const old = await env.USAGE.get('app:' + slug, 'json');
    if (old && old.token === token) { final = slug; secret = token; keep = old.icon || ''; }
  }
  if (!final) {
    let base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
    if (base.length < 2) base = 'app';
    final = base;
    for (let i = 2; RESERVED.includes(final) || (await taken(final)); i++) {
      final = i < 30 ? `${base}-${i}` : `${base}-${crypto.randomUUID().slice(0, 6)}`;
    }
    secret = crypto.randomUUID();
  }
  await env.USAGE.put('app:' + final, JSON.stringify({ html, token: secret, icon: pic || keep, nobadge }));
  await env.USAGE.put(day, String(count + 1), { expirationTtl: 172800 });
  return reply(200, { slug: final, token: secret });
}

const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
let keys = [];

/** Checks the Clerk session token (RS256) and returns the user id, or null. */
async function signedIn(request, env) {
  try {
    const issuer = env.CLERK_ISSUER || ISSUER;
    const [head, body, signature] = (request.headers.get('Authorization') || '').replace('Bearer ', '').split('.');
    const { kid, alg } = JSON.parse(new TextDecoder().decode(b64(head)));
    if (alg !== 'RS256') return null;
    let jwk = keys.find((k) => k.kid === kid);
    if (!jwk) {
      keys = (await (await fetch(issuer + '/.well-known/jwks.json')).json()).keys;
      jwk = keys.find((k) => k.kid === kid);
    }
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const good = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(signature), new TextEncoder().encode(head + '.' + body));
    const claims = JSON.parse(new TextDecoder().decode(b64(body)));
    const now = Date.now() / 1000;
    if (!good || claims.iss !== issuer || !(claims.exp > now - 10) || claims.nbf > now + 10) return null;
    if (claims.azp && !ORIGINS.includes(claims.azp)) return null;
    return claims.sub || null;
  } catch {
    return null;
  }
}

/** Merges the device's projects with the account's copy: the newest version of each wins, deletions stick. */
async function sync(request, env, user, reply) {
  if (!env.USAGE) return reply(503, { error: 'no_storage' });
  let input;
  try {
    const raw = await request.text();
    if (raw.length > 8000000) return reply(413, { error: 'too_big' });
    input = JSON.parse(raw);
  } catch { return reply(400, { error: 'bad_request' }); }
  // Links of deleted projects stop working. The token proves the caller published them.
  for (const u of Array.isArray(input.unpublish) ? input.unpublish.slice(0, 50) : []) {
    if (!u || !/^[a-z0-9-]{2,34}$/.test(u.slug) || typeof u.token !== 'string') continue;
    const app = await env.USAGE.get('app:' + u.slug, 'json');
    if (app && app.token === u.token) await env.USAGE.delete('app:' + u.slug);
  }
  const stored = await env.USAGE.get('u:' + user);
  const saved = stored ? JSON.parse(stored) : { projects: [], deleted: {} };
  const deleted = { ...saved.deleted, ...(input.deleted || {}) };
  const byId = new Map();
  for (const p of [...saved.projects, ...(Array.isArray(input.projects) ? input.projects : [])]) {
    if (!p || typeof p.id !== 'string' || deleted[p.id]) continue;
    const old = byId.get(p.id);
    if (!old || (p.updated || 0) >= (old.updated || 0)) byId.set(p.id, p);
  }
  const projects = [...byId.values()].sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 100);
  const next = JSON.stringify({ projects, deleted });
  if (next !== stored) await env.USAGE.put('u:' + user, next);
  return reply(200, { projects, deleted });
}

/** Compares hashes so the check takes the same time for every guess. */
async function same(a, b) {
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  return x.reduce((diff, v, i) => diff | (v ^ y[i]), 0) === 0;
}

async function google(env, system, messages, reply) {
  if (!env.GOOGLE_API_KEY) return reply(503, { error: 'no_key' });
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: messages.map((m) => ({
      role: m.role === 'ai' ? 'model' : 'user',
      parts: [...(m.files || []).map((f) => ({ inlineData: { mimeType: f.type, data: f.data } })), { text: m.text }]
    })),
    generationConfig: { maxOutputTokens: 40000, thinkingConfig: { thinkingLevel: 'medium' } }
  };
  let status = 502;
  for (const model of GOOGLE_MODELS) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GOOGLE_API_KEY }, body: JSON.stringify(body)
    });
    if (res.ok) {
      const data = await res.json();
      const cand = data.candidates && data.candidates[0];
      const text = ((cand && cand.content && cand.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
      return reply(200, { text, truncated: !!cand && cand.finishReason === 'MAX_TOKENS', used: (data.usageMetadata && data.usageMetadata.totalTokenCount) || 0 });
    }
    status = res.status;
    if (![404, 429, 500, 503, 504].includes(status)) break;
  }
  return reply(status, { error: 'upstream', status });
}

async function claude(env, model, system, messages, reply) {
  if (!env.CLAUDE_API_KEY) return reply(503, { error: 'no_key' });
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': env.CLAUDE_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model, system, max_tokens: 24000, output_config: { effort: 'medium' },
      messages: messages.map((m) => ({
        role: m.role === 'ai' ? 'assistant' : 'user',
        content: m.files && m.files.length
          ? [...m.files.map((f) => ({ type: f.type === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: f.type, data: f.data } })), { type: 'text', text: m.text }]
          : m.text
      }))
    })
  });
  if (!res.ok) {
    let kind = '';
    try { kind = (await res.json()).error.type; } catch { /* not JSON */ }
    return reply(res.status, { error: 'upstream', status: res.status, kind });
  }
  const data = await res.json();
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  const u = data.usage || {};
  return reply(200, { text, truncated: data.stop_reason === 'max_tokens', used: (u.input_tokens || 0) + (u.output_tokens || 0) });
}
