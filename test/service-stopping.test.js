'use strict';

// The service is told to stop. Docker kills it after 10 seconds, and until it has gone the next one cannot sell or save.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { follow, freePort } = require('./helpers/process');
const { ENV, STORE_ENV } = require('./helpers/service');
const { openDatabase } = require('../service/db');

const SESSION = 'a'.repeat(43);
const SCAN = 'GET /k/aaaaaaa HTTP/1.1\r\nHost: x\r\nUser-Agent: Mozilla/5.0 (iPhone)\r\n\r\n';
const MARGIN_MS = 8800; // of the 10 seconds, on a busy machine

async function start(t, { slowMs = 0, customer = null, asked = false, slowStore = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-stopping-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'db');
    const db = openDatabase(file);
    db.prepare("INSERT INTO accounts (id, email, lang, created_at, app_user_id, stripe_customer_id) VALUES (1, 'a@example.com', 'da', 1, 'x', ?)").run(customer);
    db.prepare('INSERT INTO sessions (hash, account_id, expires_at) VALUES (?, 1, ?)').run(crypto.createHash('sha256').update(SESSION).digest('hex'), Date.now() + 86400e3);
    if (asked) db.prepare('UPDATE accounts SET start_requested_at = ?').run(Date.now() - 60e3); // has opened a payment page
    if (slowStore) db.exec('UPDATE accounts SET app_used = 1');
    db.exec("INSERT INTO api_tokens (hash, account_id, expires_at) SELECT hash, account_id, expires_at FROM sessions");
    db.exec("INSERT INTO codes (slug, account_id, name, target, created_at, updated_at) VALUES ('aaaaaaa', 1, 'x', 'https://example.com/a', 1, 1)");
    db.close();
    const port = await freePort();
    const origin = 'http://127.0.0.1:' + port;
    const one = follow(t, spawn(process.execPath, ['-r', './test/helpers/slow-world.js', 'service/server.js'], {
        cwd: path.join(__dirname, '..'),
        env: { PATH: process.env.PATH, ...ENV, ...STORE_ENV, WEB_RISK_API_KEY: '', MAIL_DIR: dir, TMPDIR: dir, BASE_URL: origin, DATABASE_PATH: file, PORT: String(port), SLOW_MS: String(slowMs), ...(slowStore && { SLOW_STORE: '1' }) }
    }));
    await one.says(/listening on/);
    one.connect = async (text = '') => {
        const socket = net.connect(port, '127.0.0.1');
        t.after(() => socket.destroy());
        socket.text = '';
        socket.on('data', data => { socket.text += data; }).on('error', () => {});
        socket.gone = new Promise(resolve => { socket.once('close', resolve); });
        await once(socket, 'connect');
        socket.write(text);
        return socket;
    };
    one.post = (url, form, headers = {}) => fetch(origin + url, { method: 'POST', redirect: 'manual', body: typeof form === 'string' ? form : new URLSearchParams(form), headers: { Origin: origin, Cookie: 'qrtool=' + SESSION, ...headers } });
    // Milliseconds from the order to stop until it has gone.
    one.stop = async () => {
        const at = performance.now();
        one.child.kill('SIGTERM');
        assert.deepEqual(await one.ended(15_000), [0, null], one.log);
        return performance.now() - at;
    };
    one.read = sql => {
        const after = new DatabaseSync(file, { readOnly: true });
        try { return { ...after.prepare(sql).get() }; } finally { after.close(); }
    };
    return one;
}
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const buy = one => one.post('/konto/abonnement', { plan: 'year', start: '1' });
const signed = event => {
    const body = JSON.stringify(event);
    const at = Math.floor(Date.now() / 1000);
    return [body, { 'Stripe-Signature': 't=' + at + ',v1=' + crypto.createHmac('sha256', 'whsec_test').update(at + '.' + body).digest('hex') }];
};

test('stopping: connections without a request, with half of one, or with a body that does not come, are not waited for', async t => {
    const one = await start(t);
    const idle = await one.connect(SCAN);
    await one.says(/this process has it alone/);
    while (!idle.text) await wait(5);
    const others = [await one.connect(), await one.connect('GET /k/aaaaaaa HTTP/1.1\r\nHost: x\r\n'), await one.connect('POST /login HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nemail=')];
    const drip = setInterval(() => others[2].write('x'), 100);
    t.after(() => clearInterval(drip));
    await wait(50);
    const at = performance.now();
    const idleFor = idle.gone.then(() => performance.now() - at);
    assert.ok(await one.stop() < 3000);
    assert.ok(await idleFor < 400, 'an idle one is closed at once');
    assert.equal(others[2].text, '');
});

