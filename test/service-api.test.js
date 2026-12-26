'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { STORE_ENV, startService } = require('./helpers/service');
const { strings } = require('../service/strings');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

// An app user with a Stripe subscription bought on the site.
async function appSubscriber(s, email = 'owner@example.com') {
    const cookie = await s.subscriber(email);
    s.time += 16 * MINUTE;
    return { cookie, token: await s.appLogin(email) };
}

const verify = (s, loginId, code, ip = '192.0.2.1') => s.api('POST', '/login/verify', { body: { loginId, code }, headers: { 'X-Forwarded-For': ip } });
const ask = (s, email, ip = '192.0.2.1', lang) => s.api('POST', '/login', { body: { email, lang }, headers: { 'X-Forwarded-For': ip } });
const wrong = code => (code === '000000' ? '111111' : '000000');

test('app login: the mailed code gives a token once, and only hashes are stored', async t => {
    const s = await startService(t);
    const { status, json } = await ask(s, ' Owner@Example.com ');
    assert.equal(status, 202);
    assert.equal(json.expiresIn, 900);
    assert.equal(s.mails[0].to, 'owner@example.com');
    const code = s.codeIn(s.mails[0]);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM accounts').get().n, 0, 'no account before the code is used');
    assert.doesNotMatch(JSON.stringify(s.db.prepare('SELECT * FROM login_codes').all()), new RegExp(`${code}"|${json.loginId}`));

    const used = await verify(s, json.loginId, `${code.slice(0, 3)} ${code.slice(3)}`);
    assert.equal(used.status, 200);
    assert.equal((await s.api('GET', '/account', { token: used.json.token })).json.email, 'owner@example.com');
    assert.doesNotMatch(JSON.stringify(s.db.prepare('SELECT * FROM api_tokens').all()), new RegExp(used.json.token));

    const again = await verify(s, json.loginId, code);
    assert.equal(again.status, 410);
    assert.equal(again.json.error.code, 'code_expired');
});

test('app login: the code expires after 15 minutes', async t => {
    const s = await startService(t);
    const { json } = await ask(s, 'owner@example.com');
    s.time += 15 * MINUTE;
    assert.equal((await verify(s, json.loginId, s.codeIn(s.mails[0]))).status, 410);
});

test('app login: five wrong guesses use the code up', async t => {
    const s = await startService(t);
    const { json } = await ask(s, 'owner@example.com');
    const code = s.codeIn(s.mails[0]);
    for (let i = 0; i < 5; i++) {
        const answer = await verify(s, json.loginId, wrong(code));
        assert.equal(answer.status, 400);
        assert.equal(answer.json.error.code, 'code_wrong');
    }
    assert.equal((await verify(s, json.loginId, code)).status, 410);
});

test('app login: a code only works with the login it was sent for, so guesses do not touch the owner\'s code', async t => {
    const s = await startService(t);
    const owner = (await ask(s, 'owner@example.com')).json;
    const ownerCode = s.codeIn(s.mails[0]);
    const stranger = (await ask(s, 'owner@example.com', '198.51.100.1')).json;
    if (s.codeIn(s.mails[1]) !== ownerCode) assert.equal((await verify(s, stranger.loginId, ownerCode, '198.51.100.1')).status, 400);
    for (let i = 0; i < 5; i++) await verify(s, stranger.loginId, wrong(s.codeIn(s.mails[1])), '198.51.100.1');
    assert.equal((await verify(s, owner.loginId, ownerCode)).status, 200);
});

// Wrong guesses from as many networks as it takes. Returns how many were tried.
async function guess(s, rounds, ipOf) {
    let guesses = 0;
    for (let round = 0; round < rounds; round++) {
        if (round % 3 === 0) s.time += 15 * MINUTE; // for the limit on mails
        const { json } = await ask(s, 'owner@example.com', ipOf(round));
        for (let i = 0; i < 5 && json.loginId; i++) if ((await verify(s, json.loginId, wrong(s.codeIn(s.mails.at(-1))), ipOf(round))).status === 400) guesses++;
    }
    return guesses;
}

