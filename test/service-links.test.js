'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { loadConfig } = require('../service/config');
const { isPublicAddress, readRedirect } = require('../service/links');
const { ENV, startService, until } = require('./helpers/service');

// Google's own test address, never a real scam.
const BAD = 'http://testsafebrowsing.appspot.com/s/malware.html';
const SHORT = 'https://bit.ly/abc';
const HOUR = 60 * 60 * 1000;
const ON = { LINK_CHECK: '1' };
const NONE = { result: 'none', warning: null, redirect: null };
const UNSEEN = { result: 'unknown', warning: null, redirect: { pointsTo: null } };

const start = (t, env, options) => startService(t, { ...ON, ...env }, options);
const JSON_TYPE = { 'Content-Type': 'application/json' };
const check = (s, url, ip = '192.0.2.1') => s.api('POST', '/links/check', { body: { url }, headers: { ...JSON_TYPE, 'X-Forwarded-For': ip } });
const answer = async (s, url, ip) => {
    const { status, json } = await check(s, url, ip);
    assert.equal(status, 200, JSON.stringify(json));
    return json;
};

test('link check: off unless LINK_CHECK is 1, and off without a key instead of stopping the service', async t => {
    for (const env of [{}, { LINK_CHECK: '0' }, { LINK_CHECK: '1', WEB_RISK_API_KEY: '' }]) {
        const s = await startService(t, env);
        const { status, json } = await check(s, 'https://example.com/');
        assert.equal(status, 404);
        assert.equal(json.error.code, 'not_found');
        assert.deepEqual(s.webRiskCalls, []);
    }
    assert.throws(() => loadConfig({ ...ENV, ...ON, LINK_CHECK_DAILY: 'many' }), /LINK_CHECK_DAILY/);
});

test('link check: the default daily limit leaves room for the dynamic codes in the free 100,000 a month', () => {
    const { daily } = loadConfig({ ...ENV, ...ON }).linkCheck;
    assert.ok(daily * 31 <= 80000, `${daily} a day`);
});

test('link check: a clean and a bad address, without a login', async t => {
    const s = await start(t);
    s.threats.set(BAD, 'MALWARE');
    s.expireTime = '2027-01-15T12:05:00.123456789Z';
    assert.deepEqual(await answer(s, 'https://example.com/menu?table=4'), NONE);
    assert.deepEqual(await answer(s, BAD), {
        result: 'warning', warning: { type: 'malware', source: 'google', expiresAt: '2027-01-15T12:05:00.123Z' }, redirect: null
    });
    assert.deepEqual(s.webRiskCalls, ['https://example.com/menu?table=4', BAD]);
});

test('link check: without an expiry from Google the warning lasts 30 minutes, and one that has expired is not shown', async t => {
    const s = await start(t);
    s.threats.set(BAD, 'SOCIAL_ENGINEERING');
    assert.equal((await answer(s, BAD)).warning.expiresAt, new Date(s.time + HOUR / 2).toISOString());
    s.time += HOUR;
    s.expireTime = new Date(s.time - 1).toISOString();
    assert.equal((await answer(s, BAD)).result, 'unknown');
});

test('link check: a warning is reused until it expires, and a clean answer never is', async t => {
    const s = await start(t);
    s.threats.set(BAD, 'MALWARE');
    s.expireTime = new Date(s.time + 5 * 60 * 1000).toISOString();
    await answer(s, BAD);
    await answer(s, BAD);
    assert.equal(s.webRiskCalls.length, 1);
    s.time += 5 * 60 * 1000;
    s.threats.clear();
    assert.deepEqual(await answer(s, BAD), NONE);
    s.threats.set(BAD, 'MALWARE');
    s.expireTime = undefined;
    assert.equal((await answer(s, BAD)).result, 'warning');
    assert.equal(s.webRiskCalls.length, 3);
});

