// AtlasShop employee portal
// Login is delegated to Keycloak (OpenID Connect, authorization code flow + PKCE).
// The portal never sees a password: it only reads the roles in the signed token.

import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import session from 'express-session';
import * as oidc from 'openid-client';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3000';
const KEYCLOAK_INTERNAL = process.env.KEYCLOAK_INTERNAL_URL ?? 'http://keycloak:8080';
const ISSUER = process.env.ISSUER ?? 'http://localhost:8080/realms/corp';
const CLIENT_ID = process.env.CLIENT_ID ?? 'employee-portal';
const CLIENT_SECRET = process.env.CLIENT_SECRET;
if (!CLIENT_SECRET) throw new Error('CLIENT_SECRET is missing');

// ---------------------------------------------------------------- access matrix
// The single place that says which role opens which section.
const SECTIONS = [
  { path: '/home', title: 'Home', about: '', role: ['employee'] },
  { path: '/hr', title: 'HR files', about: 'The employee list, read from the HR file', role: ['hr'] },
  { path: '/payments/new', title: 'Create payment', about: 'Prepare a supplier payment for approval', role: ['finance-clerk'] },
  { path: '/payments/approve', title: 'Approve payment', about: 'Check and approve waiting payments', role: ['finance-manager'] },
  { path: '/orders', title: 'Orders', about: 'What customers bought in the shop', role: ['sales'] },
  { path: '/deliveries', title: 'Deliveries', about: 'Parcels handled by TransExpress', role: ['sales', 'delivery-partner'] },
  { path: '/admin', title: 'User admin', about: 'Accounts, roles and login settings', role: ['it-admin'] },
];
const APP_ROLES = [...new Set(SECTIONS.flatMap((s) => s.role))];
const canOpen = (user, section) => section.role.some((r) => user.roles.includes(r));

