/**
 * Neato_Rewind downloads.
 *
 * Two hostnames, one Worker:
 *  - SITE_HOST (rewind.neatoventures.dev): the download page. Cloudflare Access
 *    sits in front and only lets invited email addresses through; this Worker
 *    checks Access's signed token again, so the page stays locked even if
 *    Access is switched off or not set up yet.
 *  - UPDATES_HOST (rewind-updates.neatoventures.dev): latest.json and the
 *    installers it points to, for the app's built-in updater. Updates are
 *    signed, so nobody can swap in a fake one; installer paths include a random
 *    segment so they can't be guessed.
 */

export interface Env {
  ASSETS: Fetcher;
  FILES: R2Bucket;
  SITE_HOST: string;
  UPDATES_HOST: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
}

interface UpdateManifest {
  version: string;
  notes?: string;
  pub_date?: string;
  platforms: Record<string, { url: string; signature: string }>;
}

const PUBLIC_ASSETS = new Set(['/mascot.png', '/robots.txt']);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405 });
    }
    if (url.hostname === env.UPDATES_HOST) return updates(url, env);
    if (url.hostname === env.SITE_HOST) return site(request, url, env);
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;

// ---------------------------------------------------------------- updates

async function updates(url: URL, env: Env): Promise<Response> {
  if (url.pathname === '/latest.json') {
    const object = await env.FILES.get('latest.json');
    if (!object) return new Response('No release yet', { status: 404 });
    return new Response(object.body, {
      headers: { 'content-type': 'application/json', 'cache-control': 'no-cache' },
    });
  }
  if (url.pathname.startsWith('/files/')) {
    return serveFile(env, decodeURIComponent(url.pathname.slice(1)));
  }
  return new Response('Not found', { status: 404 });
}

async function serveFile(env: Env, key: string): Promise<Response> {
  if (key.includes('..')) return new Response('Not found', { status: 404 });
  const object = await env.FILES.get(key);
  if (!object) return new Response('Not found', { status: 404 });
  const name = key.split('/').pop() ?? 'download';
  return new Response(object.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(object.size),
      'content-disposition': `attachment; filename="${name.replace(/"/g, '')}"`,
      'cache-control': 'private, no-store',
    },
  });
}

async function readManifest(env: Env): Promise<UpdateManifest | null> {
  const object = await env.FILES.get('latest.json');
  return object ? ((await object.json()) as UpdateManifest) : null;
}

/** The R2 key behind a manifest URL on the updates host. */
function manifestKey(env: Env, link: string | undefined): string | null {
  if (!link) return null;
  try {
    const u = new URL(link);
    if (u.hostname !== env.UPDATES_HOST || !u.pathname.startsWith('/files/')) return null;
    return decodeURIComponent(u.pathname.slice(1));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- site

async function site(request: Request, url: URL, env: Env): Promise<Response> {
  if (PUBLIC_ASSETS.has(url.pathname)) return env.ASSETS.fetch(request);

  const email = await invitedEmail(request, env);
  if (!email) {
    return html(lockedPage(Boolean(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD)), 403);
  }

  const manifest = await readManifest(env);
  const key = manifestKey(env, manifest?.platforms['windows-x86_64']?.url);
  if (url.pathname === '/download/windows') {
    if (!key) return html(downloadPage(email, null), 404);
    return serveFile(env, key);
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const size = key ? ((await env.FILES.head(key))?.size ?? null) : null;
    return html(downloadPage(email, manifest, size));
  }
  return new Response('Not found', { status: 404 });
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex',
      'referrer-policy': 'no-referrer',
    },
  });
}

// ---------------------------------------------------------------- Access check

interface Jwk extends JsonWebKey {
  kid: string;
}

let certCache: { team: string; keys: Jwk[]; until: number } | null = null;

async function accessKeys(team: string): Promise<Jwk[]> {
  if (certCache && certCache.team === team && certCache.until > Date.now()) return certCache.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`certs ${res.status}`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  certCache = { team, keys, until: Date.now() + 60 * 60 * 1000 };
  return keys;
}