test('link check: a login and what comes after # never reach Google', async t => {
    const s = await start(t);
    await answer(s, 'https://user:secret@example.com/a#token');
    s.redirects.set(SHORT, 'https://user:secret@example.com/b#token');
    assert.equal((await answer(s, SHORT)).redirect.pointsTo, 'https://example.com/b');
    assert.deepEqual(s.webRiskCalls, ['https://example.com/a', SHORT, 'https://example.com/b']);
});

test('link check: what the phone should not send is refused and not passed on', async t => {
    const s = await start(t);
    const refused = ['', 'example.com', 'ftp://example.com/', 'javascript:alert(1)', 'http://localhost/', 'http://printer/', 'http://./', 'http://nas.local/', 'http://nas.local./', 'http://nas.local../', 'http://nas.localdomain/', 'http://nas.home/', 'http://nas.corp/', 'http://1.0.0.10.in-addr.arpa/',
        'http://router.lan/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://10.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://[fe80::1]/',
        'http://[::ffff:192.168.1.1]/', `https://example.com/${'a'.repeat(2000)}`, ['https://example.com/'], undefined];
    for (const [i, url] of refused.entries()) {
        const { status, json } = await check(s, url, `198.51.100.${i}`);
        assert.equal(status, 400, String(url).slice(0, 60));
        assert.equal(json.error.code, 'bad_request');
    }
    assert.deepEqual(s.webRiskCalls, []);
    assert.equal((await answer(s, 'http://8.8.8.8/')).result, 'none', 'a public address is checked');
});

test('link check: no answer from Google is never a clean answer', async t => {
    const s = await start(t);
    s.webRiskDown = true;
    assert.deepEqual(await answer(s, 'https://example.com/'), { result: 'unknown', warning: null, redirect: null });
    s.redirects.set(SHORT, 'https://example.com/');
    assert.deepEqual(await answer(s, SHORT), { ...UNSEEN, redirect: { pointsTo: 'https://example.com/' } });
});

test('link check: a slow Google gives an answer in time', async t => {
    const s = await start(t, {}, { linkDeadlineMs: 100 });
    s.beforeWebRisk = () => new Promise(() => {});
    assert.equal((await answer(s, 'https://example.com/')).result, 'unknown');
    s.threats.set(BAD, 'MALWARE');
    s.redirects.set(SHORT, BAD);
    s.beforeWebRisk = target => (target === SHORT ? new Promise(() => {}) : undefined);
    assert.equal((await answer(s, SHORT)).result, 'warning', 'what was found in time is still told');
});

// ------------------------------------------------------------------ short links

test('short link: both it and what it points to are checked, and the target is not visited', async t => {
    const s = await start(t);
    s.redirects.set(SHORT, BAD);
    s.threats.set(BAD, 'MALWARE');
    const bad = await answer(s, SHORT);
    assert.equal(bad.result, 'warning');
    assert.deepEqual(bad.redirect, { pointsTo: BAD });
    assert.deepEqual(s.visits.map(({ url }) => url), [SHORT]);
    assert.deepEqual(s.webRiskCalls.toSorted(), [BAD, SHORT].toSorted());

    s.threats.clear();
    s.threats.set(SHORT, 'SOCIAL_ENGINEERING');
    s.time += HOUR;
    assert.equal((await answer(s, SHORT)).warning.type, 'social_engineering', 'the short link itself can be known');
});

test('short link: goes through other short links, but only five', async t => {
    const s = await start(t);
    for (let i = 0; i < 6; i += 1) s.redirects.set(`https://bit.ly/${i}`, i === 5 ? 'https://example.com/' : `https://bit.ly/${i + 1}`);
    assert.deepEqual((await answer(s, 'https://bit.ly/1')).redirect, { pointsTo: 'https://example.com/' });
    assert.equal(s.visits.length, 5);
    s.visits.length = 0;
    assert.deepEqual(await answer(s, 'https://bit.ly/0'), UNSEEN);
    assert.equal(s.visits.length, 5);
});