// ---------------------------------------------------------------- Keycloak
// Keycloak is read through the Docker network, while the browser uses localhost.
let keycloak;
async function getKeycloak() {
  if (keycloak) return keycloak;
  const res = await fetch(`${KEYCLOAK_INTERNAL}/realms/corp/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`Keycloak answered ${res.status}`);
  const metadata = await res.json();
  if (metadata.issuer !== ISSUER) {
    throw new Error(`Unexpected issuer "${metadata.issuer}", expected "${ISSUER}"`);
  }
  const config = new oidc.Configuration(metadata, CLIENT_ID, CLIENT_SECRET);
  oidc.allowInsecureRequests(config); // plain HTTP: local lab only
  keycloak = { config, keys: createRemoteJWKSet(new URL(metadata.jwks_uri)) };
  return keycloak;
}

// Checks the token signature, issuer and target app, then extracts the user.
async function saveUser(sess, tokens) {
  const { keys } = await getKeycloak();
  const { payload } = await jwtVerify(tokens.access_token, keys, { issuer: ISSUER });
  if (payload.azp !== CLIENT_ID) throw new Error('Token issued for another application');
  sess.user = {
    username: payload.preferred_username,
    name: payload.name ?? payload.preferred_username,
    roles: (payload.realm_access?.roles ?? []).filter((r) => APP_ROLES.includes(r)),
  };
  sess.expiresAt = payload.exp * 1000;
  sess.refreshToken = tokens.refresh_token ?? sess.refreshToken;
  sess.idToken = tokens.id_token ?? sess.idToken;
}

// ---------------------------------------------------------------- data
// The HR page reads the same file as midPoint, so it is always up to date.
async function readStaff() {
  const text = await readFile(process.env.HR_FILE ?? '/app/hr/employees.csv', 'utf8');
  const [head, ...rows] = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map((l) => l.split(',').map((c) => c.replace(/^"|"$/g, '')));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
const orders = [
  ['C-501', 'Leather satchel', 450, 'Paid'],
  ['C-502', 'Argan oil set', 220, 'Paid'],
  ['C-503', 'Safi plates', 610, 'Pending'],
  ['C-504', 'Brass lantern', 380, 'Paid'],
];
const deliveries = [
  ['C-501', 'Casablanca', 'To deliver'],
  ['C-502', 'Rabat', 'On the way'],
  ['C-504', 'Tangier', 'To deliver'],
];
const payments = []; // kept in memory: cleared when the portal restarts

// ---------------------------------------------------------------- HTML
const ROLE_NAMES = {
  employee: 'Employee',
  hr: 'HR officer',
  'finance-clerk': 'Finance clerk',
  'finance-manager': 'Finance manager',
  sales: 'Sales',
  'it-admin': 'IT administrator',
  'delivery-partner': 'TransExpress partner',
};
const LOGO = '<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path fill="#ffd23f" d="M32.0 16.0L27.3 20.7L27.3 27.3L20.7 27.3L16.0 32.0L11.3 27.3L4.7 27.3L4.7 20.7L0.0 16.0L4.7 11.3L4.7 4.7L11.3 4.7L16.0 0.0L20.7 4.7L27.3 4.7L27.3 11.3Z"/><path fill="#3a3fd0" d="M23.0 16.0L20.9 18.1L20.9 20.9L18.1 20.9L16.0 23.0L13.9 20.9L11.1 20.9L11.1 18.1L9.0 16.0L11.1 13.9L11.1 11.1L13.9 11.1L16.0 9.0L18.1 11.1L20.9 11.1L20.9 13.9Z"/></svg>';
const BRAND = `<a class="brand" href="/">${LOGO}<span>AtlasShop</span><span class="ar" lang="ar">أطلس</span></a>`;
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const mad = (n) => `${Number(n).toLocaleString('en-US')} MAD`;
const chip = (text) => {
  const kind = /^(paid|active|approved|on the way)/i.test(text) ? 'ok' : /^(pending|waiting|to deliver)/i.test(text) ? 'wait' : 'off';
  return `<span class="chip ${kind}">${esc(text)}</span>`;
};
// Cells are escaped here unless they were already built as { html }.
const cell = (c) => (c && c.html !== undefined ? c.html : esc(c));
const table = (head, rows, empty) =>
  rows.length
    ? `<div class="scroll"><table><tr>${head.map((h) => `<th${h === 'Amount' ? ' class="n"' : ''}>${esc(h)}</th>`).join('')}</tr>${rows
        .map((r) => `<tr>${r.map((c, i) => `<td${head[i] === 'Amount' ? ' class="n"' : ''}>${cell(c)}</td>`).join('')}</tr>`)
        .join('')}</table></div>`
    : `<p class="empty">${esc(empty)}</p>`;

function document(title, body, bodyClass) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} - AtlasShop portal</title>
<link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/style.css"></head><body class="${bodyClass}">${body}</body></html>`;
}

function page(title, body, user, path, intro = '') {
  if (!user) {
    return document(title, `<div class="wall"></div><main class="door">${BRAND}<div><h1>${esc(title)}</h1>${body}</div>
<p class="note">Fictional company, created for an academic project.</p></main>`, 'outside');
  }
  const nav = SECTIONS.filter((s) => canOpen(user, s))
    .map((s) => `<a href="${s.path}"${s.path === path ? ' aria-current="page"' : ''}>${s.title}</a>`)
    .join('');
  const main = user.roles.find((r) => r !== 'employee') ?? user.roles[0];
  return document(title, `<aside>${BRAND}<nav aria-label="Sections">${nav}</nav>
<form method="post" action="/logout"><p><strong>${esc(user.name)}</strong><br>${esc(ROLE_NAMES[main] ?? 'No role')}</p><button>Log out</button></form></aside>
<main><h1>${esc(title)}</h1>${intro ? `<p class="intro">${esc(intro)}</p>` : ''}${body}</main>`, 'inside');
}

// ---------------------------------------------------------------- app
const app = express();
app.disable('x-powered-by');
// Browser protections: no framing, no outside scripts or images.
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  next();
});
app.use(express.static('public', { maxAge: '1h' }));
app.use(express.urlencoded({ extended: false }));
app.use(
  session({
    name: 'portal.sid',
    secret: crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax' },
  }),
);

// Forms are accepted only when they come from the portal itself (CSRF protection).
app.use((req, res, next) => {
  if (req.method === 'POST' && req.get('origin') !== BASE_URL) {
    return res.status(403).send(page('Request refused', '<p>This form did not come from the portal.</p>'));
  }
  next();
});

