'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { withoutSync } = require('../service/db');
const { startService } = require('./helpers/service');
const { parseTarget } = require('../service/safety');

test('a scan redirects to the target and is counted once per day bucket', async t => {
    const s = await startService(t);
    const { id, slug } = await s.createCode(await s.subscriber(), 'https://example.com/menu?a=1&b=2');
    const first = await s.request(`/k/${slug}`);
    assert.equal(first.status, 302);
    assert.equal(first.location, 'https://example.com/menu?a=1&b=2');
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(first.headers.get('set-cookie'), null);
    await s.request(`/k/${slug}`);
    s.time = Date.UTC(2027, 0, 15, 23, 30); // already 16 January in Copenhagen
    await s.request(`/k/${slug}`);
    assert.deepEqual(s.db.prepare('SELECT day, count FROM scans WHERE code_id = ? ORDER BY day').all(id).map(r => ({ ...r })),
        [{ day: '2027-01-15', count: 2 }, { day: '2027-01-16', count: 1 }]);
});

test('link previews, prefetches and HEAD requests redirect without being counted', async t => {
    const s = await startService(t);
    const { id, slug } = await s.createCode(await s.subscriber());
    for (const options of [{ method: 'HEAD' }, { headers: { 'User-Agent': 'facebookexternalhit/1.1' } }, { headers: { 'Sec-Purpose': 'prefetch' } }]) {
        assert.equal((await s.request(`/k/${slug}`, options)).status, 302);
    }
    assert.equal(s.scans(id), 0);
});

test('nothing about the person scanning is stored', async t => {
    const s = await startService(t);
    const { slug } = await s.createCode(await s.subscriber());
    await s.request(`/k/${slug}`, { headers: { 'X-Forwarded-For': '203.0.113.77', 'User-Agent': 'UniquePhone/9', Referer: 'https://ref.example.org/' } });
    const tables = s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    const dump = JSON.stringify(tables.map(({ name }) => s.db.prepare(`SELECT * FROM "${name}"`).all()));
    assert.match(dump, /example\.com\/menu/);
    assert.doesNotMatch(dump, /203\.0\.113\.77|UniquePhone|ref\.example/);
    assert.deepEqual(s.logs, []);
});

test('a scan still redirects when it cannot be counted', async t => {
    const s = await startService(t);
    const { slug } = await s.createCode(await s.subscriber());
    s.db.exec("CREATE TRIGGER full BEFORE INSERT ON scans BEGIN SELECT raise(ABORT, 'disk full'); END");
    assert.equal((await s.request(`/k/${slug}`)).status, 302);
    assert.match(s.logs[0], /scan not counted/);
});

test('only the scan count skips the wait for the disk', async t => {
    const s = await startService(t);
    const level = () => s.db.prepare('PRAGMA synchronous').get().synchronous; // 1 is NORMAL, 2 is FULL
    const levels = {}; // table -> the level in force while a row was written to it
    s.db.function('note_level', table => { levels[table] = level(); });
    for (const table of ['codes', 'scans']) {
        s.db.exec(`CREATE TEMP TRIGGER note_${table} BEFORE INSERT ON ${table} BEGIN SELECT note_level('${table}'); END`);
    }
    const { id, slug } = await s.createCode(await s.subscriber());
    await s.request(`/k/${slug}`);
    assert.equal(s.scans(id), 1);
    assert.deepEqual(levels, { codes: 2, scans: 1 });
    assert.equal(level(), 2);
    assert.throws(() => withoutSync(s.db, () => { throw new Error('disk full'); }), /disk full/);
    assert.equal(level(), 2);
});

test('changing the target keeps the printed address and its count', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie);
    await s.request(`/k/${slug}`);
    const saved = await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'Menu', target: 'example.org/ny' } });
    assert.equal(saved.status, 303);
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.org/ny');
    assert.equal(s.scans(id), 2);
});

test('one account cannot see, change or delete another account\'s code', async t => {
    const s = await startService(t);
    const { id, slug } = await s.createCode(await s.subscriber());
    const stranger = await s.login('stranger@example.com');
    assert.equal((await s.request(`/konto/koder/${id}`, { cookie: stranger })).status, 404);
    assert.equal((await s.request(`/konto/koder/${id}/qr.svg`, { cookie: stranger })).status, 404);
    // 404 for every write as well, whatever the stranger's own subscription is
    assert.equal((await s.request(`/konto/koder/${id}`, { cookie: stranger, data: { name: 'x', target: 'https://evil.example.net' } })).status, 404);
    assert.equal((await s.request(`/konto/koder/${id}/slet`, { cookie: stranger, data: { confirm: '1' } })).status, 404);
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/menu');
});