test('short link: a ring, no redirect, an app scheme and a failure all say that it could not be seen', async t => {
    const s = await start(t);
    s.redirects.set('https://bit.ly/ring', 'https://tinyurl.com/ring');
    s.redirects.set('https://tinyurl.com/ring', 'https://bit.ly/ring');
    s.redirects.set('https://bit.ly/app', 'intent://scan/#Intent;end');
    s.redirects.set('https://bit.ly/down', () => { throw new Error('no'); });
    for (const path of ['ring', 'nothing', 'app', 'down']) assert.deepEqual(await answer(s, `https://bit.ly/${path}`), UNSEEN, path);
    assert.ok(s.visits.length < 10);
});

test('short link: a relative address is read from the short link, and only known hosts are visited', async t => {
    const s = await start(t);
    s.redirects.set('https://bit.ly/dots', 'https://example.com/');
    assert.deepEqual((await answer(s, 'https://bit.ly../dots')).redirect, { pointsTo: 'https://example.com/' }, 'with dots at the end it is the same host');
    s.visits.length = 0;
    s.redirects.set('https://bit.ly/a', '/b');
    s.redirects.set('https://bit.ly/b', 'https://bit.ly.example.com/c');
    assert.equal((await answer(s, 'https://bit.ly/a')).redirect.pointsTo, 'https://bit.ly.example.com/c');
    assert.deepEqual(await answer(s, 'https://notbit.ly/a'), NONE);
    assert.equal(s.visits.length, 2);
});

test('short link: never fetched from an address that is not public, or on another port', async t => {
    const s = await start(t);
    s.redirects.set(SHORT, 'https://example.com/');
    for (const addresses of [['127.0.0.1'], ['10.1.2.3'], ['169.254.169.254'], ['100.64.0.1'], ['93.184.215.14', '192.168.1.1'], ['::1'], ['fd00::1'], []]) {
        s.addresses.set('bit.ly', addresses);
        assert.deepEqual(await answer(s, SHORT), UNSEEN, addresses.join());
    }
    s.addresses.clear();
    assert.deepEqual(await answer(s, 'https://bit.ly:8443/abc'), UNSEEN);
    assert.deepEqual(s.visits, []);
});

test('short link: one that points into a private network is shown, but Google does not get it', async t => {
    const s = await start(t);
    s.redirects.set(SHORT, 'http://192.168.1.1/admin');
    assert.deepEqual(await answer(s, SHORT), { ...UNSEEN, redirect: { pointsTo: 'http://192.168.1.1/admin' } });
    assert.deepEqual(s.webRiskCalls, [SHORT]);
});

test('short link: DNS that changes its answer cannot move the connection', async t => {
    const s = await start(t);
    const answers = [['93.184.215.14'], ['127.0.0.1']];
    s.addresses.set('bit.ly', () => answers.shift());
    s.redirects.set(SHORT, 'https://bit.ly/two');
    s.redirects.set('https://bit.ly/two', 'https://example.com/');
    assert.deepEqual(await answer(s, SHORT), UNSEEN);
    assert.deepEqual(s.visits, [{ url: SHORT, address: '93.184.215.14' }], 'one lookup for each visit, and the second was refused');
});