// When the short-lived token expires, ask Keycloak again. If the employee was
// disabled, Keycloak refuses and the session ends. If their roles changed, they update.
app.use(async (req, res, next) => {
  const s = req.session;
  if (!s.user || Date.now() < s.expiresAt) return next();
  try {
    const { config } = await getKeycloak();
    await saveUser(s, await oidc.refreshTokenGrant(config, s.refreshToken));
    next();
  } catch (err) {
    console.log(`SESSION ENDED user=${s.user.username} reason=${err.error ?? err.message}`);
    s.destroy(() => res.redirect('/'));
  }
});

app.get('/', (req, res) => {
  const { user } = req.session;
  if (!user) {
    return res.send(page('Employee portal', `<p>Log in with your company account.</p><a class="button" href="/login">Log in</a>
<p class="hint">Working for TransExpress? Choose your company on the next page.</p>`));
  }
  const first = SECTIONS.find((s) => canOpen(user, s));
  if (first) return res.redirect(first.path);
  res.status(403).send(page('No access', '<p>Your account has no role in this portal.</p>', user));
});

app.get('/login', async (req, res) => {
  const { config } = await getKeycloak();
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  req.session.login = { verifier, state, nonce };
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: `${BASE_URL}/callback`,
    scope: 'openid profile email',
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    state,
    nonce,
  });
  req.session.save(() => res.redirect(url.href));
});

app.get('/callback', async (req, res) => {
  const login = req.session.login;
  if (!login) return res.redirect('/');
  const { config } = await getKeycloak();
  const tokens = await oidc.authorizationCodeGrant(config, new URL(req.originalUrl, BASE_URL), {
    pkceCodeVerifier: login.verifier,
    expectedState: login.state,
    expectedNonce: login.nonce,
    idTokenExpected: true,
  });
  await new Promise((ok, ko) => req.session.regenerate((e) => (e ? ko(e) : ok())));
  await saveUser(req.session, tokens);
  console.log(`LOGIN user=${req.session.user.username} roles=${req.session.user.roles.join(',')}`);
  req.session.save(() => res.redirect('/'));
});

app.post('/logout', async (req, res) => {
  const { config } = await getKeycloak();
  const params = { post_logout_redirect_uri: `${BASE_URL}/` };
  if (req.session.idToken) params.id_token_hint = req.session.idToken;
  const url = oidc.buildEndSessionUrl(config, params);
  req.session.destroy(() => res.redirect(url.href));
});

// Every section goes through this check on the server, so typing a URL by hand
// does not bypass the access matrix.
const guard = (path) => {
  const section = SECTIONS.find((s) => s.path === path);
  return (req, res, next) => {
    const { user } = req.session;
    if (!user) return res.redirect('/login');
    const ok = canOpen(user, section);
    console.log(`${ok ? 'ALLOW' : 'DENY'} user=${user.username} ${req.method} ${path}`);
    if (ok) return next();
    const names = (roles) => roles.map((r) => ROLE_NAMES[r]).join(' or ');
    res.status(403).send(page('Access denied', `<div class="denied"><p>${esc(section.title)} is only open to: <strong>${esc(names(section.role))}</strong>.</p>
<p>Your access: <strong>${esc(user.roles.map((r) => ROLE_NAMES[r]).join(', ') || 'none')}</strong>.</p>
<p>If you need this for your work, ask your manager to request it in midPoint.</p><a class="button" href="/">Back to my portal</a></div>`, user));
  };
};

app.get('/home', guard('/home'), (req, res) => {
  const { user, expiresAt } = req.session;
  const links = SECTIONS.filter((x) => x.path !== '/home' && canOpen(user, x))
    .map((x) => `<a href="${x.path}"><strong>${x.title}</strong><span>${x.about}</span></a>`)
    .join('');
  const minutes = Math.max(1, Math.ceil((expiresAt - Date.now()) / 60000));
  res.send(page(`Welcome, ${user.name}`, `<div class="links">${links || '<p class="empty">You have the basic employee access. Other sections appear here when your job needs them.</p>'}</div>
<section class="access"><h2>Your access</h2><dl><dt>Username</dt><dd>${esc(user.username)}</dd>
<dt>Roles</dt><dd>${user.roles.map((r) => `<span class="chip">${esc(ROLE_NAMES[r])}</span>`).join(' ')}</dd>
<dt>Next check</dt><dd>Within ${minutes} min. If your job changes, this page changes too.</dd></dl></section>`, user, '/home'));
});

