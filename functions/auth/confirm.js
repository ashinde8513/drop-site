// Signup confirmation universal link (Drop-App emailConfirmLink.ts). On a phone with
// a Drop build that handles it, iOS opens the app instead of this page. Everywhere
// else (no app, desktop, Android) forward to the web confirm page with only the two
// fields it accepts. The token is a secret: no logging, no caching, no referrer.
export function onRequest({ request }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  const query = new URL(request.url).searchParams;
  const target = new URL('https://app.trydropapp.com/');
  target.searchParams.set('mode', 'signup-complete');
  const tokenHash = query.get('token_hash');
  if (tokenHash) target.searchParams.set('token_hash', tokenHash);
  if (query.get('type')) target.searchParams.set('type', query.get('type'));
  return new Response(null, { status: 302, headers: { Location: target.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}