test('short link: the real request goes to the address it is given, with only the headers it needs', async t => {
    const seen = [];
    const server = http.createServer((req, res) => {
        seen.push({ method: req.method, url: req.url, headers: req.headers });
        if (req.url === '/slow') return;
        res.writeHead(req.url === '/page' ? 200 : 302, { Location: Buffer.from('https://example.com/kød').toString('latin1'), 'Set-Cookie': 'a=b' }).end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    // The name does not exist, so this only works when DNS is not asked again.
    const url = path => new URL(`http://short.invalid:${server.address().port}${path}`);
    assert.equal(await readRedirect(url('/a?b=c'), '127.0.0.1', AbortSignal.timeout(2000)), 'https://example.com/kød');
    assert.equal(await readRedirect(url('/page'), '127.0.0.1', AbortSignal.timeout(2000)), null);
    assert.equal(seen[0].method, 'HEAD');
    assert.equal(seen[0].url, '/a?b=c');
    assert.deepEqual(Object.keys(seen[0].headers).toSorted(), ['accept', 'connection', 'host', 'user-agent']);
    assert.equal(seen[0].headers.host, url('/').host);
    await assert.rejects(readRedirect(url('/slow'), '127.0.0.1', AbortSignal.timeout(50)));
    // TLS is spoken for https, so a plain server is not accepted.
    await assert.rejects(readRedirect(new URL(url('/a').href.replace('http:', 'https:')), '127.0.0.1', AbortSignal.timeout(2000)));
});

test('short link: a slow server or slow DNS gives an answer in time', async t => {
    const s = await start(t, {}, { linkDeadlineMs: 100 });
    s.redirects.set(SHORT, () => new Promise(() => {}));
    s.addresses.set('tinyurl.com', () => new Promise(() => {}));
    assert.deepEqual(await answer(s, SHORT), UNSEEN);
    assert.deepEqual(await answer(s, 'https://tinyurl.com/x'), UNSEEN);
});

test('addresses: only the public ones', () => {
    for (const address of ['8.8.8.8', '172.15.0.1', '100.128.0.1', '2001:4860:4860::8888', '2a01:4f8::1']) assert.ok(isPublicAddress(address), address);
    for (const address of ['0.0.0.0', '10.0.0.1', '100.100.100.200', '127.9.9.9', '169.254.169.254', '172.31.0.1', '192.168.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
        '::', '::1', 'fe80::1', 'fc00::1', 'fd00:ec2::254', 'ff02::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1', '2002:a00:1::', '2001:0:a00:1::', '2001:db8::1', 'example.com', '']) {
        assert.ok(!isPublicAddress(address), address);
    }
});

// ------------------------------------------------------------------ our own codes and blocklist

test('our own code: read in the database, and not counted as a scan', async t => {
    const s = await start(t);
    const { id, slug } = await s.createCode(await s.subscriber());
    const url = `${s.origin}/k/${slug}`;
    s.webRiskCalls.length = 0;
    assert.deepEqual(await answer(s, url), { ...NONE, redirect: { pointsTo: 'https://example.com/menu' } });
    assert.deepEqual(s.webRiskCalls, ['https://example.com/menu']);
    assert.equal(s.scans(id), 0);
    assert.deepEqual(s.visits, []);

    s.redirects.set(SHORT, url);
    assert.equal((await answer(s, SHORT)).redirect.pointsTo, 'https://example.com/menu', 'also behind a short link');
    assert.deepEqual(await answer(s, `${s.origin}/k/zzzzzzz`), UNSEEN);
});

test('our own code: what we have stopped is our warning, and an old one from Google is asked about again', async t => {
    const s = await start(t);
    const { id, slug } = await s.createCode(await s.subscriber());
    const url = `${s.origin}/k/${slug}`;
    const set = (state, by, reason) => s.db.prepare('UPDATE codes SET state = ?, state_by = ?, state_reason = ? WHERE id = ?').run(state, by, reason, id);
    const ours = { type: 'blocked', source: 'qrtool', expiresAt: null };
    set('blocked', 'admin', 'fraud');
    assert.deepEqual(await answer(s, url), { result: 'warning', warning: ours, redirect: { pointsTo: null } });
    set('flagged', 'admin', 'fraud');
    assert.deepEqual((await answer(s, url)).warning, ours);
    set('flagged', 'auto', 'BLOCKLIST');
    assert.deepEqual((await answer(s, url)).warning, ours);
    set('flagged', 'auto', 'MALWARE');
    assert.equal((await answer(s, url)).result, 'none');
    s.db.prepare('INSERT INTO retired_slugs (slug, blocked) VALUES (?, 1)').run('gone234');
    assert.deepEqual((await answer(s, `${s.origin}/k/gone234`)).warning, ours);
});

test('our own code: a refused domain says nothing about the address the owner chose later', async t => {
    const s = await start(t);
    const { id, slug } = await s.createCode(await s.subscriber());
    s.db.prepare("UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = 'BLOCKLIST' WHERE id = ?").run(id);
    s.db.prepare("UPDATE codes SET target = 'https://example.com/ren' WHERE id = ?").run(id);
    assert.deepEqual(await answer(s, `${s.origin}/k/${slug}`), { ...NONE, redirect: { pointsTo: 'https://example.com/ren' } });
    // Marked by a person at an address it has left: the warning is about the code, not about the new address.
    s.db.prepare("UPDATE codes SET state = 'flagged', state_by = 'admin', state_reason = 'x' WHERE slug = ?").run(slug);
    assert.deepEqual((await answer(s, `${s.origin}/k/${slug}`)).redirect, { pointsTo: 'https://example.com/ren' }, 'marked for the address it has');
    s.db.prepare("UPDATE codes SET target = 'https://example.org/' WHERE slug = ?").run(slug);
    const { result, warning, redirect } = await answer(s, `${s.origin}/k/${slug}`);
    assert.deepEqual([result, warning.source, redirect.pointsTo], ['warning', 'qrtool', null]);
});

test('link check: a domain we refuse is our own warning and does not cost a lookup', async t => {
    const s = await start(t);
    s.db.prepare('INSERT INTO blocked_domains VALUES (?)').run('example.org');
    assert.deepEqual((await answer(s, 'https://shop.example.org/')).warning, { type: 'blocked', source: 'qrtool', expiresAt: null });
    assert.deepEqual(s.webRiskCalls, []);
});

// ------------------------------------------------------------------ limits

async function until429(s, ip) {
    for (let n = 0; n < 5000; n += 1) {
        const { status } = await check(s, 'https://example.com/', typeof ip === 'function' ? ip(n) : ip);
        if (status === 429) return n;
        assert.equal(status, 200);
    }
    return Infinity;
}

test('limits: 100 in ten minutes and 800 a day from one network', async t => {
    const s = await start(t);
    assert.equal(await until429(s, '192.0.2.1'), 100);
    assert.equal((await check(s, 'https://example.com/', '192.0.2.2')).status, 200, 'others are not affected');
    let total = 100;
    for (let round = 0; round < 8; round += 1) {
        s.time += 10 * 60 * 1000;
        total += await until429(s, '192.0.2.1');
    }
    assert.equal(total, 800);
});

test('limits: a server with a whole /48 of IPv6 is one network', async t => {
    const s = await start(t);
    const rotating = n => `2001:db8:1:${n.toString(16)}::1`;
    assert.equal(await until429(s, rotating), 200);
    assert.equal((await check(s, 'https://example.com/', '2001:db8:2:1::1')).status, 200, 'the /48 next to it');
    let total = 200;
    for (let round = 0; round < 8; round += 1) {
        s.time += 10 * 60 * 1000;
        total += await until429(s, rotating);
    }
    assert.equal(total, 1600);
});

test('limits: one network gets at most half of an hour, also when each check costs two lookups', async t => {
    const s = await start(t, { LINK_CHECK_DAILY: '50' }); // 6 an hour
    s.redirects.set(SHORT, 'https://example.com/');
    for (const n of [1, 2, 3]) await answer(s, SHORT, `2001:db8:1:${n}::1`);
    assert.equal(s.webRiskCalls.length, 3);
    assert.equal((await answer(s, 'https://example.com/', '192.0.2.9')).result, 'none', 'others can still check');
    s.time += HOUR;
    assert.equal((await answer(s, 'https://example.com/', '2001:db8:1:1::1')).result, 'none');
});

test('limits: an hour and a day end in "could not be checked", are logged once and told to the monitor', async t => {
    const s = await start(t, { LINK_CHECK_DAILY: '9' }); // 2 an hour, 1 for each network
    const cookie = await s.subscriber();
    const health = async () => {
        const { status, text } = await s.request('/health/link-check');
        return [status, text];
    };
    assert.deepEqual(await health(), [200, 'ok']);
    s.webRiskCalls.length = 0;
    const round = () => Promise.all([1, 2, 3, 4].map(n => answer(s, `https://example.com/${n}`, `192.0.2.${n}`).then(({ result }) => result)));
    assert.deepEqual((await round()).toSorted(), ['none', 'none', 'unknown', 'unknown']);
    assert.deepEqual(await health(), [503, 'the limit for the hour is reached']);
    assert.equal(s.webRiskCalls.length, 2);
    s.time += HOUR;
    assert.deepEqual(await health(), [200, 'ok']);
    for (let hour = 0; hour < 5; hour += 1) {
        await round();
        s.time += HOUR;
    }
    assert.equal(s.webRiskCalls.length, 9);
    assert.deepEqual(await health(), [503, 'the limit for the day is reached']);
    assert.equal(s.logs.filter(line => /in a day is reached/.test(line)).length, 1);

    s.threats.set(BAD, 'MALWARE');
    assert.match((await s.createCode(cookie, BAD)).answer.text, /svindel/, 'a new dynamic code is still checked');
    s.time += 24 * HOUR;
    assert.equal((await answer(s, 'https://example.com/e')).result, 'none');
    assert.deepEqual(await health(), [200, 'ok']);
});

test('health: says when Google fails again and again, without addresses, and is ok when the check is off', async t => {
    const s = await start(t);
    const health = () => s.request('/health/link-check');
    s.webRiskDown = true;
    for (const n of [1, 2]) await answer(s, `https://example.com/${n}`);
    assert.equal((await health()).status, 200, 'once or twice is nothing');
    await answer(s, 'https://example.com/3');
    const down = await health();
    assert.equal(down.status, 503);
    assert.equal(down.text, 'Web Risk does not answer');
    s.webRiskDown = false;
    await answer(s, 'https://example.com/4');
    assert.equal((await health()).status, 200);
    assert.equal((await (await startService(t)).request('/health/link-check')).status, 200);
});

test('health: a slow short link is not Google\'s fault', async t => {
    const s = await start(t, {}, { linkDeadlineMs: 200 });
    s.redirects.set(SHORT, () => new Promise(resolve => setTimeout(resolve, 150, 'https://example.com/')));
    s.beforeWebRisk = target => (target === SHORT ? undefined : new Promise(() => {}));
    for (const n of [1, 2, 3, 4]) assert.equal((await answer(s, SHORT, `192.0.2.${n}`)).result, 'unknown');
    assert.equal((await s.request('/health/link-check')).status, 200);
});

test('limits: only some at once, so a slow Google does not hold up the rest of the service', async t => {
    const s = await start(t);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    s.beforeWebRisk = () => held;
    const slow = [1, 2, 3].map(n => answer(s, `https://example.com/${n}`));
    await until(() => s.webRiskCalls.length >= 3, 'the three slow ones never asked Google');
    assert.equal((await answer(s, 'https://example.com/4')).result, 'unknown');
    assert.equal(s.webRiskCalls.length, 3);
    assert.equal((await s.request('/health')).status, 200);
    release();
    assert.deepEqual((await Promise.all(slow)).map(({ result }) => result), ['none', 'none', 'none']);
    s.beforeWebRisk = null;
    assert.equal((await answer(s, 'https://example.com/5')).result, 'none', 'the places are free again');
});

// ------------------------------------------------------------------ privacy

test('link check: the address is not in the database, the log or an answer to others', async t => {
    const s = await start(t);
    const secret = 'kvittering-8841';
    const before = s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => [name, s.db.prepare(`SELECT * FROM ${name}`).all()]);
    s.threats.set(`https://example.com/${secret}`, 'MALWARE');
    s.redirects.set(`https://bit.ly/${secret}`, () => { throw new Error(`failed at ${secret}`); });
    await answer(s, `https://example.com/${secret}`);
    await answer(s, `https://bit.ly/${secret}`);
    // What fetch and JSON.parse say when they fail can quote the address.
    s.beforeWebRisk = target => { throw new Error(`failed at ${target}`); };
    for (const n of [1, 2, 3, 4]) await answer(s, `https://example.com/${secret}/${n}`);
    await check(s, `ftp://example.com/${secret}`);
    await s.request('/api/v1/links/check', { method: 'POST', headers: JSON_TYPE, body: `{"url": "https://example.com/${secret}` });
    const after = before.map(([name]) => [name, s.db.prepare(`SELECT * FROM ${name}`).all()]);
    assert.deepEqual(after, before);
    s.logs.push((await s.request('/health/link-check')).text);
    assert.match(s.logs.join(), /no answer from Web Risk.*does not answer/, 'the failures are told');
    assert.doesNotMatch(s.logs.join('\n'), new RegExp(`${secret}|example\\.com|bit\\.ly|192\\.0\\.2`));
});

// ------------------------------------------------------------------ nothing here may stop the service

test('errors: a database that fails and answers in another form give "could not be checked", and printed codes go on', async t => {
    const s = await start(t);
    const { slug } = await s.createCode(await s.subscriber());
    const stray = [];
    const listen = error => stray.push(error);
    process.on('unhandledRejection', listen);
    t.after(() => process.off('unhandledRejection', listen));
    s.redirects.set(SHORT, () => new Promise(resolve => setTimeout(resolve, 30, 'https://example.com/')));
    const works = async why => {
        for (const url of [SHORT, 'https://example.com/', `${s.origin}/k/${slug}`]) {
            const checking = answer(s, url, `198.51.100.${stray.length + 1}`);
            assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/menu', why);
            assert.equal((await checking).result, 'unknown', `${why}: ${url}`);
        }
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(stray, [], why);
    };
    for (const body of ['', 'null', '[]', '"x"', '5', '<html>', '{"error":{"code":400}}', '{"threat":{}}', '{"threat":null}', '{"threat":{"threatTypes":[]}}', '{"threat":{"threatTypes":[5]}}',
        '{"threat":{"threatTypes":"MALWARE"}}', '{"threat":{"threatTypes":["<b>"]}}', '{"threat":{"threatTypes":["MALWARE"],"expireTime":"soon"}}', '{"something":"else"}']) {
        s.webRiskAnswer = body;
        s.time += HOUR;
        await works(body);
    }
    s.webRiskAnswer = undefined;
    s.db.exec('ALTER TABLE blocked_domains RENAME TO elsewhere');
    s.time += HOUR;
    await works('database');
    s.db.exec('ALTER TABLE elsewhere RENAME TO blocked_domains');
    assert.equal((await answer(s, SHORT)).result, 'none');
});

test('errors: the check of a dynamic code does not take an unexpected answer for a clean one', async t => {
    const s = await startService(t);
    s.webRiskAnswer = '{"threat":{"threatTypes":[]}}';
    const { id } = await s.createCode(await s.subscriber());
    assert.equal(s.db.prepare('SELECT checked_at FROM codes WHERE id = ?').get(id).checked_at, null, 'it is checked again');
    assert.match(s.logs.at(-1), /Web Risk: unexpected answer$/);
    s.webRiskAnswer = 'secret page';
    s.time += 25 * HOUR;
    await s.app.maintain();
    assert.match(s.logs.at(-1), /Web Risk: unexpected answer$/, 'what JSON.parse says would quote it');
});

test('request: only application/json, so a page elsewhere cannot use its visitors\' limits', async t => {
    const s = await start(t);
    const ask = type => s.request('/api/v1/links/check', { method: 'POST', body: '{"url":"https://example.com/"}', headers: { ...(type && { 'Content-Type': type }), Origin: 'https://elsewhere.example' } });
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', undefined, 'application/jsonp', 'text/plain; application/json']) assert.equal((await ask(type)).status, 400, type);
    assert.deepEqual(s.webRiskCalls, []);
    assert.equal((await ask('application/json; charset=utf-8')).status, 200);
});

test('short link: an endless row of interim answers is cut off', async t => {
    let sent = 0;
    const server = net.createServer(socket => {
        const write = () => {
            if (socket.destroyed) return;
            sent += 1;
            socket.write('HTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\n', () => setImmediate(write));
        };
        socket.on('error', () => {});
        socket.once('data', write);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    await assert.rejects(readRedirect(new URL(`http://short.invalid:${server.address().port}/`), '127.0.0.1', AbortSignal.timeout(20000)), /interim/);
    assert.ok(sent < 5000);
});
