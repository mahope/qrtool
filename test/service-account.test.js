'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startService } = require('./helpers/service');

const linkIn = mail => /\/login\/[\w-]+/.exec(mail.text)[0];

test('login link: opening it does not use it, pressing the button does, once', async t => {
    const s = await startService(t);
    await s.request('/login', { data: { email: ' Owner@Example.com ', lang: 'da' } });
    assert.equal(s.mails[0].to, 'owner@example.com');
    const link = linkIn(s.mails[0]);
    assert.equal((await s.request(link)).status, 200);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM accounts').get().n, 0, 'no account before the link is used');
    const used = await s.request(link, { data: {} });
    assert.equal(used.location, '/konto');
    assert.match(used.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
    const again = await s.request(link, { data: {} });
    assert.equal(again.status, 410);
    assert.equal(again.headers.get('set-cookie'), null);
});

test('login link: expires after 15 minutes, and only hashes are stored', async t => {
    const s = await startService(t);
    await s.request('/login', { data: { email: 'owner@example.com', lang: 'en' } });
    const link = linkIn(s.mails[0]);
    assert.doesNotMatch(JSON.stringify(s.db.prepare('SELECT * FROM login_tokens').all()), new RegExp(link.split('/').at(-1)));
    s.time += 15 * 60 * 1000;
    assert.equal((await s.request(link, { data: {} })).status, 410);
});

test('login link: a made-up one is refused while somebody else\'s is waiting', async t => {
    const s = await startService(t);
    await s.request('/login', { data: { email: 'owner@example.com', lang: 'da' } });
    const madeUp = `/login/${'A'.repeat(43)}`;
    assert.equal((await s.request(madeUp)).status, 410);
    assert.equal((await s.request(madeUp, { data: {} })).status, 410);
    assert.equal((await s.request(linkIn(s.mails[0]))).status, 200);
});

test('login: the answer does not reveal whether an address has an account', async t => {
    const s = await startService(t);
    await s.login('known@example.com');
    const known = await s.request('/login', { data: { email: 'known@example.com' } });
    const unknown = await s.request('/login', { data: { email: 'other@example.com' } });
    assert.equal(known.status, unknown.status);
    assert.equal(known.text.replace('known@', ''), unknown.text.replace('other@', ''));
});

test('login: bad addresses are refused and requests are limited', async t => {
    const s = await startService(t);
    for (const email of ['', 'a', 'a@b', 'a b@example.com', 'a@example.com\r\nRCPT TO:<x@example.com>', 'a<b@example.com']) {
        assert.equal((await s.request('/login', { data: { email } })).status, 400, email);
    }
    const ask = (email, ip) => s.request('/login', { data: { email }, headers: { 'X-Forwarded-For': ip } });
    for (let i = 0; i < 20; i++) assert.equal((await ask(`a${i}@example.com`, '192.0.2.1')).status, 200);
    assert.equal((await ask('b@example.com', '192.0.2.1')).status, 429);
    assert.equal(s.mails.length, 20);
    assert.equal((await ask('b@example.com', '192.0.2.2')).status, 200);
    s.time += 60 * 60 * 1000;
    assert.equal((await ask('b@example.com', '192.0.2.1')).status, 200);
});

test('login: asking for links to someone else\'s address never locks them out', async t => {
    const s = await startService(t);
    const ask = ip => s.request('/login', { data: { email: 'owner@example.com' }, headers: { 'X-Forwarded-For': ip } });
    const minutes = n => { s.time += n * 60 * 1000; };
    for (let i = 0; i < 5; i++) {
        assert.equal((await ask(`192.0.2.${i}`)).status, 200);
        minutes(2);
    }
    minutes(4); // 14 minutes after the first link
    const refused = await ask('198.51.100.1');
    assert.equal(refused.status, 429);
    assert.match(refused.text, /owner@example\.com/);
    assert.equal(s.mails.length, 5, 'the number of mails is still limited');
    for (const mail of s.mails) assert.equal((await s.request(linkIn(mail), { data: {} })).location, '/konto');
    minutes(1); // the first link would have expired now, so a new one can be sent
    assert.equal((await ask('198.51.100.1')).status, 200);
});

test('login: a mail that was not sent does not count towards the limit', async t => {
    const s = await startService(t);
    const ask = (i = 9) => s.request('/login', { data: { email: 'owner@example.com' }, headers: { 'X-Forwarded-For': `192.0.2.${i}` } });
    s.mailDown = true;
    for (let i = 0; i < 6; i++) assert.equal((await ask()).status, 500);
    s.mailDown = false;
    for (let i = 0; i < 5; i++) assert.equal((await ask(i)).status, 200);
    assert.equal((await ask()).status, 429);
});

test('login: a refusal does not claim links were sent while they are still on their way', { timeout: 5000 }, async t => {
    const s = await startService(t);
    let network = 0;
    const ask = (lang = 'da') => s.request('/login', { data: { email: 'owner@example.com', lang }, headers: { 'X-Forwarded-For': `192.0.2.${network += 1}` } });
    // Starts 5 requests and resolves once all of them wait for the mail server.
    const hang = async () => {
        const releases = [];
        let allWaiting;
        const waiting = new Promise(resolve => { allWaiting = resolve; });
        s.mailHang = { then: resolve => { if (releases.push(resolve) === 5) allWaiting(); } };
        const answers = Array.from({ length: 5 }, () => ask());
        await waiting;
        return {
            one: async () => { releases.shift()(); return (await Promise.race(answers)).status; },
            all: async () => { releases.forEach(release => release()); return (await Promise.all(answers)).map(answer => answer.status); }
        };
    };

    s.mailDown = true;
    const failing = await hang();
    for (const [lang, sending, sent] of [['da', /ved at sende/, /Vi har sendt/], ['en', /still sending/, /We have sent/]]) {
        const refused = await ask(lang);
        assert.equal(refused.status, 429);
        assert.match(refused.text, sending);
        assert.doesNotMatch(refused.text, sent);
    }
    assert.deepEqual(await failing.all(), Array(5).fill(500));

    s.mailDown = false;
    const delivering = await hang();
    assert.match((await ask()).text, /ved at sende/);
    // One mail has arrived, but the other four are still on their way.
    assert.equal(await delivering.one(), 200);
    assert.match((await ask()).text, /ved at sende/);
    assert.deepEqual(await delivering.all(), Array(5).fill(200));
    const refused = await ask();
    assert.equal(refused.status, 429);
    assert.match(refused.text, /Vi har sendt flere links/);
    assert.equal(s.mails.length, 5);
});

test('forms from other sites are refused', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id } = await s.createCode(cookie);
    for (const Origin of ['https://evil.example.net', 'null']) {
        const answer = await s.request(`/konto/koder/${id}/slet`, { cookie, data: { confirm: '1' }, headers: { Origin } });
        assert.equal(answer.status, 403, Origin);
    }
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM codes').get().n, 1);
});