test('app login: one network gets 10 wrong guesses a day at an address, and the owner\'s codes still work', async t => {
    for (const ipOf of [() => '198.51.100.1', round => `2001:db8:1:${round}::1`]) {
        const s = await startService(t);
        assert.equal(await guess(s, 6, ipOf), 10, 'a /48 counts as one network');
        const refused = await ask(s, 'owner@example.com', ipOf(9));
        assert.deepEqual([refused.status, refused.json.error.code], [429, 'too_many_codes']);
        // A refused guess is not counted for everybody.
        for (let hour = 0; hour < 3; hour++) {
            s.time += 60 * MINUTE;
            const { json } = await ask(s, 'owner@example.com');
            for (let i = 0; i < 25; i++) await verify(s, json.loginId, '000000', ipOf(9));
            assert.equal((await verify(s, json.loginId, s.codeIn(s.mails.at(-1)))).status, 200);
        }
        s.time += DAY;
        assert.equal((await ask(s, 'owner@example.com', ipOf(9))).status, 202);
    }
});

test('app login: right codes do not count as guesses', async t => {
    const s = await startService(t);
    for (let i = 0; i < 65; i++) {
        s.time += 5 * MINUTE;
        assert.ok(await s.appLogin('owner@example.com'), `login ${i}`);
    }
});

test('app login: guesses across many codes and networks stop at 40 a day', async t => {
    const s = await startService(t);
    assert.equal(await guess(s, 14, round => `192.0.2.${round}`), 40);
    const refused = await ask(s, 'owner@example.com', '192.0.2.99');
    assert.equal(refused.status, 429);
    assert.equal(refused.json.error.code, 'too_many_codes');
    assert.equal(s.mails.length, 8, 'no mail with a code that cannot be used');
    assert.equal((await ask(s, 'other@example.com', '192.0.2.99')).status, 202);
    // The site is still open to the owner, and the app is the day after.
    assert.ok(await s.login('owner@example.com'));
    s.time += DAY;
    assert.ok(await s.appLogin('owner@example.com'));
});

test('app login: no more than 40 guesses in any 24 hours, also around the end of the first ones', async t => {
    const s = await startService(t);
    const begun = s.time;
    const { json } = await ask(s, 'owner@example.com', '198.51.100.1');
    assert.equal((await verify(s, json.loginId, 'x', '198.51.100.1')).status, 400);
    s.time = begun + 22 * 60 * MINUTE;
    assert.equal(await guess(s, 9, round => `192.0.2.${round}`), 39);
    s.time = begun + DAY + MINUTE;
    assert.equal(await guess(s, 3, round => `203.0.113.${round}`), 1, 'the first one no longer counts, the others do');
});

test('app login: one code sent before the daily limit was reached cannot be used to go on', async t => {
    const s = await startService(t);
    await guess(s, 5, round => `192.0.2.${round}`);
    s.time += 15 * MINUTE;
    const spare = (await ask(s, 'owner@example.com', '192.0.2.50')).json;
    const spareCode = s.codeIn(s.mails.at(-1));
    s.time -= 15 * MINUTE; // guess moves it on again
    assert.equal(await guess(s, 3, round => `192.0.2.${100 + round}`), 15);
    assert.equal((await verify(s, spare.loginId, spareCode, '192.0.2.50')).status, 429);
});

test('app login: the answer does not reveal whether an address has an account', async t => {
    const s = await startService(t);
    await s.login('known@example.com');
    const known = await ask(s, 'known@example.com');
    const unknown = await ask(s, 'other@example.com');
    assert.equal(known.status, unknown.status);
    assert.deepEqual({ ...known.json, loginId: '' }, { ...unknown.json, loginId: '' });
    const shape = headers => [...headers.keys()].sort();
    assert.deepEqual(shape(known.headers), shape(unknown.headers));
});

test('app login: shares the limits for login mails with the site, and every mail still lets the owner in', async t => {
    const s = await startService(t);
    for (let i = 0; i < 3; i++) assert.equal((await ask(s, 'owner@example.com', `192.0.2.${i}`)).status, 202);
    for (let i = 0; i < 2; i++) assert.equal((await s.request('/login', { data: { email: 'owner@example.com' } })).status, 200);
    const refused = await ask(s, 'owner@example.com', '192.0.2.9');
    assert.equal(refused.status, 429);
    assert.equal(refused.json.error.code, 'already_sent');
    assert.equal((await s.request('/login', { data: { email: 'owner@example.com' } })).status, 429);
    for (const mail of s.mails) assert.equal((await s.request(/\/login\/[\w-]+/.exec(mail.text)[0], { data: {} })).location, '/konto');

    for (let i = 0; i < 20; i++) await ask(s, `a${i}@example.com`, '203.0.113.1');
    assert.equal((await ask(s, 'b@example.com', '203.0.113.1')).json.error.code, 'too_many');
});

