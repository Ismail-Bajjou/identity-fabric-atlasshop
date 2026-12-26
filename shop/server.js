// AtlasShop customer shop
// Customers use the separate "customers" realm. Keycloak handles sign-up, login
// and email checks, so the shop never sees a password.

import crypto from 'node:crypto';
import express from 'express';
import session from 'express-session';
import * as oidc from 'openid-client';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3001';
const KEYCLOAK_INTERNAL = process.env.KEYCLOAK_INTERNAL_URL ?? 'http://keycloak:8080';
const ISSUER = process.env.ISSUER ?? 'http://localhost:8080/realms/customers';
const CLIENT_ID = process.env.CLIENT_ID ?? 'shop';
const CLIENT_SECRET = process.env.CLIENT_SECRET;
if (!CLIENT_SECRET) throw new Error('CLIENT_SECRET is missing');

const products = [
  { id: 'bag', name: 'Leather satchel', price: 450, about: 'Vegetable-tanned leather, stitched by hand' },
  { id: 'argan', name: 'Argan oil set', price: 220, about: 'Cold-pressed oil for skin and hair' },
  { id: 'plates', name: 'Safi plates', price: 610, about: 'Two painted ceramic plates' },
  { id: 'lamp', name: 'Brass lantern', price: 380, about: 'Pierced brass, throws stars on the wall' },
];
const orders = []; // kept in memory: cleared when the shop restarts

// ---------------------------------------------------------------- Keycloak
// Keycloak is read through the Docker network, while the browser uses localhost.
let keycloak;
async function getKeycloak() {
  if (keycloak) return keycloak;
  const res = await fetch(`${KEYCLOAK_INTERNAL}/realms/customers/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`Keycloak answered ${res.status}`);
  const metadata = await res.json();
  if (metadata.issuer !== ISSUER) {
    throw new Error(`Unexpected issuer "${metadata.issuer}", expected "${ISSUER}"`);
  }
  const config = new oidc.Configuration(metadata, CLIENT_ID, CLIENT_SECRET);
  oidc.allowInsecureRequests(config); // plain HTTP: local lab only
  oidc.enableNonRepudiationChecks(config); // also verify the ID token signature
  keycloak = config;
  return keycloak;
}

function saveCustomer(sess, tokens) {
  const claims = tokens.claims();
  if (claims) {
    sess.customer = {
      id: claims.sub,
      name: claims.name ?? claims.preferred_username,
      email: claims.email ?? '',
      emailVerified: claims.email_verified === true,
    };
  }
  sess.expiresAt = Date.now() + (tokens.expiresIn() ?? 60) * 1000;
  sess.refreshToken = tokens.refresh_token ?? sess.refreshToken;
  sess.idToken = tokens.id_token ?? sess.idToken;
}

// ---------------------------------------------------------------- HTML
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const LOGO = '<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path fill="#ffd23f" d="M32.0 16.0L27.3 20.7L27.3 27.3L20.7 27.3L16.0 32.0L11.3 27.3L4.7 27.3L4.7 20.7L0.0 16.0L4.7 11.3L4.7 4.7L11.3 4.7L16.0 0.0L20.7 4.7L27.3 4.7L27.3 11.3Z"/><path fill="#3a3fd0" d="M23.0 16.0L20.9 18.1L20.9 20.9L18.1 20.9L16.0 23.0L13.9 20.9L11.1 20.9L11.1 18.1L9.0 16.0L11.1 13.9L11.1 11.1L13.9 11.1L16.0 9.0L18.1 11.1L20.9 11.1L20.9 13.9Z"/></svg>';
const mad = (n) => `${n.toLocaleString('en-US')} MAD`;

function page(title, body, customer, { hero = '', done = '' } = {}) {
  const right = customer
    ? `<a href="/orders">My orders</a><a href="/account">My account</a>
       <form method="post" action="/logout"><button class="plain">Log out</button></form>`
    : '<a href="/login">Log in</a><a class="button" href="/register">Create account</a>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} - AtlasShop</title>
<link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/style.css"></head><body>
<header><a class="brand" href="/">${LOGO}<span>AtlasShop</span><span class="ar" lang="ar">أطلس</span></a><nav aria-label="Account">${right}</nav></header>
${done ? `<p class="done" role="status">${esc(done)}</p>` : ''}${hero}<main><h1>${esc(title)}</h1>${body}</main>
<footer><p>Delivered across Morocco by TransExpress.</p><p>Fictional shop, created for an academic project.</p></footer></body></html>`;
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
    name: 'shop.sid',
    secret: crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax' },
  }),
);

// Forms are accepted only when they come from the shop itself (CSRF protection).
app.use((req, res, next) => {
  if (req.method === 'POST' && req.get('origin') !== BASE_URL) {
    return res.status(403).send(page('Request refused', '<p>This form did not come from the shop.</p>'));
  }
  next();
});