test('stopping: a connection that goes on asking is over in time, a request that is just on its way is answered, and every scan is saved', async t => {
    const one = await start(t);
    const kept = await one.connect(SCAN);
    const asking = setInterval(() => { if (!kept.destroyed) kept.write(SCAN); }, 2);
    t.after(() => clearInterval(asking));
    const late = await one.connect();
    await wait(300);
    const took = one.stop();
    await wait(100);
    late.write(SCAN);
    assert.ok(await took < 3000);
    assert.match(late.text, /^HTTP\/1\.1 302 [^]*Connection: close/);
    const answers = kept.text.split('HTTP/1.1 302').length;
    assert.ok(answers > 5);
    const { n } = one.read('SELECT sum(count) AS n FROM scans');
    assert.ok(n >= answers, n + ' saved, ' + answers + ' answered');
});

test('stopping: a purchase under way is finished, and the customer gets to the payment page', async t => {
    const one = await start(t, { slowMs: 600 });
    const bought = buy(one);
    await one.says(/stripe asked/);
    const took = one.stop();
    const answer = await bought;
    assert.deepEqual([answer.status, answer.headers.get('location'), answer.headers.get('connection')], [303, 'https://checkout.stripe.com/c/test', 'close']);
    assert.ok(await took < 3000);
    assert.deepEqual(one.read('SELECT stripe_customer_id, start_plan FROM accounts'), { stripe_customer_id: 'cus_1', start_plan: 'year' });
});

test('stopping: an event from Stripe under way is saved before it is answered', async t => {
    const one = await start(t, { slowMs: 1200, customer: 'cus_1' });
    const [body, headers] = signed({ id: 'evt_1', livemode: false, type: 'customer.subscription.created', data: { object: { id: 'sub_1', customer: 'cus_1' } } });
    const sent = one.post('/stripe/webhook', body, headers);
    await one.says(/stripe asked/);
    const took = one.stop();
    assert.equal((await sent).status, 200, one.log);
    assert.ok(await took < 5000);
    assert.deepEqual(one.read('SELECT id, status FROM subscriptions'), { id: 'sub_1', status: 'active' });
});

test('stopping: when Stripe is slow it gives up in time, says what is known to the customer, and Stripe sends the event again', async t => {
    const one = await start(t, { slowMs: 60_000, customer: 'cus_1' });
    const [body, headers] = signed({ id: 'evt_1', livemode: false, type: 'customer.subscription.created', data: { object: { id: 'sub_1', customer: 'cus_1' } } });
    const sent = one.post('/stripe/webhook', body, headers);
    await one.says(/stripe asked/);
    const bought = buy(one); // waits behind it
    await wait(100);
    const took = one.stop();
    const answer = await bought;
    assert.equal(answer.status, 503);
    const text = await answer.text();
    assert.match(text, /Vi fik ikke et klart svar fra betalingstjenesten\. Der er ikke startet et nyt abonnement/);
    assert.doesNotMatch(text, /intet er gemt|er ikke sket/);
    assert.equal((await sent).status, 500, 'not 200, or Stripe would not send it again');
    const ms = await took;
    assert.ok(ms > 4000 && ms < MARGIN_MS, ms + ' ms');
    assert.deepEqual(one.read('SELECT (SELECT count(*) FROM stripe_events) AS events, (SELECT count(*) FROM subscriptions) AS subs, start_plan FROM accounts'), { events: 0, subs: 0, start_plan: null });
});

test('stopping: the app is not told that it may sell, when Stripe has not answered about a payment on the site', async t => {
    const one = await start(t, { slowMs: 60_000, customer: 'cus_1', asked: true });
    const asked = one.post('/api/v1/account/refresh', '', { Authorization: 'Bearer ' + SESSION });
    await one.says(/stripe asked/);
    const took = one.stop();
    const answer = await asked;
    const body = await answer.json();
    assert.deepEqual([answer.status, body.subscription, body.canSubscribe], [200, null, false], JSON.stringify(body));
    assert.ok(await took < MARGIN_MS);

    // Nor when RevenueCat has not. Nothing has been done, and the answer says so.
    const two = await start(t, { slowMs: 60_000, slowStore: true });
    const again = two.post('/api/v1/account/refresh', '', { Authorization: 'Bearer ' + SESSION });
    await two.says(/revenuecat asked/);
    const took2 = two.stop();
    const refused = await again;
    assert.deepEqual([refused.status, (await refused.json()).error.code], [503, 'waited_too_long']);
    assert.ok(await took2 < MARGIN_MS);
});

test('stopping: a visitor who does not read the answer is not waited for', async t => {
    const one = await start(t);
    const deaf = await one.connect();
    deaf.pause();
    deaf.write('GET /static/service.css HTTP/1.1\r\nHost: x\r\n\r\n'.repeat(3000));
    await wait(300);
    assert.ok(await one.stop() < MARGIN_MS);
});