test('codes need a subscription, and the limit holds', async t => {
    const s = await startService(t);
    const visitor = await s.login('new@example.com');
    assert.equal((await s.createCode(visitor)).answer.status, 403);
    const cookie = await s.subscriber();
    for (let i = 0; i < 3; i++) assert.equal((await s.createCode(cookie)).answer.status, 303);
    assert.equal((await s.createCode(cookie)).answer.status, 400);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM codes').get().n, 3);
});

test('a deleted code says so and its address is never reused', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie);
    assert.equal((await s.request(`/konto/koder/${id}/slet`, { cookie, data: {} })).status, 400);
    assert.equal((await s.request(`/konto/koder/${id}/slet`, { cookie, data: { confirm: '1' } })).status, 303);
    const answer = await s.request(`/k/${slug}`);
    assert.equal(answer.status, 410);
    assert.match(answer.text, /Koden er slettet/);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM retired_slugs WHERE slug = ?').get(slug).n, 1);
    assert.equal((await s.request('/k/2222222')).status, 404);
});

test('targets: only public web addresses are accepted', () => {
    const own = ['go.qrtool.dk', 'localhost:3000'];
    const accepted = {
        'example.com': 'https://example.com/', ' https://example.com/å ': 'https://example.com/%C3%A5', 'example.com:8443/x': 'https://example.com:8443/x',
        'http://example.com/a?b=c#d': 'http://example.com/a?b=c#d'
    };
    for (const [input, url] of Object.entries(accepted)) assert.deepEqual(parseTarget(input, own), { url }, input);
    const refused = {
        '': 'targetMissing', 'javascript:alert(1)': 'targetProtocol', 'data:text/html,x': 'targetProtocol', 'ftp://example.com': 'targetProtocol',
        'https://user:pw@example.com': 'targetInvalid', 'http://127.0.0.1/': 'targetInvalid', 'http://2130706433/': 'targetInvalid',
        'http://[::1]/': 'targetInvalid', 'http://localhost/': 'targetInvalid', 'http://nas.local/': 'targetInvalid', 'https://': 'targetInvalid',
        'https://go.qrtool.dk/k/abcdefg': 'targetLoop', 'https://go.qrtool.dk./k/abcdefg': 'targetLoop', 'http://localhost.:3000/': 'targetInvalid', 'https://bit.ly/x': 'targetShortener', 'https://bit.ly./x': 'targetShortener'
    };
    for (const [input, error] of Object.entries(refused)) assert.deepEqual(parseTarget(input, own), { error }, input);
    assert.deepEqual(parseTarget(`https://example.com/${'a'.repeat(2000)}`, own), { error: 'targetTooLong' });
});

test('a phone with "bot" in its brand is counted, a crawler is not', async t => {
    const s = await startService(t);
    const { id, slug } = await s.createCode(await s.subscriber());
    const scan = agent => s.request(`/k/${slug}`, { headers: { 'User-Agent': agent } });
    await scan('Mozilla/5.0 (Linux; Android 14; CUBOT P80) Chrome/130');
    assert.equal(s.scans(id), 1);
    for (const agent of ['Googlebot/2.1', 'bingbot/2.0', 'Twitterbot/1.0']) await scan(agent);
    assert.equal(s.scans(id), 1);
});

test('the numbers are the code\'s own, and the last 30 days are listed newest first', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id } = await s.createCode(cookie);
    const other = await s.createCode(cookie);
    const add = s.db.prepare('INSERT INTO scans (code_id, day, count) VALUES (?, ?, ?)');
    // The clock says 15 January, so 17 December is the 30th day and 16 December is too old.
    for (const row of [[id, '2026-12-16', 100], [id, '2026-12-17', 5], [id, '2027-01-10', 7], [other.id, '2027-01-12', 1000]]) add.run(...row);
    s.time += 1000;
    const newest = await s.createCode(cookie);
    const token = await s.appLogin();
    assert.deepEqual((await s.api('GET', `/codes/${id}/scans`, { token })).json,
        { days: [{ day: '2027-01-10', count: 7 }, { day: '2026-12-17', count: 5 }], total: 112, recent: 12 });
    assert.deepEqual((await s.api('GET', '/codes', { token })).json.codes.map(code => [code.id, code.scans]), [[newest.id, 0], [other.id, 1000], [id, 112]]);
});

test('a code needs a name of at most 80 characters', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    for (const [name, status] of [['', 400], ['   ', 400], ['x'.repeat(81), 400], ['x'.repeat(80), 303]]) {
        assert.equal((await s.createCode(cookie, 'https://example.com/a', name)).answer.status, status, `${name.length} characters`);
    }
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM codes').get().n, 1);
});
