const allowedOrigins = new Set(['https://tebicamp.ru', 'https://www.tebicamp.ru']);
const dispatchUrl = 'https://api.github.com/repos/AlexaSTRELA/tebicamp-new/actions/workflows/publish-catalog.yml/dispatches';
const publishableKey = 'sb_publishable_wt8VJ9ulkSNHQipnSwBwAw_dSChivV3';

Deno.serve(async (request: Request) => {
  const origin = request.headers.get('Origin');
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
    'Vary': 'Origin',
  });
  const reply = (status: number, message: string) =>
    new Response(JSON.stringify({ message }), { status, headers });
  if (origin && !allowedOrigins.has(origin)) return reply(403, 'Origin denied');
  if (origin) headers.set('Access-Control-Allow-Origin', origin);
  if (request.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type');
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== 'POST') return reply(405, 'Method not allowed');

  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return reply(401, 'Sign-in required');
  const url = Deno.env.get('SUPABASE_URL');
  if (!url) return reply(503, 'Authorization unavailable');
  const authHeaders = { apikey: publishableKey, Authorization: authorization };

  try {
    const userResponse = await fetch(`${url}/auth/v1/user`, {
      headers: authHeaders, signal: AbortSignal.timeout(3000),
    });
    if (userResponse.status === 401 || userResponse.status === 403) return reply(401, 'Sign-in required');
    if (!userResponse.ok) return reply(503, 'Authorization unavailable');
    const user = await userResponse.json();
    if (typeof user.id !== 'string') return reply(401, 'Sign-in required');

    const query = new URLSearchParams({ select: 'user_id', user_id: `eq.${user.id}`, limit: '1' });
    const adminResponse = await fetch(`${url}/rest/v1/catalog_admins?${query}`, {
      headers: authHeaders, signal: AbortSignal.timeout(3000),
    });
    if (!adminResponse.ok) return reply(503, 'Authorization unavailable');
    const admins = await adminResponse.json();
    if (!Array.isArray(admins) || !admins.some(row => row.user_id === user.id)) {
      return reply(403, 'Catalog admin required');
    }

    const token = Deno.env.get('GITHUB_CATALOG_DISPATCH_TOKEN');
    if (!token) return reply(503, 'Catalog mirror dispatch is not configured');
    const dispatched = await fetch(dispatchUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2026-03-10',
        'User-Agent': 'TeBiCamp-catalog',
      },
      body: JSON.stringify({ ref: 'main' }),
      signal: AbortSignal.timeout(6000),
    });
    if (!dispatched.ok) {
      console.error('Catalog workflow dispatch returned', dispatched.status);
      return reply(502, 'Catalog workflow dispatch failed');
    }
    return reply(202, 'Catalog workflow accepted');
  } catch (error) {
    console.error('Catalog workflow request failed', error instanceof Error ? error.name : 'unknown');
    return reply(503, 'Catalog workflow request unavailable');
  }
});