test('login: one network gets 3 of the 5 mails to an address, so it cannot keep the owner from a code', async t => {
    for (const ipOf of [() => '198.51.100.1', i => `2001:db8:1:${i}::1`]) {
        const s = await startService(t);
        const statuses = [];
        for (let i = 0; i < 4; i += 1) statuses.push((await ask(s, 'owner@example.com', ipOf(i))).status);
        const page = await s.request('/login', { data: { email: 'owner@example.com' }, headers: { 'X-Forwarded-For': ipOf(9) } });
        assert.deepEqual([...statuses, page.status], [202, 202, 202, 429, 429]);
        assert.match(page.text, /Vi har sendt flere links/, 'true: the three in the inbox work');
        assert.ok(await s.appLogin('owner@example.com'));
        assert.equal((await ask(s, 'other@example.com', ipOf(9))).status, 202, 'only at that address');
        // A refusal uses up nothing of the owner's, and 15 minutes later there are three more.
        assert.equal((await ask(s, 'owner@example.com')).status, 202);
        assert.equal((await ask(s, 'owner@example.com')).json.error.code, 'already_sent');
        s.time += 15 * MINUTE;
        assert.equal((await ask(s, 'owner@example.com', ipOf(9))).status, 202);
    }
});

test('login: the monitor hears when far too many mails were sent in a day, and nobody the number before that', async t => {
    const s = await startService(t);
    const health = async () => (({ status, text }) => [status, text])(await s.request('/health/logins'));
    await ask(s, 'owner@example.com');
    await s.request('/login', { data: { email: 'owner@example.com' } });
    s.mailDown = true;
    await ask(s, 'owner@example.com', '192.0.2.7');
    s.mailDown = false;
    assert.deepEqual(await health(), [200, 'ok']);
    s.time += 12 * 60 * MINUTE;
    for (let i = 0; i < 997; i += 1) await ask(s, `a${i}@example.com`, `198.51.${100 + (i >> 8)}.${i % 256}`);
    assert.deepEqual(await health(), [200, 'ok'], '999: the one that failed does not count');
    await ask(s, 'last@example.com');
    const [status, text] = await health();
    assert.deepEqual([status, text], [503, 'login mails in the last 24 hours: 1000, which is more than customers need']);
    s.time += 13 * 60 * MINUTE;
    assert.deepEqual(await health(), [200, 'ok'], 'the first two no longer count');
    await ask(s, 'one@example.com', '192.0.2.8');
    await ask(s, 'two@example.com', '192.0.2.8');
    assert.equal((await health())[0], 503, '998 of the old ones still do');
});

test('login: the number of mails is logged once a day, and never an address', async t => {
    const s = await startService(t); // 13:00 in Denmark
    const lines = () => s.logs.filter(line => line.startsWith('login mails'));
    await s.app.maintain();
    await ask(s, 'owner@example.com');
    await s.request('/login', { data: { email: 'other@example.com' } });
    s.mailDown = true;
    await ask(s, 'third@example.com');
    s.mailDown = false;
    s.time += 10 * 60 * MINUTE;
    await s.app.maintain();
    assert.deepEqual(lines(), [], 'the day is not over');
    s.time += 60 * MINUTE;
    await s.app.maintain();
    s.time += 10 * MINUTE;
    await s.app.maintain();
    const first = 'login mails in the last 24 hours: 2, counted for 11 hours since the service started';
    assert.deepEqual(lines(), [first]);
    await ask(s, 'owner@example.com');
    s.time += DAY;
    await s.app.maintain();
    s.time += DAY;
    await s.app.maintain();
    assert.deepEqual(lines(), [first, 'login mails in the last 24 hours: 0', 'login mails in the last 24 hours: 0']);
    s.time += 2 * 60 * MINUTE;
    await ask(s, 'owner@example.com');
    s.time += 22 * 60 * MINUTE;
    await s.app.maintain();
    assert.equal(lines().at(-1), 'login mails in the last 24 hours: 1');
    assert.doesNotMatch(s.logs.join(), /@|example/);
});