// When the short-lived token expires, ask Keycloak again. A disabled customer is logged out.
app.use(async (req, res, next) => {
  const s = req.session;
  if (!s.customer || Date.now() < s.expiresAt) return next();
  try {
    saveCustomer(s, await oidc.refreshTokenGrant(await getKeycloak(), s.refreshToken));
    next();
  } catch (err) {
    console.log(`SESSION ENDED customer=${s.customer.id} reason=${err.error ?? err.message}`);
    s.destroy(() => res.redirect('/'));
  }
});

// Log in and sign up are the same flow. "prompt=create" opens the sign-up form directly.
const startLogin = (extra) => async (req, res) => {
  const config = await getKeycloak();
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
    ...extra,
  });
  req.session.save(() => res.redirect(url.href));
};
app.get('/login', startLogin({}));
app.get('/register', startLogin({ prompt: 'create' }));

app.get('/callback', async (req, res) => {
  const login = req.session.login;
  if (!login) return res.redirect('/');
  const tokens = await oidc.authorizationCodeGrant(await getKeycloak(), new URL(req.originalUrl, BASE_URL), {
    pkceCodeVerifier: login.verifier,
    expectedState: login.state,
    expectedNonce: login.nonce,
    idTokenExpected: true,
  });
  await new Promise((ok, ko) => req.session.regenerate((e) => (e ? ko(e) : ok())));
  saveCustomer(req.session, tokens);
  console.log(`LOGIN customer=${req.session.customer.id}`); // no name or email in logs (privacy)
  req.session.save(() => res.redirect('/'));
});

app.post('/logout', async (req, res) => {
  const params = { post_logout_redirect_uri: `${BASE_URL}/` };
  if (req.session.idToken) params.id_token_hint = req.session.idToken;
  const url = oidc.buildEndSessionUrl(await getKeycloak(), params);
  req.session.destroy(() => res.redirect(url.href));
});

const mustLogin = (req, res, next) => (req.session.customer ? next() : res.redirect('/login'));

app.get('/', (req, res) => {
  const { customer } = req.session;
  const list = products
    .map((p) => `<li class="${p.id}"><img src="/${p.id}.svg" alt=""><div><strong>${p.name}</strong><span>${p.about}</span></div>
      <form method="post" action="/orders"><b>${mad(p.price)}</b><button name="product" value="${p.id}" aria-label="Buy ${p.name}">Buy</button></form></li>`)
    .join('');
  const hero = `<div class="hero"><div><p class="headline">Bring home the colours of Morocco</p>
    <p>Leather, brass, ceramic and argan oil, made in small workshops.</p></div><div class="wall"></div></div>`;
  res.send(page(customer ? `Hello, ${customer.name}` : 'Our products', `<ul class="products">${list}</ul>`, customer, { hero }));
});

app.post('/orders', mustLogin, (req, res) => {
  const product = products.find((p) => p.id === req.body.product);
  if (!product) return res.status(400).send(page('Unknown product', '<p>Choose a product from the shop.</p>', req.session.customer));
  orders.push({ product: product.id, customer: req.session.customer.id, name: product.name, price: product.price, date: new Date() });
  req.session.done = `Order placed: ${product.name}`;
  res.redirect('/orders');
});

// A customer only ever sees their own orders.
app.get('/orders', mustLogin, (req, res) => {
  const mine = orders.filter((o) => o.customer === req.session.customer.id).reverse();
  const { done } = req.session;
  delete req.session.done;
  const rows = mine.map((o) => `<li><img class="${o.product}" src="/${o.product}.svg" alt=""><strong>${o.name}</strong>
<span>${o.date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</span><b>${mad(o.price)}</b></li>`).join('');
  res.send(page('My orders', rows ? `<ul class="orders">${rows}</ul>` : '<p>You have no orders yet.</p><a class="button" href="/">See the products</a>', req.session.customer, { done }));
});

app.get('/account', mustLogin, (req, res) => {
  const c = req.session.customer;
  res.send(page('My account', `<div class="scroll"><table><tr><th>Name</th><td>${esc(c.name)}</td></tr><tr><th>Email</th><td>${esc(c.email)}</td></tr>
<tr><th>Email verified</th><td><span class="chip ${c.emailVerified ? 'ok' : 'wait'}">${c.emailVerified ? 'Yes' : 'No'}</span></td></tr></table></div>
<p><a class="button" href="${ISSUER}/account">Change my details or password</a></p>`, c));
});

app.use((req, res) => res.status(404).send(page('Page not found', '<p>This page does not exist.</p>', req.session.customer)));

app.use((err, req, res, next) => {
  console.error('ERROR', err.code ?? '', err.error ?? '', err.message, err.cause?.message ?? '');
  res.status(500).send(page('Something went wrong', '<p>Check that Keycloak is running, then <a href="/">try again</a>. Details are in the shop logs.</p>'));
});

app.listen(3001, () => console.log('Shop ready on http://localhost:3001'));
