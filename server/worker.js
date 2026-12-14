/**
 * nona server (Cloudflare Worker). Holds the engine keys so visitors never see them.
 *
 * Secrets (Settings → Variables and Secrets, type "Secret"):
 *   GOOGLE_API_KEY   key for the Google engine
 *   CLAUDE_API_KEY   key for the Claude engine
 *   ACCESS_CODE      optional. If set, visitors must type it; if not, anyone on the site can use the keys
 * Optional: a KV namespace bound as USAGE, plus DAILY_LIMIT (requests per day, default 30).
 */
const ORIGINS = ['https://nano.marwanbarbood.com'];
const GOOGLE_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.5-flash'];
const CLAUDE_MODELS = { pro: 'claude-haiku-5-5' }; // max is locked: add max: 'claude-sonnet-5-5' to open it
const RESERVED = ['index', 'app', 's', 'sw', '404', 'style', 'manifest', 'server', 'icon', 'readme', 'nona', 'api', 'admin', 'login'];

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
      'Access-Control-Allow-Headers': 'Content-Type, x-nona-code',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      Vary: 'Origin'
    };
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!ORIGINS.includes(origin)) return reply(403, { error: 'origin' });
    const path = new URL(request.url).pathname;
    // Published apps are public: anyone with the link can open them.
    if (request.method === 'GET' && path.startsWith('/app/')) {
      const record = env.USAGE && (await env.USAGE.get('app:' + path.slice(5), 'json'));
      return record ? reply(200, { html: record.html }) : reply(404, { error: 'not_found' });
    }
    if (env.ACCESS_CODE && !(await same(request.headers.get('x-nona-code') || '', env.ACCESS_CODE))) return reply(401, { error: 'code' });

    if (request.method === 'GET' && path === '/status') return reply(200, { google: !!env.GOOGLE_API_KEY, claude: !!env.CLAUDE_API_KEY });
    if (request.method === 'POST' && path === '/publish') return publish(request, env, reply);
    if (request.method !== 'POST' || path !== '/chat') return reply(404, { error: 'not_found' });

    let input;
    try {
      const raw = await request.text();
      if (raw.length > 400000) return reply(413, { error: 'too_big' });
      input = JSON.parse(raw);
    } catch { return reply(400, { error: 'bad_request' }); }

    const { engine = 'saver', system = '', messages } = input;
    const valid = Array.isArray(messages) && messages.length > 0 && messages.length <= 20 && typeof system === 'string' &&
      messages.every((m) => (m.role === 'user' || m.role === 'ai') && typeof m.text === 'string' && m.text) &&
      messages[messages.length - 1].role === 'user';
    if (!valid) return reply(400, { error: 'bad_request' });

    if (env.USAGE) {
      const day = 'day:' + new Date().toISOString().slice(0, 10);
      const count = Number(await env.USAGE.get(day)) || 0;
      if (count >= (Number(env.DAILY_LIMIT) || 30)) return reply(429, { error: 'daily_limit' });
      await env.USAGE.put(day, String(count + 1), { expirationTtl: 172800 });
    }

    try {
      if (engine === 'saver') return await google(env, system, messages, reply);
      if (CLAUDE_MODELS[engine]) return await claude(env, CLAUDE_MODELS[engine], system, messages, reply);
      return reply(400, { error: 'bad_request' });
    } catch {
      return reply(502, { error: 'upstream' });
    }
  }
};

/** Saves an app under a short name. Only the device that created a name (it holds the token) can update it. */
async function publish(request, env, reply) {
  if (!env.USAGE) return reply(503, { error: 'no_storage' });
  let input;
  try {
    const raw = await request.text();
    if (raw.length > 500000) return reply(413, { error: 'too_big' });
    input = JSON.parse(raw);
  } catch { return reply(400, { error: 'bad_request' }); }
  const { html, name, slug, token } = input;
  if (typeof html !== 'string' || !html || html.length > 300000) return reply(413, { error: 'too_big' });

  const day = 'pub:' + new Date().toISOString().slice(0, 10);
  const count = Number(await env.USAGE.get(day)) || 0;
  if (count >= (Number(env.PUBLISH_LIMIT) || 30)) return reply(429, { error: 'daily_limit' });

  // list() is used to look for names so that a "not found" answer is never cached for the new link.
  const taken = async (s) => (await env.USAGE.list({ prefix: 'app:' + s })).keys.some((k) => k.name === 'app:' + s);

  let final = '';
  let secret = '';
  if (typeof slug === 'string' && typeof token === 'string' && /^[a-z0-9-]{2,34}$/.test(slug)) {
    const old = await env.USAGE.get('app:' + slug, 'json');
    if (old && old.token === token) { final = slug; secret = token; }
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
  await env.USAGE.put('app:' + final, JSON.stringify({ html, token: secret }));
  await env.USAGE.put(day, String(count + 1), { expirationTtl: 172800 });
  return reply(200, { slug: final, token: secret });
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
    contents: messages.map((m) => ({ role: m.role === 'ai' ? 'model' : 'user', parts: [{ text: m.text }] })),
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
      messages: messages.map((m) => ({ role: m.role === 'ai' ? 'assistant' : 'user', content: m.text }))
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