test('a cookie never opens the API, and a token never opens the pages', async t => {
    const s = await startService(t);
    const { cookie, token } = await appSubscriber(s);
    const cookieValue = cookie.split('=')[1];
    for (const options of [{}, { headers: { Cookie: cookie } }, { token: cookieValue }, { headers: { Cookie: `qrtool=${token}` } }, { token: 'x' },
        { headers: { Authorization: `Basic ${token}` } }]) {
        const answer = await s.api('GET', '/account', options);
        assert.equal(answer.status, 401);
        assert.equal(answer.json.error.code, 'unauthorized');
        assert.equal(answer.headers.get('www-authenticate'), 'Bearer');
    }
    for (const headers of [{ Authorization: `Bearer ${token}` }, { Cookie: `qrtool=${token}` }]) {
        assert.equal((await s.request('/konto', { headers })).location, '/');
    }
    assert.equal((await s.api('GET', '/account', { token })).status, 200);
});

test('the API sends no CORS headers and sets no cookie', async t => {
    const s = await startService(t);
    const token = await s.appLogin();
    const headers = { Origin: 'https://evil.example.net', 'Access-Control-Request-Method': 'GET' };
    for (const answer of [await s.api('GET', '/account', { token, headers }), await s.api('OPTIONS', '/account', { headers })]) {
        assert.equal([...answer.headers.keys()].filter(name => name.startsWith('access-control') || name === 'set-cookie').length, 0);
        assert.equal(answer.headers.get('cache-control'), 'no-store');
    }
    assert.equal((await s.api('OPTIONS', '/account', { headers })).status, 404);
});

test('log out ends only that token, and an unused one expires after 90 days', async t => {
    const s = await startService(t);
    const first = await s.appLogin();
    const second = await s.appLogin();
    assert.equal((await s.api('POST', '/logout', { token: first })).status, 204);
    assert.equal((await s.api('GET', '/account', { token: first })).status, 401);
    s.time += 60 * DAY;
    assert.equal((await s.api('GET', '/account', { token: second })).status, 200, 'use extends it');
    s.time += 60 * DAY;
    assert.equal((await s.api('GET', '/account', { token: second })).status, 200);
    s.time += 90 * DAY;
    assert.equal((await s.api('GET', '/account', { token: second })).status, 401);
    await s.app.maintain();
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM api_tokens').get().n, 0);
});

test('an account made by the previous version during a deploy gets its app user id at login', async t => {
    const s = await startService(t, STORE_ENV);
    s.db.prepare("INSERT INTO accounts (email, lang, created_at) VALUES ('owner@example.com', 'da', 1)").run();
    const idAfterLogin = async () => {
        const token = await s.appLogin();
        return (await s.api('GET', '/account', { token })).json.appUserId;
    };
    const id = await idAfterLogin();
    assert.match(String(id), /^[0-9a-f-]{36}$/);
    assert.equal(await idAfterLogin(), id, 'and keeps it');
});