test('sessions: pages need one, logout ends it, and it expires', async t => {
    const s = await startService(t);
    assert.equal((await s.request('/konto')).location, '/');
    const cookie = await s.login('owner@example.com');
    assert.equal((await s.request('/konto', { cookie })).status, 200);
    await s.request('/logud', { cookie, data: {} });
    assert.equal((await s.request('/konto', { cookie })).location, '/');
    const second = await s.login('owner@example.com');
    s.time += 30 * 86400 * 1000;
    assert.equal((await s.request('/konto', { cookie: second })).location, '/');
});

test('the session cookie is Secure and host-bound on https', async t => {
    const s = await startService(t, { BASE_URL: 'https://konto.example.com' });
    const headers = { Origin: 'https://konto.example.com' };
    await s.request('/login', { data: { email: 'a@example.com' }, headers });
    const answer = await s.request(linkIn(s.mails[0]), { data: {}, headers });
    assert.match(answer.headers.get('set-cookie'), /^__Host-qrtool=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
});

test('deleting the account waits for the subscription to end and then removes everything', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { slug } = await s.createCode(cookie);
    await s.request(`/k/${slug}`);
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 409);
    await s.setSubscription('unpaid'); // could still charge
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 409);
    await s.setSubscription('canceled');
    assert.equal((await s.request('/konto/slet', { cookie, data: {} })).status, 400);
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 303);
    for (const table of ['accounts', 'sessions', 'subscriptions', 'codes', 'scans', 'login_tokens']) {
        assert.equal(s.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0, table);
    }
    assert.equal((await s.request(`/k/${slug}`)).status, 410);
    assert.equal((await s.event('customer.subscription.deleted', { id: 'sub_1' })).status, 200, 'late events are harmless');
});

test('what the owner types is escaped', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id } = await s.createCode(cookie, 'https://example.com/"><script>x', '<script>alert(1)</script>');
    for (const path of ['/konto', `/konto/koder/${id}`]) {
        const { text } = await s.request(path, { cookie });
        assert.doesNotMatch(text, /<script>/);
        assert.match(text, /&lt;script&gt;alert\(1\)/);
    }
});

test('an error shows a page and logs no login token', async t => {
    const s = await startService(t);
    await s.request('/login', { data: { email: 'a@example.com' } });
    const link = linkIn(s.mails[0]);
    s.db.exec('DROP TABLE login_tokens');
    const answer = await s.request(link);
    assert.equal(answer.status, 500);
    assert.match(answer.text, /Noget gik galt/);
    assert.equal(s.logs.length, 1);
    assert.doesNotMatch(s.logs[0], new RegExp(link.split('/').at(-1)));
});

test('unknown paths and files outside the static list give 404', async t => {
    const s = await startService(t);
    for (const path of ['/findes-ikke', '/static/..%2fconfig.js', '/static/constructor', '/static/config.js']) {
        assert.equal((await s.request(path)).status, 404, path);
    }
    assert.equal((await s.request('/health')).text, 'ok');
    assert.equal((await s.request('/static/service.css')).status, 200);
});