function b64url(input: string): Uint8Array {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/**
 * The invited person's email, from the token Cloudflare Access adds after they
 * sign in. Null when there is no valid token, or Access isn't configured yet.
 */
async function invitedEmail(request: Request, env: Env): Promise<string | null> {
  const team = env.ACCESS_TEAM_DOMAIN;
  const aud = env.ACCESS_AUD;
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!team || !aud || !token) return null;
  try {
    const [h, p, s] = token.split('.');
    const header = JSON.parse(new TextDecoder().decode(b64url(h))) as { kid?: string; alg?: string };
    const payload = JSON.parse(new TextDecoder().decode(b64url(p))) as {
      aud?: string | string[];
      exp?: number;
      iss?: string;
      email?: string;
    };
    if (header.alg !== 'RS256') return null;
    const jwk = (await accessKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!valid || !audiences.includes(aud)) return null;
    if (payload.iss !== `https://${team}`) return null;
    if (!payload.exp || payload.exp * 1000 < Date.now()) return null;
    return payload.email ?? 'invited guest';
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- pages

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function shell(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(title)}</title>
<link rel="icon" href="/mascot.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&family=Space+Mono:wght@400;700&display=swap" rel="stylesheet">
<style>
  :root { --orange:#F75A33; --teal:#45C4C2; --deep-teal:#1E6B6B; --ink:#291A14; --muted:#74625A; --cream:#F5F3EC; --line:#CFC2BE; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; background:var(--cream); color:var(--ink); font-family:Outfit,system-ui,sans-serif; display:flex; flex-direction:column; align-items:center; }
  main { width:100%; max-width:640px; padding:56px 24px 32px; text-align:center; flex:1; }
  .mascot { width:150px; height:auto; animation: hover 4s ease-in-out infinite; }
  @keyframes hover { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-8px) } }
  @media (prefers-reduced-motion: reduce) { .mascot { animation:none } }
  h1 { font-family:'Space Mono',monospace; font-size:30px; letter-spacing:.02em; margin:18px 0 8px; }
  .tagline { color:var(--muted); font-size:18px; margin:0 0 32px; line-height:1.5; }
  .card { background:#fff; border:1px solid var(--line); border-radius:18px; padding:28px; text-align:left; }
  .download { display:flex; align-items:center; justify-content:center; gap:10px; width:100%; background:var(--orange); color:#fff; text-decoration:none; font-weight:600; font-size:19px; padding:16px 20px; border-radius:12px; transition:background .15s; }
  .download:hover { background:#e04e29; }
  .meta { text-align:center; color:var(--muted); font-size:14px; margin:10px 0 0; }
  h2 { font-family:'Space Mono',monospace; font-size:13px; text-transform:uppercase; letter-spacing:.08em; color:var(--deep-teal); margin:28px 0 10px; }
  ol { margin:0; padding-left:22px; line-height:1.7; }
  li { margin-bottom:4px; }
  .notes { white-space:pre-wrap; line-height:1.6; background:var(--cream); border-radius:10px; padding:12px 14px; margin:0; }
  .kbd { font-weight:600; }
  .soon { color:var(--muted); font-size:14px; margin-top:18px; }
  .who { font-size:13px; color:var(--muted); margin-top:20px; }
  .who a { color:inherit; }
  footer { width:100%; text-align:center; color:var(--muted); font-size:13px; padding:20px; }
  footer a { color:var(--muted); }
</style>
</head>
<body>
${body}
<footer>© Neato Ventures · <a href="https://www.neatoventures.com">neatoventures.com</a> · Built on Meetily (MIT License)</footer>
</body>
</html>`;
}

function lockedPage(accessReady: boolean): string {
  const message = accessReady
    ? 'This page is for invited people only. Open the link from your invitation and sign in with the same email address.'
    : 'Neato_Rewind is invite only, and invitations open soon. If you were invited, your link will work shortly.';
  return shell(
    'Neato_Rewind · Invite only',
    `<main>
  <img class="mascot" src="/mascot.png" alt="" width="150">
  <h1>NEATO_REWIND</h1>
  <p class="tagline">${escape(message)}</p>
</main>`,
  );
}

function downloadPage(email: string, manifest: UpdateManifest | null, size: number | null = null): string {
  const version = manifest?.version;
  const button = version
    ? `<a class="download" href="/download/windows">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
        Download for Windows
      </a>
      <p class="meta">Version ${escape(version)}${size ? ` · ${Math.round(size / 1048576)} MB` : ''} · Windows 10 and 11</p>`
    : `<p class="meta">The first version is being prepared. Check back soon.</p>`;
  const notes = manifest?.notes ? `<h2>What's new</h2><p class="notes">${escape(manifest.notes)}</p>` : '';
  return shell(
    'Download Neato_Rewind',
    `<main>
  <img class="mascot" src="/mascot.png" alt="Neato_Rewind mascot" width="150">
  <h1>NEATO_REWIND</h1>
  <p class="tagline">Record, transcribe and summarize your meetings,<br>privately on your own computer.</p>
  <div class="card">
    ${button}
    <h2>Install in 3 steps</h2>
    <ol>
      <li>Open the file you just downloaded.</li>
      <li>If Windows says <span class="kbd">“Windows protected your PC”</span>, click <span class="kbd">More info</span>, then <span class="kbd">Run anyway</span>.</li>
      <li>Follow the short setup. It picks your microphone and downloads the AI models for you.</li>
    </ol>
    <h2>Staying up to date</h2>
    <p style="margin:0;line-height:1.6">New versions show up inside the app with an <span class="kbd">Update now</span> button. No need to come back here.</p>
    ${notes}
  </div>
  <p class="soon">Mac version coming soon.</p>
  <p class="who">Signed in as ${escape(email)} · <a href="/cdn-cgi/access/logout">Sign out</a></p>
</main>`,
  );
}
