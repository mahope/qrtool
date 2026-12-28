'use strict';

// One container takes over from another. First the door alone, against another container that is played here, and then two real containers
// on one database with customers all the time. docs/dynamic-codes.md, "Taking over without a gap".
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ask, buy, change, logIn, makeCode } = require('../starter/check-customer');
const { follow, freePort } = require('./helpers/process');

const ROOT = path.join(__dirname, '..');
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
function folder(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-door-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// ---------------------------------------------------------------- the door alone

// A line to a door, as another container sends it, and what comes back. Written out here: a container of an older version goes on doing just this.
async function say(address, line, { keep = false } = {}) {
    const socket = net.connect(address);
    socket.write(`${line}\n`);
    let text = '';
    for await (const data of socket.iterator({ destroyOnReturn: false })) { text += data; if (text.includes('\n')) break; }
    if (!keep) socket.destroy();
    return { ...JSON.parse(text.split('\n')[0]), socket };
}

async function startDoor(t) {
    const file = path.join(folder(t), 'qrtool.db');
    const port = await freePort();
    const handle = net._createServerHandle('127.0.0.1', port, 4, -1, 0);
    t.after(() => handle.close());
    const child = spawn(process.execPath, [path.join(ROOT, 'starter/door.js')], { env: { PATH: process.env.PATH, DATABASE_PATH: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe', handle.fd, 'ipc'] });
    const door = follow(t, child);
    const messages = [];
    child.on('message', what => messages.push(what));
    door.hears = async name => { await door.until(() => messages.some(what => name in what), `it says ${name}`); return messages.find(what => name in what)[name]; };
    const doors = () => fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.door')).map(name => path.join(path.dirname(file), name));
    await door.until(() => doors().length, 'it can be asked');
    const [own] = doors();
    door.send = what => child.send(what);
    door.open = async () => { child.send({ open: true }); await door.hears('open'); };
    const request = (url, options) => ask(`http://127.0.0.1:${port}`, url, options);
    // Another container: serve() is its edition.
    async function other(serve, { state = () => 'ready', version = 8 } = {}) {
        const address = `${file}.0123abcd.door`;
        const edition = http.createServer(serve);
        const seen = [];
        const server = net.createServer(socket => {
            socket.on('error', () => {});
            socket.once('data', data => {
                const at = data.indexOf(10);
                const { ask: what } = JSON.parse(data.subarray(0, at));
                seen.push(what);
                if (what === 'who') return socket.end(`${JSON.stringify({ v: 1, id: '0123abcd', state: state(), version })}\n`);
                socket.unshift(data.subarray(at + 1));
                return edition.emit('connection', socket);
            });
        });
        server.listen(address);
        await once(server, 'listening');
        t.after(() => { server.close(); edition.closeAllConnections(); });
        return { address, seen, server };
    }
    return Object.assign(door, { file, own, port, request, other, messages });
}

test('door: it says who it is, promises the database only when the starter does, and does not break on a question from later', async t => {
    const door = await startDoor(t);
    assert.deepEqual([(await say(door.own, '{"v":1,"ask":"who"}')).state], ['silent']);
    assert.equal((await say(door.own, '{"v":7,"ask":"something new","more":{"x":1}}')).unknown, true);
    const [no] = await Promise.all([say(door.own, '{"v":1,"id":"0123abcd","ask":"give"}'), door.hears('wants').then(() => door.send({ give: false, why: 'not now' }))]);
    assert.deepEqual([no.give, no.why], [false, 'not now']);
    const asked = say(door.own, '{"v":2,"id":"0123abcd","ask":"give","new":true}', { keep: true });
    await door.until(() => door.messages.filter(what => what.wants).length === 2, 'it is asked again');
    await door.open();
    const yes = await asked;
    t.after(() => yes.socket.destroy());
    assert.equal(yes.give, true);
    assert.equal((await say(door.own, '{"v":1,"ask":"who"}')).state, 'away');
    // Rubbish, and nothing at all.
    for (const text of ['x\n', '{}\n', 'null\n', `${'x'.repeat(10_000)}`]) net.connect(door.own).on('error', () => {}).end(text);
    await wait(100);
    assert.equal((await say(door.own, '{"v":1,"ask":"who"}')).state, 'away');
    // And none of it can be reached from outside.
    assert.equal((await door.request('/health')).status, 200);
});

test('door: what waited is passed on as it was, and nothing about who scans is written down', async t => {
    const door = await startDoor(t);
    await door.open();
    const got = [];
    const waiting = [
        door.request('/konto?x=%20y', { data: { name: 'æøå' }, headers: { Cookie: 'qrtool=secret', 'X-Forwarded-For': '9.9.9.9, 192.0.2.7', Host: 'konto.example.com' } }),
        door.request('/k/aaaaaaa', { headers: { 'X-Forwarded-For': '192.0.2.8' } })
    ];
    await wait(300);
    await door.other(async (req, res) => {
        let text = '';
        for await (const chunk of req) text += chunk;
        got.push({ method: req.method, url: req.url, headers: req.headers, text });
        res.writeHead(req.url === '/k/aaaaaaa' ? 302 : 200, { 'Set-Cookie': ['a=1', 'b=2'], Location: 'https://example.com/' }).end('done');
    });
    const [post, scan] = await Promise.all(waiting);
    assert.deepEqual([post.status, post.text, scan.status, scan.location], [200, 'done', 302, 'https://example.com/']);
    const first = got.find(({ method }) => method === 'POST');
    assert.deepEqual([first.url, first.text, first.headers.cookie, first.headers['x-forwarded-for'], first.headers.host], ['/konto?x=%20y', 'name=%C3%A6%C3%B8%C3%A5', 'qrtool=secret', '9.9.9.9, 192.0.2.7', 'konto.example.com']);
    assert.doesNotMatch(door.log, /192\.0\.2|9\.9\.9|aaaaaaa|secret|example/);
});

test('door: an answer that is cut off is an error for the customer at once, and only what shows something is asked for again', async t => {
    const door = await startDoor(t);
    await door.open();
    const times = {};
    await door.other((req, res) => {
        times[req.url] = (times[req.url] || 0) + 1;
        if (req.url === '/half') { res.writeHead(200, { 'Content-Length': '100' }); res.write('some'); return setTimeout(() => res.destroy(), 100); }
        if (times[req.url] === 1) return req.resume().once('end', () => res.destroy()).once('close', () => res.destroy());
        return res.end('second');
    });
    await door.until(async () => (await door.request('/konto')).status === 200, 'the other one is found');
    const at = performance.now();
    await assert.rejects(fetch(`http://127.0.0.1:${door.port}/half`).then(answer => answer.text()));
    assert.ok(performance.now() - at < 2000);
    for (const url of ['/k/aaaaaaa', '/konto/koder/1']) assert.deepEqual([(await door.request(url)).text, times[url]], ['second', 2]);
    for (const [url, options] of [['/app/login/google/callback?code=x', {}], ['/konto/abonnement', { data: { plan: 'year' } }], ['/stripe/webhook', { body: '{}' }], ['/app/login/google', {}]]) {
        const got = await door.request(url, options);
        assert.deepEqual([got.status, times[url]], [503, 1], url);
        assert.match(got.text, /vi ved ikke, om det nåede at ske/);
    }
    // The app sends a request again when it is told `waited_too_long`, and one that made a code would then make two.
    for (const url of ['/api/v1/codes', '/api/v1/login']) {
        const app = await fetch(`http://127.0.0.1:${door.port}${url}`, { method: 'POST', body: '{}', headers: { 'Accept-Language': 'en' } });
        const { error } = await app.json();
        assert.deepEqual([app.status, error.code, app.headers.get('retry-after'), times[url]], [503, 'outcome_unknown', null, 1]);
        assert.match(error.message, /do not know whether it was done/);
    }
    const page = await fetch(`http://127.0.0.1:${door.port}/konto/koder`, { method: 'POST', body: '' });
    assert.deepEqual([page.status, page.headers.get('retry-after')], [503, null]);
});

test('door: with nobody to pass on to, the printed codes are opened after a second, and the rest is told to come back', async t => {
    const door = await startDoor(t);
    await door.open();
    const codes = [['aaaaaaa', 'https://example.com/a', 'active'], ['bbbbbbb', 'https://example.com/b', 'blocked'], ['ccccccc', 'https://example.com/c', 'flagged']];
    net.connect(door.own).end(`${JSON.stringify({ v: 1, ask: 'codes', codes, retired: [['ddddddd', 0]] })}\n`);
    await door.hears('told');
    const at = performance.now();
    const scans = await Promise.all(['aaaaaaa', 'bbbbbbb', 'ccccccc', 'ddddddd', 'eeeeeee'].map(slug => door.request(`/k/${slug}`)));
    assert.deepEqual(scans.map(({ status }) => status), [302, 403, 200, 410, 404]);
    assert.equal(scans[0].location, 'https://example.com/a');
    assert.ok(performance.now() - at < 2500);
    assert.equal((await door.request('/health')).text, 'ok');
    const long = [];
    const began = performance.now();
    // Not more than 500 wait at a time, and codes are opened also then.
    const app = fetch(`http://127.0.0.1:${door.port}/api/v1/codes`, { method: 'POST', body: '{}' }).then(async answer => [answer.status, (await answer.json()).error.code, answer.headers.get('retry-after')]);
    for (let i = 0; i < 510; i++) long.push(fetch(`http://127.0.0.1:${door.port}/konto`).then(({ status }) => [status, performance.now() - began]));
    await door.until(async () => (await Promise.race([long.at(-1), wait(1).then(() => null)])) !== null, 'the last one is refused');
    assert.equal((await door.request('/k/aaaaaaa')).status, 302);
    const all = await Promise.all(long);
    assert.ok(all.every(([status]) => status === 503));
    assert.ok(all.filter(([, ms]) => ms < 5000).length >= 10, 'more than 500 wait');
    assert.ok(all.filter(([, ms]) => ms > 9000).length >= 490, 'most of them wait for ten seconds');
    assert.ok(all.every(([, ms]) => ms < 14_000));
    await door.hears('lost');
    assert.deepEqual(await app, [503, 'waited_too_long', '5']); // it was never sent on, so it can be sent again
});

test('door: how long nobody has had the database is counted from when the edition has said the last it had to say', async t => {
    const door = await startDoor(t);
    await door.open();
    await wait(1300); // the edition finishes a purchase
    net.connect(door.own).end(`${JSON.stringify({ v: 1, ask: 'codes', codes: [], retired: [] })}\n`);
    const at = performance.now();
    await door.hears('lost');
    assert.ok(performance.now() - at > 1300, `${performance.now() - at}`);
});

test('door: it does not ask for the database while nobody could find the customers a way here', async t => {
    const door = await startDoor(t);
    const { seen } = await door.other(() => {});
    fs.rmSync(door.own);
    door.send({ edition: { runsOn: [8, 9] } });
    door.send({ wait: true });
    await door.says(/no door of its own/);
    await wait(300);
    assert.ok(!seen.includes('give'));
});

test('door: it does not ask for a database that is newer than its edition, and does for an older one, which is migrated', async t => {
    for (const [version, asks] of [[10, false], [7, true]]) {
        const door = await startDoor(t);
        const { seen } = await door.other(() => {}, { version });
        door.send({ edition: { runsOn: [8, 9] } });
        door.send({ wait: true });
        if (asks) await door.until(() => seen.includes('give'), 'it asks for it');
        else assert.match(await door.hears('cannot'), /at version 10, and this edition runs on 9 at most/);
        assert.equal(seen.includes('give'), asks);
    }
});

test('door: a body that is too large or does not come is refused before anybody else sees it', async t => {
    const door = await startDoor(t);
    await door.open();
    const { seen } = await door.other((req, res) => res.end('never'));
    assert.equal((await door.request('/stripe/webhook', { body: 'x'.repeat(1024 * 1024 + 1) })).status, 413);
    // Also when it does not say so first.
    const endless = net.connect(door.port, '127.0.0.1').on('error', () => {});
    let answer = '';
    endless.on('data', data => { answer += data; });
    endless.write('POST /login HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n');
    for (let i = 0; i < 20; i++) endless.write(`10000\r\n${'x'.repeat(65536)}\r\n`);
    await door.until(() => answer, 'it answers before the end');
    assert.match(answer, /^HTTP\/1\.1 413/);
    endless.destroy();
    const half = net.connect(door.port, '127.0.0.1');
    let text = '';
    half.on('data', data => { text += data; });
    half.write('POST /login HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nemail=');
    await once(half, 'close');
    assert.match(text, /^HTTP\/1\.1 408/);
    assert.ok(!seen.includes('pass'));
});

test('door: told to finish, it gives what it has passed on time to end', async t => {
    const door = await startDoor(t);
    await door.open();
    let begun = false;
    await door.other((req, res) => { begun = true; setTimeout(() => res.end('bought'), 1500); });
    const buying = door.request('/konto/abonnement', { data: { plan: 'year' } });
    await door.until(() => begun, 'it is passed on');
    door.send({ finish: true });
    assert.equal((await buying).text, 'bought');
    assert.deepEqual(await door.ended(), [0, null]);
    assert.ok(!fs.existsSync(door.own));
});

// The volume is backed up with the socket in it.
test('door: an archive of the volume can still be made', { skip: spawnSync('tar', ['--version']).status !== 0 }, async t => {
    const door = await startDoor(t);
    fs.writeFileSync(door.file, 'database');
    const { status, stderr } = spawnSync('tar', ['-cf', `${folder(t)}/backup.tar`, '-C', path.dirname(door.file), '.'], { encoding: 'utf8' });
    assert.equal(status, 0, stderr);
});

// ---------------------------------------------------------------- two containers

// Where Traefik sends customers: s.port. Every container has a port of its own, as it has an address of its own in production.
async function volume(t) {
    const dir = folder(t);
    const s = { dir, file: path.join(dir, 'qrtool.db'), port: null, mails: path.join(dir, 'mails') };
    fs.mkdirSync(s.mails);
    const front = http.createServer((req, res) => {
        const onward = http.request({ host: '127.0.0.1', port: s.port, path: req.url, method: req.method, headers: req.headers, agent: false }, answer => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); });
        onward.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
        req.pipe(onward);
    }).listen(0, '127.0.0.1');
    await once(front, 'listening');
    t.after(() => { front.close(); front.closeAllConnections(); });
    s.origin = `http://127.0.0.1:${front.address().port}`;
    s.start = async ({ starter = path.join(ROOT, 'starter/index.js'), env = {} } = {}) => {
        const port = await freePort();
        const tmp = fs.mkdtempSync(path.join(dir, 'tmp-'));
        const all = { PATH: process.env.PATH, TMPDIR: tmp, PORT: String(port), DATABASE_PATH: s.file, MAIL_DIR: s.mails, BASE_URL: s.origin, MAIL_FROM: 'QR Tool <no-reply@example.com>', ABUSE_EMAIL: 'abuse@example.com',
                STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test', STRIPE_PRICE_MONTH: 'price_month', STRIPE_PRICE_YEAR: 'price_year', STARTER_POLL_MS: '1000', ...env };
        const one = follow(t, spawn(process.execPath, ['-r', path.join(ROOT, 'starter/check-stripe.js'), starter], { env: all, stdio: ['ignore', 'pipe', 'pipe'] }));
        one.env = all;
        one.port = port;
        one.healthy = () => ask(`http://127.0.0.1:${port}`, '/health').then(({ status }) => status === 200, () => false);
        one.stop = () => { one.child.kill('SIGTERM'); return one.ended(); };
        return one;
    };
    // Customers, from now until the function that is returned is called. It gives what went wrong, and the longest wait.
    s.customers = async () => {
        const cookie = await logIn(s.origin, s.mails, 'customer@example.com');
        await buy(s.origin, cookie, 'customer@example.com', 'whsec_test');
        const { page, slug } = await makeCode(s.origin, cookie, 'https://example.com/menu');
        const seen = { wrong: [], longest: 0, scans: 0 };
        let going = true;
        t.after(() => { going = false; }); // also when the test has failed
        const again = async (what, every, call) => {
            const all = [];
            while (going) {
                const at = performance.now();
                all.push(call().catch(error => seen.wrong.push(`${what}: ${error.message}`)).finally(() => { seen.longest = Math.max(seen.longest, performance.now() - at); }));
                await wait(every);
            }
            await Promise.all(all);
        };
        const is = (status, got) => { if (got.status !== status) throw new Error(`gave ${got.status}`); return got; };
        const running = [
            again('scan', 20, async () => { is(302, await ask(s.origin, `/k/${slug}`)); seen.scans += 1; }),
            again('page', 100, async () => is(200, await ask(s.origin, '/konto', { cookie }))),
            again('change', 100, () => change(s.origin, cookie, page, 'https://example.com/menu'))
        ];
        return async () => { going = false; await Promise.all(running); return { ...seen, cookie, page }; };
    };
    return s;
}

// The new edition with a line put in after a place in one of its files.
function editionWith({ dir }, name, after, line) {
    const copy = path.join(dir, 'edition');
    for (const part of ['service', 'lib', 'fonts', 'icon.svg']) fs.cpSync(path.join(ROOT, part), path.join(copy, part), { recursive: true });
    const file = path.join(copy, 'service', name);
    const was = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, was.replace(after, found => `${found}    ${line}\n`));
    assert.notEqual(fs.readFileSync(file, 'utf8'), was);
    return { EDITION_NEW: path.join(copy, 'service') };
}

test('handover: customers do not notice that one container takes over from another, and every scan is counted', { timeout: 60_000 }, async t => {
    const s = await volume(t);
    const one = await s.start();
    await one.until(one.healthy, 'healthy');
    s.port = one.port;
    const end = await s.customers();
    const two = await s.start();
    await two.until(two.healthy, 'healthy');
    // Two on top of each other: the first has not been told to stop when a third one takes over.
    const three = await s.start();
    await three.until(three.healthy, 'healthy');
    await wait(500);
    s.port = three.port;
    assert.deepEqual([await one.stop(), await two.stop()], [[0, null], [0, null]]);
    await wait(300);
    const { wrong, longest, scans, cookie, page } = await end();
    assert.deepEqual(wrong, []);
    assert.ok(longest < 5000, `${longest}`);
    t.diagnostic(`the longest wait was ${Math.round(longest)} ms`);
    const { text } = await ask(s.origin, page, { cookie });
    assert.ok(text.includes(String(scans)), `${scans} scans are not on the page`);
    assert.deepEqual(await three.stop(), [0, null]);
    assert.deepEqual(fs.readdirSync(s.dir).filter(name => name.endsWith('.door')), []);
});

test('handover: the way back does not wait for a connection that nobody has used', { timeout: 60_000 }, async t => {
    const s = await volume(t);
    const one = await s.start();
    await one.until(one.healthy, 'healthy');
    const chosen = spawnSync(process.execPath, [path.join(ROOT, 'starter/choose.js'), 'way-back'], { env: one.env, encoding: 'utf8' });
    assert.equal(chosen.status, 0, chosen.stderr);
    await one.says(/runs the way back[^]*alone and writes/);
    await one.until(one.healthy, 'healthy again');
    s.port = one.port;
    const end = await s.customers();
    const idle = net.connect(one.port, '127.0.0.1').on('error', () => {});
    await once(idle, 'connect');
    const two = await s.start();
    await two.until(two.healthy, 'healthy');
    const { wrong, longest } = await end();
    assert.deepEqual(wrong, []);
    assert.ok(longest < 5000, `${longest}`);
    assert.doesNotMatch(one.log, /is killed/);
});

test('handover: a new edition that breaks when it gets the database costs seconds of waiting and no customer, and is not let in again at once', { timeout: 60_000 }, async t => {
    const s = await volume(t);
    const one = await s.start();
    await one.until(one.healthy, 'healthy');
    s.port = one.port;
    const end = await s.customers();
    // It has loaded and can read the variables, so nothing is seen before it opens the database.
    const env = editionWith(s, 'db.js', /function openDatabase\(.*\{\n/, 'if (process.env.LISTEN_FD) throw new Error("no");');
    const two = await s.start({ env });
    assert.deepEqual(await two.ended(), [1, null]);
    assert.match(two.log, /ended with .*, so this container ends and the other one goes on/);
    assert.doesNotMatch(two.log, /runs the way back/);
    await one.says(/nobody took over the database, so this container goes on/);
    const three = await s.start({ env });
    await three.says(/does not give it: it was given away not long ago/);
    await wait(500);
    const { wrong, longest } = await end();
    assert.deepEqual(wrong, []);
    assert.ok(longest < 9000, `${longest}`);
    assert.equal(one.log.match(/another container takes over/g).length, 1);
});

test('handover: a door that cannot run costs the handover, and never the service', { timeout: 60_000 }, async t => {
    const s = await volume(t);
    const broken = path.join(s.dir, 'broken');
    for (const part of ['service', 'reserve', 'starter', 'lib', 'fonts', 'icon.svg']) fs.cpSync(path.join(ROOT, part), path.join(broken, part), { recursive: true });
    fs.writeFileSync(path.join(broken, 'starter/door.js'), 'process.exit(1);');
    const one = await s.start({ starter: path.join(broken, 'starter/index.js') });
    await one.until(one.healthy, 'healthy');
    s.port = one.port;
    const end = await s.customers();
    const two = await s.start();
    await two.says(/has no door/);
    await wait(1000);
    assert.equal(await two.healthy(), false);
    assert.deepEqual((await end()).wrong, []);
    assert.doesNotMatch(one.log, /runs the way back|does not answer/);
    // As with stop-first.
    assert.deepEqual(await one.stop(), [0, null]);
    await two.until(two.healthy, 'healthy');
    assert.equal((await two.stop())[0], 0);
});

test('handover: while the new one is slow to open the database the old one stays away, and the printed codes are opened', { timeout: 60_000 }, async t => {
    const s = await volume(t);
    const one = await s.start();
    await one.until(one.healthy, 'healthy');
    s.port = one.port;
    const end = await s.customers();
    const two = await s.start({ env: { ...editionWith(s, 'db.js', /function openDatabase\(.*\{\n/, 'if (process.env.LISTEN_FD) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000);'), STARTER_POLL_MS: '5000' } });
    await two.until(two.healthy, 'healthy');
    await wait(300);
    const { wrong } = await end();
    assert.deepEqual(wrong, []);
    assert.doesNotMatch(one.log, /goes on/);
});

test('handover: an old edition that hangs when it is to leave is not waited for', { timeout: 60_000 }, async t => {
    const s = await volume(t);
    const one = await s.start({ env: editionWith(s, 'leaving.js', /function tellCodes\(.*\{\n/, 'for (;;);') });
    await one.until(one.healthy, 'healthy');
    const two = await s.start();
    await one.says(/another container takes over the database/);
    const at = performance.now();
    await two.until(two.healthy, 'healthy');
    assert.ok(performance.now() - at < 6000);
});