test('the account: a Stripe subscription is reported so the app does not sell another', async t => {
    const s = await startService(t, STORE_ENV);
    const token = await s.appLogin();
    const fresh = (await s.api('GET', '/account', { token })).json;
    assert.equal(fresh.subscription, null);
    assert.equal(fresh.canSubscribe, true);
    assert.equal(fresh.canManagePayment, false);
    assert.equal(fresh.maxCodes, 3);
    assert.match(fresh.appUserId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(fresh.deletion, { allowed: true, code: null, message: null });

    s.time += 16 * MINUTE;
    await s.subscriber();
    const paying = (await s.api('GET', '/account', { token })).json;
    assert.deepEqual(paying.subscription, {
        active: true, source: 'stripe', store: null, status: 'active', plan: 'year', endsAt: new Date(s.time + 365 * DAY).toISOString(),
        renews: true, manageUrl: `${s.origin}/konto`
    });
    assert.equal(paying.canSubscribe, false);
    assert.equal(paying.deletion.code, 'delete_account_first');
    assert.equal(paying.appUserId, fresh.appUserId);

    // It gives no access, but Stripe can still charge the card.
    await s.setSubscription('unpaid');
    const unpaid = (await s.api('GET', '/account', { token })).json;
    assert.equal(unpaid.subscription.active, false);
    assert.equal(unpaid.canSubscribe, false);
    await s.setSubscription('canceled');
    const ended = (await s.api('GET', '/account', { token })).json;
    assert.equal(ended.canSubscribe, true);
    assert.equal(ended.canManagePayment, true, 'the invoices are still at Stripe');
});

test('manage: the app gets a link to the account\'s own Stripe portal, and comes back to a page that sells nothing', async t => {
    const s = await startService(t);
    const { token } = await appSubscriber(s);
    const other = await s.appLogin('other@example.com', 'en');
    s.db.prepare("UPDATE accounts SET stripe_customer_id = 'cus_other' WHERE email = 'other@example.com'").run();

    for (const [key, customer, lang, done] of [[token, 'cus_1', 'da', '/app/faerdig'], [other, 'cus_other', 'en', '/app/en/done']]) {
        const answer = await s.api('POST', '/account/manage', { token: key, body: { customer: 'cus_stranger', return_url: 'https://example.com' } });
        assert.equal(answer.status, 200);
        assert.deepEqual(answer.json, { url: 'https://billing.stripe.com/p/test' });
        assert.equal(answer.headers.get('cache-control'), 'no-store');
        const { path, params } = s.stripeCalls.at(-1);
        assert.equal(path, 'billing_portal/sessions');
        assert.deepEqual(params, { customer, locale: lang, return_url: `https://qrtool.dk${done}` });
    }
    assert.deepEqual(s.logs, []);
    assert.equal((await s.api('GET', '/account', { token })).json.subscription.manageUrl, `${s.origin}/konto`, 'older apps still get it');
});

// The stores do not let an app lead to a purchase, and the ordinary portal shows both plans with prices.
test('manage: the app gets its own portal configuration, and the account page keeps the ordinary one', async t => {
    const portals = async env => {
        const s = await startService(t, env);
        const { cookie, token } = await appSubscriber(s);
        const before = s.stripeCalls.length;
        assert.equal((await s.api('POST', '/account/manage', { token })).status, 200);
        await s.request('/konto/betaling', { cookie, data: {} });
        await s.request('/konto/abonnement', { cookie, data: { plan: 'month' } });
        return s.stripeCalls.slice(before).filter(call => call.path === 'billing_portal/sessions').map(call => call.params.configuration);
    };
    assert.deepEqual(await portals({ STRIPE_PORTAL_CONFIGURATION: 'bpc_site', STRIPE_PORTAL_CONFIGURATION_APP: 'bpc_app' }), ['bpc_app', 'bpc_site', 'bpc_site']);
    assert.deepEqual(await portals({ STRIPE_PORTAL_CONFIGURATION_APP: 'bpc_app' }), ['bpc_app', undefined, undefined]);
    assert.deepEqual(await portals({ STRIPE_PORTAL_CONFIGURATION: 'bpc_site' }), ['bpc_site', 'bpc_site', 'bpc_site'], 'without it, the app gets what it got before');
});

test('manage: needs a login and a Stripe customer, has a limit, and says when Stripe is down', async t => {
    const s = await startService(t);
    const { cookie, token } = await appSubscriber(s);
    const portals = () => s.stripeCalls.filter(call => call.path === 'billing_portal/sessions').length;
    const manage = options => s.api('POST', '/account/manage', options);

    assert.equal((await manage({})).status, 401);
    assert.equal((await manage({ headers: { Cookie: cookie } })).status, 401);
    assert.equal((await s.api('GET', '/account/manage', { token })).status, 404);
    const none = await manage({ token: await s.appLogin('new@example.com') });
    assert.equal(none.status, 409);
    assert.equal(none.json.error.code, 'nothing_to_manage');
    assert.equal(portals(), 0);

    s.stripeDown = true;
    const down = await manage({ token });
    assert.equal(down.status, 502);
    assert.equal(down.json.error.code, 'portal_down');
    assert.equal(s.logs.length, 1);
    assert.match(s.logs[0], /^customer portal not opened: Stripe POST billing_portal: 503/);
    assert.doesNotMatch(s.logs[0], /https?:|cus_1|owner@/);

    s.stripeDown = false;
    for (let i = 0; i < 19; i++) assert.equal((await manage({ token })).status, 200);
    const limited = await manage({ token });
    assert.equal(limited.status, 429);
    assert.equal(limited.json.error.code, 'too_many');
    assert.equal(portals(), 20);
    const other = await s.appLogin('other@example.com');
    s.db.prepare("UPDATE accounts SET stripe_customer_id = 'cus_other' WHERE email = 'other@example.com'").run();
    assert.equal((await manage({ token: other })).status, 200, 'the limit is per account');
    s.time += 60 * MINUTE;
    assert.equal((await manage({ token })).status, 200);
});

test('a warning on a code after the subscription ended does not ask the app\'s user to buy', async t => {
    const s = await startService(t);
    const { cookie, token } = await appSubscriber(s);
    const { id } = await s.createCode(cookie);
    s.db.prepare("UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = 'SOCIAL_ENGINEERING' WHERE id = ?").run(id);
    await s.setSubscription('canceled');
    for (const [lang, warning, buy] of [['da', /markeret som mulig svindel.*kontakt@mahope\.dk\.$/, /start abonnementet igen/], ['en', /marked as possible fraud.*kontakt@mahope\.dk\.$/, /start the subscription again/]]) {
        await s.api('PATCH', '/account', { token, body: { lang } });
        const { notice } = (await s.api('GET', `/codes/${id}`, { token })).json;
        assert.match(notice, warning);
        assert.doesNotMatch(notice, /abonnement|subscription/);
        assert.match((await s.request(`/konto/koder/${id}`, { cookie })).text, buy, 'the site still says how');
    }
});

// Every text the API can send: the notices, the errors in api.js and what accounts.js and logins.js refuse with.
test('no text from the API asks for a purchase or leads to the site', () => {
    const source = ['api', 'accounts', 'logins', 'safety', 'http', 'billing'].map(name => fs.readFileSync(path.join(__dirname, `../service/${name}.js`), 'utf8')).join('\n');
    const quoted = new Set([...source.matchAll(/'([a-z]\w+)'/g)].map(match => match[1]));
    quoted.delete('confirm'); // the query parameter, not the text confirmText
    for (const [lang, texts] of Object.entries(strings)) {
        const sent = [...quoted].map(key => [`${key}Api`, key, `${key}Text`].find(name => Object.hasOwn(texts, name))).filter(Boolean);
        for (const known of ['flaggedEndedApi', 'needSubscription', 'tooManyCodes', 'tooManyText', 'nothingToManage', 'portalDown', 'deleteStoreFirst', 'deleteStoreLeft']) assert.ok(sent.includes(known), known);
        for (const key of sent) {
            assert.doesNotMatch(texts[key], /start abonnementet|start the subscription|betal \d|pay dkk|\d kr\.|dkk \d|qrtool\.dk|browser/i, `${lang}.${key}`);
        }
    }
});

test('codes: create, list, change, count and delete, as on the pages', async t => {
    const s = await startService(t);
    const { cookie, token } = await appSubscriber(s);
    const made = await s.api('POST', '/codes', { token, body: { name: ' Menu ', target: 'example.com/a' } });
    assert.equal(made.status, 201);
    const { id, url } = made.json;
    assert.equal(made.json.name, 'Menu');
    assert.equal(made.json.target, 'https://example.com/a');
    assert.equal(made.json.state, 'active');
    assert.equal(made.json.scans, 0);

    const path = new URL(url).pathname;
    assert.equal((await s.request(path)).location, 'https://example.com/a');
    const renamed = await s.api('PATCH', `/codes/${id}`, { token, body: { name: 'Kort' } });
    assert.equal(renamed.json.target, 'https://example.com/a');
    assert.equal((await s.api('PATCH', `/codes/${id}`, { token, body: { target: 'https://example.com/b' } })).json.name, 'Kort');
    assert.equal((await s.request(path)).location, 'https://example.com/b');

    const scans = await s.api('GET', `/codes/${id}/scans`, { token });
    assert.deepEqual(scans.json, { days: [{ day: '2027-01-15', count: 2 }], total: 2, recent: 2 });
    assert.deepEqual((await s.api('GET', '/codes', { token })).json.codes.map(code => [code.id, code.scans]), [[id, 2]]);
    assert.match((await s.request('/konto', { cookie })).text, /Kort/);

    assert.equal((await s.api('DELETE', `/codes/${id}`, { token })).json.error.code, 'confirm_missing');
    assert.equal((await s.api('DELETE', `/codes/${id}?confirm=1`, { token })).status, 204);
    assert.equal((await s.request(path)).status, 410);
});

test('one account cannot see, change or delete another account\'s code through the API', async t => {
    const s = await startService(t);
    const { token } = await appSubscriber(s);
    const { id } = (await s.api('POST', '/codes', { token, body: { name: 'Menu', target: 'https://example.com/a' } })).json;
    const other = await s.appLogin('other@example.com');
    const missing = await s.api('GET', '/codes/999', { token: other });
    for (const [method, path, body] of [['GET', `/codes/${id}`], ['GET', `/codes/${id}/scans`], ['PATCH', `/codes/${id}`, { name: 'x' }], ['DELETE', `/codes/${id}?confirm=1`]]) {
        const answer = await s.api(method, path, { token: other, body });
        assert.equal(answer.status, 404, `${method} ${path}`);
        assert.deepEqual(answer.json, missing.json, 'the same answer as for a code that does not exist');
    }
    assert.deepEqual((await s.api('GET', '/codes', { token: other })).json.codes, []);
    assert.equal((await s.api('GET', `/codes/${id}`, { token })).json.name, 'Menu');
});

test('without a subscription the app can see and delete codes, not change them or see numbers', async t => {
    const s = await startService(t);
    const { token } = await appSubscriber(s);
    const { id, url } = (await s.api('POST', '/codes', { token, body: { name: 'Menu', target: 'https://example.com/a' } })).json;
    await s.setSubscription('canceled');
    assert.equal((await s.request(new URL(url).pathname)).status, 302, 'a printed code always works');
    assert.equal((await s.api('GET', `/codes/${id}`, { token })).json.scans, null);
    assert.equal((await s.api('GET', '/codes', { token })).json.codes[0].scans, null);
    for (const [method, path, body] of [['GET', `/codes/${id}/scans`], ['PATCH', `/codes/${id}`, { name: 'x' }], ['POST', '/codes', { name: 'x', target: 'https://example.com' }]]) {
        const answer = await s.api(method, path, { token, body });
        assert.equal(answer.status, 403);
        assert.equal(answer.json.error.code, 'need_subscription');
    }
    assert.equal((await s.api('DELETE', `/codes/${id}?confirm=1`, { token })).status, 204);
});

test('the API has the same abuse checks and limits as the pages', async t => {
    const s = await startService(t);
    const { token } = await appSubscriber(s);
    s.threats.set('https://bad.example.com/', 'MALWARE');
    const create = target => s.api('POST', '/codes', { token, body: { name: 'x', target } });
    for (const [target, code] of [['https://bad.example.com', 'target_threat'], ['https://bit.ly/x', 'target_shortener'], ['http://127.0.0.1/', 'target_invalid'],
        ['javascript:alert(1)', 'target_protocol'], ['', 'target_missing'], [`${s.origin}/k/abc`, 'target_invalid']]) {
        const answer = await create(target);
        assert.equal(answer.status, 400, target);
        assert.equal(answer.json.error.code, code, target);
    }
    for (let i = 0; i < 3; i++) assert.equal((await create(`https://example.com/${i}`)).status, 201);
    const full = await create('https://example.com/4');
    assert.equal(full.status, 409);
    assert.equal(full.json.error.code, 'max_reached');
    assert.match(full.json.error.message, /3 koder/);

    const [{ id }] = (await s.api('GET', '/codes', { token })).json.codes;
    s.db.prepare("UPDATE codes SET state = 'blocked' WHERE id = ?").run(id);
    assert.match((await s.api('GET', `/codes/${id}`, { token })).json.notice, /spærret/);
    assert.equal((await s.api('PATCH', `/codes/${id}`, { token, body: { name: 'x' } })).json.error.code, 'blocked_notice');
    assert.equal((await s.api('DELETE', `/codes/${id}?confirm=1`, { token })).json.error.code, 'delete_blocked');
});

test('without a Web Risk key a PATCH lifts only a blocklist warning, and the notice says so', async t => {
    const s = await startService(t, { WEB_RISK_API_KEY: '' });
    const { token } = await appSubscriber(s);
    const target = 'https://shop.example.net/';
    const { id } = (await s.api('POST', '/codes', { token, body: { name: 'x', target } })).json;
    const flag = reason => s.db.prepare("UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = ? WHERE id = ?").run(reason, id);
    const patch = async body => {
        const answer = await s.api('PATCH', `/codes/${id}`, { token, body });
        assert.equal(answer.status, 200);
        return answer.json;
    };
    flag('MALWARE');
    for (const body of [{ name: 'y' }, { target }, { target: 'https://example.com/ren' }, { target }]) {
        const code = await patch(body);
        assert.equal(code.state, 'flagged', JSON.stringify(body));
        assert.match(code.notice, /Advarslen bliver stående/);
        assert.doesNotMatch(code.notice, /gem den samme adresse igen|eller vælg en anden destination/);
    }
    for (const body of [{ target }, { target: 'https://example.com/ren' }]) {
        flag('BLOCKLIST');
        assert.match((await s.api('GET', `/codes/${id}`, { token })).json.notice, /gem den samme adresse igen/);
        const code = await patch(body);
        assert.equal(code.state, 'active', JSON.stringify(body));
        assert.equal(code.notice, null);
    }
});

test('errors have a status, a fixed code and a text in the user\'s language', async t => {
    const s = await startService(t);
    const english = { 'Accept-Language': 'en-GB' };
    assert.match((await s.api('GET', '/account')).json.error.message, /Log ind igen/);
    assert.match((await s.api('GET', '/account', { headers: english })).json.error.message, /Log in again/);
    const token = await s.appLogin('owner@example.com', 'en');
    assert.match((await s.api('GET', '/codes/1', { token })).json.error.message, /no longer exists/, 'the account\'s language, not the phone\'s');
    const changed = await s.api('PATCH', '/account', { token, body: { lang: 'da' } });
    assert.equal(changed.json.lang, 'da');
    assert.match((await s.api('GET', '/codes/1', { token, headers: english })).json.error.message, /findes ikke længere/);

    const raw = body => s.request('/api/v1/login', { method: 'POST', body });
    for (const body of ['', '{', '[]', 'null', '"x"', JSON.stringify({ email: ['a@example.com'] }), JSON.stringify({ email: 'a@example.com', lang: 'xx' })]) {
        const answer = await raw(body);
        assert.equal(answer.status, 400, body);
        assert.equal(JSON.parse(answer.text).error.code, 'bad_request', body);
    }
    assert.equal((await raw(JSON.stringify({ email: 'nope' }))).status, 400);
    assert.equal((await raw(`"${'x'.repeat(40000)}"`)).status, 413);
    assert.equal((await s.api('GET', '/nothing')).json.error.code, 'not_found');
    s.mailDown = true;
    const failed = await ask(s, 'a@example.com');
    assert.equal(failed.status, 500);
    assert.equal(failed.json.error.code, 'error');
    assert.doesNotMatch(s.logs.join(), /a@example/);
});

test('the API answers on the account address only', async t => {
    const s = await startService(t, { REDIRECT_BASE_URL: 'http://127.0.0.1:1' });
    const http = require('node:http');
    const ask = host => new Promise((resolve, reject) => {
        http.get(`${s.origin}/api/v1/account`, { headers: { Host: host } }, res => resolve(res.resume().statusCode)).on('error', reject);
    });
    assert.equal(await ask(new URL(s.origin).host), 401);
    assert.equal(await ask('127.0.0.1:1'), 404);
});

test('deleting the account in the app removes everything, and waits for a Stripe subscription', async t => {
    const s = await startService(t);
    const { token } = await appSubscriber(s);
    const { url } = (await s.api('POST', '/codes', { token, body: { name: 'Menu', target: 'https://example.com/a' } })).json;
    const early = await s.api('DELETE', '/account?confirm=1', { token });
    assert.equal(early.status, 409);
    assert.equal(early.json.error.code, 'delete_account_first');
    await s.setSubscription('canceled');
    assert.equal((await s.api('DELETE', '/account', { token })).json.error.code, 'confirm_missing');
    await ask(s, 'owner@example.com');
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    for (const table of ['accounts', 'api_tokens', 'sessions', 'subscriptions', 'codes', 'login_tokens', 'login_codes']) {
        assert.equal(s.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0, table);
    }
    assert.equal((await s.api('GET', '/account', { token })).status, 401);
    assert.equal((await s.request(new URL(url).pathname)).status, 410);
});
