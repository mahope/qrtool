'use strict';

// A customer of the service, for check.js and the tests: logs in with the mailed link, buys, makes a code and changes it. Everything goes over
// HTTP, as in a browser. Throws what went wrong. Stripe is check-stripe.js.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const nameOf = email => crypto.createHash('sha256').update(email).digest('hex').slice(0, 12);

const ask = (origin, url, { data, body, headers = {}, cookie } = {}) => new Promise((resolve, reject) => {
    const sent = data ? new URLSearchParams(data).toString() : body;
    const asking = http.request(origin + url, {
        method: sent === undefined ? 'GET' : 'POST', agent: false, timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0 (iPhone)', ...(data && { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin }), ...(cookie && { Cookie: cookie }), ...headers }
    }, async answer => {
        let text = '';
        try { for await (const chunk of answer) text += chunk; } catch { /* what came is judged */ }
        resolve({ status: answer.statusCode, location: answer.headers.location, cookie: answer.headers['set-cookie']?.[0].split(';')[0], text });
    });
    asking.on('timeout', () => asking.destroy(new Error(`no answer to ${url}`)));
    asking.on('error', reject);
    asking.end(sent);
});

function expect(what, got, status, location = /^/) {
    if (got.status !== status || !location.test(got.location || '')) throw new Error(`${what} gave ${got.status} ${got.location || ''}`);
    return got;
}

// mails: the folder the service writes its mails in. secret: of the webhook.
async function logIn(origin, mails, email) {
    const before = new Set(fs.readdirSync(mails));
    expect('asking for a login', await ask(origin, '/login', { data: { email, lang: 'da' } }), 200);
    const made = fs.readdirSync(mails).filter(name => name.endsWith('.txt') && !before.has(name)).map(name => fs.readFileSync(path.join(mails, name), 'utf8'));
    const link = made.map(text => /\/login\/[\w-]{43}/.exec(text)?.[0]).find(Boolean);
    if (!link) throw new Error('no mail with a login came');
    const { cookie } = expect('the login', await ask(origin, link, { data: {} }), 303);
    if (!cookie) throw new Error('the login gave no cookie');
    return cookie;
}

async function buy(origin, cookie, email, secret) {
    expect('buying', await ask(origin, '/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } }), 303, /^https:\/\/checkout\.stripe\.com\/c\/check$/);
    const event = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, type: 'customer.subscription.created', livemode: false, data: { object: { id: `sub_${nameOf(email)}` } } });
    const at = Math.floor(Date.now() / 1000);
    const sign = key => ({ 'Stripe-Signature': `t=${at},v1=${crypto.createHmac('sha256', key).update(`${at}.${event}`).digest('hex')}` });
    const refused = await ask(origin, '/stripe/webhook', { body: event, headers: sign('somebody else') });
    if (refused.status < 400) throw new Error('an event with a wrong signature was believed');
    expect('the event from Stripe', await ask(origin, '/stripe/webhook', { body: event, headers: sign(secret) }), 200);
}

// Returns the page and the slug of the new code.
async function makeCode(origin, cookie, target) {
    const { location } = expect('making a code', await ask(origin, '/konto/koder', { cookie, data: { name: 'Menu', target } }), 303, /^\/konto\/koder\/\d+$/);
    const { text } = expect('the page of the code', await ask(origin, location, { cookie }), 200);
    const slug = /\/k\/([a-z0-9]+)/.exec(text)?.[1];
    if (!slug) throw new Error('the page of the code has no address');
    return { page: location, slug };
}
const change = async (origin, cookie, page, target) => expect('changing the code', await ask(origin, page, { cookie, data: { name: 'Menu', target } }), 303);
async function scan(origin, slug, target) {
    const got = await ask(origin, `/k/${slug}`);
    if (got.status !== 302 || got.location !== target) throw new Error(`the scan gave ${got.status} ${got.location || ''}`);
}

module.exports = { ask, buy, change, logIn, makeCode, nameOf, scan };