app.get('/hr', guard('/hr'), async (req, res) => {
  const staff = await readStaff();
  const active = staff.filter((p) => p.status === 'active').length;
  res.send(page('HR files', table(['Number', 'Name', 'Department', 'Job', 'Status'],
    staff.map((p) => [p.employeeNumber, `${p.firstName} ${p.lastName}`, p.department, p.jobTitle, { html: chip(p.status === 'active' ? 'Active' : 'Left') }]), 'The HR file is empty.'),
  req.session.user, '/hr', `${active} active employees. This list decides who has an account.`));
});

app.get('/orders', guard('/orders'), (req, res) =>
  res.send(page('Orders', table(['Order', 'Product', 'Amount', 'Status'], orders.map(([a, b, c, d]) => [a, b, mad(c), { html: chip(d) }]), 'No orders yet.'), req.session.user, '/orders', 'What customers bought in the shop.')));

app.get('/deliveries', guard('/deliveries'), (req, res) =>
  res.send(page('Deliveries', table(['Order', 'City', 'Status'], deliveries.map(([a, b, c]) => [a, b, { html: chip(c) }]), 'Nothing to deliver.'), req.session.user, '/deliveries', 'Parcels handled by TransExpress.')));

app.get('/admin', guard('/admin'), (req, res) =>
  res.send(page('User admin', `<div class="links"><a href="http://localhost:3002/midpoint"><strong>midPoint</strong><span>People, roles, approvals and access reviews</span></a>
<a href="http://localhost:8080"><strong>Keycloak</strong><span>Login pages, phone codes, partners and login history</span></a></div>`, req.session.user, '/admin', 'Accounts are managed in these two tools. Each one asks for its own administrator login.')));

app.get('/payments/new', guard('/payments/new'), (req, res) =>
  res.send(page('Create payment', `<form class="sheet" method="post"><label>Supplier <input name="supplier" maxlength="60" required></label>
<label>Amount (MAD) <input name="amount" type="number" min="1" max="1000000" required></label><button>Create payment</button></form>
<h2>Payments</h2>${table(['Supplier', 'Amount', 'Created by', 'Status'], payments.map((p) => [p.supplier, mad(p.amount), p.by, { html: chip(p.status) }]), 'No payments yet. The first one you create appears here.')}`, req.session.user, '/payments/new', 'A finance manager must approve it before the money leaves.')));

app.post('/payments/new', guard('/payments/new'), (req, res) => {
  const supplier = String(req.body.supplier ?? '').trim().slice(0, 60);
  const amount = Number(req.body.amount);
  if (!supplier || !(amount >= 1 && amount <= 1000000)) {
    return res.status(400).send(page('Invalid payment', '<p>Enter a supplier and an amount between 1 and 1,000,000 MAD.</p>', req.session.user));
  }
  payments.push({ id: crypto.randomUUID(), supplier, amount, by: req.session.user.username, status: 'Waiting for approval' });
  res.redirect('/payments/new');
});

app.get('/payments/approve', guard('/payments/approve'), (req, res) =>
  res.send(page('Approve payment', table(['Supplier', 'Amount', 'Created by', 'Status'], payments.map((p) => [p.supplier, mad(p.amount), p.by, {
    html: p.status === 'Waiting for approval' ? `<form method="post"><button name="id" value="${p.id}">Approve</button></form>` : chip(p.status),
  }]), 'No payment to approve yet.'), req.session.user, '/payments/approve', 'You can approve payments, but not create them.')));

app.post('/payments/approve', guard('/payments/approve'), (req, res) => {
  const { user } = req.session;
  const payment = payments.find((p) => p.id === req.body.id && p.status === 'Waiting for approval');
  // Second barrier for separation of duties, in case one person ever held both roles.
  if (payment?.by === user.username) {
    return res.status(403).send(page('Access denied', '<p>You cannot approve a payment that you created.</p>', user));
  }
  if (payment) payment.status = `Approved by ${user.username}`;
  res.redirect('/payments/approve');
});

app.use((req, res) => res.status(404).send(page('Page not found', '<p>This page does not exist.</p>', req.session.user)));

app.use((err, req, res, next) => {
  console.error('ERROR', err.code ?? '', err.message, err.cause?.message ?? '');
  res.status(500).send(page('Something went wrong', '<p>Check that Keycloak is running, then <a href="/">try again</a>. Details are in the portal logs.</p>'));
});

app.listen(3000, () => console.log('Portal ready on http://localhost:3000'));
