'use strict';

// The limits on strangers: they stop one visitor, and nobody can fill them to keep the others out.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../service/db');
const { createLimiter, createNetworkLimiter } = require('../service/http');
const { createLogins } = require('../service/logins');
const { startService } = require('./helpers/service');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const from = ip => ({ headers: { 'X-Forwarded-For': ip } });
const statusOf = async answer => (await answer).status;
const wrongCode = (s, ip) => statusOf(s.api('POST', '/login/verify', { body: { loginId: 'x'.repeat(43), code: '000000' }, ...from(ip) }));
const appLogin = (s, email, ip) => statusOf(s.api('POST', '/login', { body: { email }, ...from(ip) }));
const siteLogin = (s, email, ip) => statusOf(s.request('/login', { data: { email }, ...from(ip) }));
const report = (s, ip) => statusOf(s.request('/anmeld', { data: { code: '/k/unknown', reason: 'reasonPhishing' }, ...from(ip) }));
const withdraw = (s, email, ip) => statusOf(s.request('/fortryd', { data: { name: 'Ida Holm', email, step: 'confirm', key: crypto.randomUUID() }, ...from(ip) }));
const checkLink = (s, ip) => statusOf(s.api('POST', '/links/check', {
    body: { url: 'https://example.com/' }, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }
}));
const health = async (s, part = 'limits') => {
    const { status, text } = await s.request(`/health/${part}`);
    return [status, text];
};
const limiterOf = options => {
    const clock = { time: 0 };
    const logs = [];
    return { clock, logs, limiter: createLimiter(() => clock.time, { name: 'things', log: line => logs.push(line), ...options }) };
};

test('limiter: when it is full of networks, the oldest goes and a new one gets in', () => {
    const { limiter, clock, logs } = limiterOf({ maxKeys: 3, evict: 'oldest' });
    for (const key of ['a', 'b', 'c']) assert.ok(limiter.take(key, 1));
    assert.equal(limiter.take('a', 1), null, 'a limit holds while there is room');
    assert.equal(limiter.problem(), null);
    assert.ok(limiter.take('d', 1));
    assert.equal(limiter.take('b', 1), null, 'only the oldest is forgotten');
    assert.equal(limiter.take('d', 1), null);
    assert.equal(limiter.problem(), 'too many things');
    clock.time = HOUR;
    assert.equal(limiter.problem(), null);
    for (const key of ['b', 'e', 'f']) assert.ok(limiter.take(key, 1));
    assert.equal(limiter.problem(), null, 'those that no longer count go first');
    assert.equal(logs.length, 1);
});

test('limiter: a key that starts again is a new one, not the oldest', () => {
    const { limiter, clock } = limiterOf({ maxKeys: 3, evict: 'oldest' });
    limiter.take('a', 1, 1000);
    limiter.take('b', 1);
    clock.time = 1000;
    for (const key of ['a', 'c', 'd']) assert.ok(limiter.take(key, 1));
    assert.equal(limiter.take('a', 1), null);
});

test('limiter: a limit that is reached on an address is never lifted by filling the memory', () => {
    const { limiter, clock } = limiterOf({ maxKeys: 4 });
    for (let i = 0; i < 5; i += 1) limiter.take('victim', 5, DAY);
    for (let i = 0; i < 3; i += 1) limiter.take('used', 5, DAY);
    for (let i = 0; i < 100; i += 1) assert.ok(limiter.take(`filler ${i}`, 5, DAY), 'new ones still get in');
    assert.equal(limiter.take('victim', 5, DAY), null);
    assert.ok(limiter.take('used', 5, DAY));
    assert.ok(limiter.take('used', 5, DAY));
    assert.equal(limiter.take('used', 5, DAY), null, 'the least used go first');
    for (const key of ['filler 98', 'filler 99']) for (let i = 0; i < 5; i += 1) limiter.take(key, 5, DAY);
    assert.equal(limiter.take('one more', 5, DAY), null, 'refused only when every one of them has reached its limit');
    clock.time = DAY;
    assert.ok(limiter.take('one more', 5, DAY));
});

test('limiter: of addresses the least used goes, wherever it is', () => {
    const { limiter } = limiterOf({ maxKeys: 3 });
    for (const key of ['a', 'a', 'a', 'b', 'b', 'c', 'c', 'c']) limiter.take(key, 4);
    limiter.take('d', 4);
    assert.ok(limiter.take('a', 4) && limiter.take('c', 4));
    assert.equal(limiter.take('a', 4), null);
    assert.equal(limiter.take('c', 4), null);
});

test('limiter: a full memory is logged once a day, without keys', () => {
    const { limiter, clock, logs } = limiterOf({ maxKeys: 1, evict: 'oldest' });
    for (let i = 0; i < 50; i += 1) limiter.take(`198.51.100.${i}`, 1, 9 * DAY);
    assert.deepEqual(logs, ['the memory for limits is full of things, so some are forgotten early']);
    clock.time = DAY;
    limiter.take('198.51.100.99', 1, 9 * DAY);
    assert.equal(logs.length, 2);
});

test('network limiter: a /48 has a limit too, which one network at its own does not use up', () => {
    const networks = createNetworkLimiter(() => 0, { maxKeys: 100 });
    const take = network => networks.take('login', network, 2, { around: 5 });
    for (let i = 0; i < 20; i += 1) assert.equal(Boolean(take('2001:db8:1:1::/64')), i < 2);
    const slot = take('2001:db8:1:2::/64');
    assert.ok(slot && take('2001:db8:1:3::/64') && take('2001:db8:1:4::/64'));
    assert.equal(take('2001:db8:1:5::/64'), null);
    assert.ok(take('2001:db8:2:5::/64'), 'the /48 next to it');
    slot.giveBack();
    assert.ok(take('2001:db8:1:5::/64'), 'given back to the /48');
    assert.ok(take('2001:db8:3:1::/64'));
    take('2001:db8:3:1::/64').giveBack();
    assert.ok(take('2001:db8:3:1::/64'), 'and to the network itself');
    assert.equal(take('2001:db8:3:1::/64'), null);
    for (let i = 0; i < 9; i += 1) assert.ok(take(`198.51.100.${i}`), 'an IPv4 address has nothing around it');
});

test('limiter: with a sliding window nobody gets twice the limit around a change of day', () => {
    for (const [sliding, most] of [[true, 4], [false, 7]]) {
        const { limiter, clock } = limiterOf({ sliding });
        const hits = [];
        for (const hour of [0, 23, 23.1, 23.2, 24, 24.1, 24.2, 24.3, 47.1]) {
            clock.time = hour * HOUR;
            if (limiter.take('a', 4, DAY)) hits.push(hour);
        }
        const inADay = Math.max(...hits.map(start => hits.filter(hour => hour >= start && hour < start + 24).length));
        assert.equal(inADay, most, hits.join());
    }
});

test('limiter: with a sliding window each hit counts for its own time, and can be given back', () => {
    const { limiter, clock } = limiterOf({ sliding: true });
    assert.ok(limiter.take('a', 2));
    clock.time = HOUR / 2;
    const second = limiter.take('a', 2);
    assert.ok(limiter.full('a', 2));
    second.giveBack();
    assert.ok(!limiter.full('a', 2));
    assert.ok(limiter.take('a', 2));
    clock.time = HOUR;
    second.giveBack(); // once is enough
    assert.ok(limiter.take('a', 2), 'the first one no longer counts');
    assert.equal(limiter.take('a', 2), null, 'the second still does');
});

test('limiter: cleaning up only drops a key when its newest hit no longer counts', () => {
    const { limiter, clock } = limiterOf({ sliding: true });
    limiter.take('a', 2);
    clock.time = HOUR / 2;
    limiter.take('a', 2);
    clock.time = HOUR;
    limiter.clean();
    assert.ok(limiter.take('a', 2), 'the first one no longer counts');
    assert.equal(limiter.take('a', 2), null, 'the second still does');
});

test('limiter: giving back late does not lift the limit that has begun since', () => {
    const { limiter, clock } = limiterOf({ maxKeys: 1, evict: 'oldest' });
    const old = limiter.take('a', 1);
    clock.time = HOUR;
    assert.ok(limiter.take('a', 1));
    old.giveBack();
    assert.equal(limiter.take('a', 1), null);
    // The same when it was forgotten because the memory was full.
    clock.time = 2 * HOUR;
    const forgotten = limiter.take('a', 1);
    for (const key of ['b', 'a']) assert.ok(limiter.take(key, 1));
    forgotten.giveBack();
    assert.equal(limiter.take('a', 1), null);
});

test('login: a mail that is refused because the memory is full uses up nothing of the network\'s share', async t => {
    const db = openDatabase(':memory:');
    t.after(() => db.close());
    const { limiter: emails } = limiterOf({ maxKeys: 2 });
    const share = 'owner@example.com 192.0.2.1';
    for (let i = 0; i < 2; i += 1) emails.take(share, 3, HOUR);
    emails.take('somebody at their limit', 1, HOUR); // so nothing can be forgotten for the address itself
    const sent = [];
    const logins = createLogins({ db, config: { review: null, baseUrl: 'http://localhost' }, send: async email => sent.push(email), networks: createNetworkLimiter(() => 0), emails, now: () => 0 });
    await assert.rejects(logins.sendLink('owner@example.com', 'da', '192.0.2.1'), { status: 429 });
    assert.deepEqual(sent, []);
    assert.ok(emails.take(share, 3, HOUR), 'the third is still there');
    assert.equal(emails.take(share, 3, HOUR), null);
});

test('limiter: what is given back leaves nothing in the memory', () => {
    const { limiter } = limiterOf({ maxKeys: 2 });
    for (let i = 0; i < 9; i += 1) limiter.take(`key ${i}`, 5).giveBack();
    assert.equal(limiter.problem(), null);
    const networks = createNetworkLimiter(() => 0, { maxKeys: 2 });
    for (let i = 0; i < 9; i += 1) networks.take('login', `2001:db8:1:${i}::/64`, 2).giveBack();
    assert.equal(networks.problem(), null);
});

test('attack: requests that are refused leave nothing in the memory, so one network cannot fill it', async t => {
    const s = await startService(t, { LINK_CHECK: '1', PASSWORD_LOGIN: '1' }, { maxKeys: 50 });
    const one = '203.0.113.9';
    const token = await s.appLogin('stranger@example.com');
    const known = await s.api('POST', '/login', { body: { email: 'known@example.com' }, ...from('192.0.2.1') });
    const ways = {
        login: i => appLogin(s, `app${i}@example.com`, one),
        'login on the pages': i => siteLogin(s, `site${i}@example.com`, one),
        'wrong code': () => wrongCode(s, one),
        'wrong code for an address': () => statusOf(s.api('POST', '/login/verify', { body: { loginId: known.json.loginId, code: 'x' }, ...from(one) })),
        password: i => statusOf(s.api('POST', '/login/password', { body: { email: `password${i}@example.com`, password: 'not the right one' }, ...from(one) })),
        report: () => report(s, one),
        withdraw: i => withdraw(s, `form${i}@example.com`, one),
        'link check': () => checkLink(s, one),
        'log out others': () => statusOf(s.api('POST', '/logout/others', { token })),
        refresh: () => statusOf(s.api('POST', '/account/refresh', { token }))
    };
    for (const [name, ask] of Object.entries(ways)) {
        const statuses = [];
        for (let i = 0; i < 120; i += 1) statuses.push(await ask(i));
        if (name !== 'refresh') assert.equal(statuses.at(-1), 429, name);
        assert.deepEqual(await health(s), [200, 'ok'], name);
        assert.deepEqual(await health(s, 'link-check'), [200, 'ok'], name);
    }
});

test('attack: a refusal at a full address pushes nobody out of a memory that is just full', async t => {
    const s = await startService(t, {}, { maxKeys: 8 });
    for (let i = 0; i < 5; i += 1) assert.equal(await appLogin(s, 'owner@example.com', `192.0.2.${i}`), 202);
    assert.equal(await appLogin(s, 'other@example.com', '192.0.2.9'), 202); // the address and the network's share of it: 8 in all
    for (let i = 0; i < 9; i += 1) assert.equal(await appLogin(s, 'owner@example.com', '192.0.2.9'), 429);
    assert.deepEqual(await health(s), [200, 'ok']);
});

test('attack: a stranger cannot have their wrong guesses at a code forgotten by asking for more', async t => {
    const s = await startService(t, {}, { maxKeys: 50 });
    const [one, victim] = ['203.0.113.9', 'owner@example.com'];
    const guess = async () => {
        let wrong = 0;
        for (let round = 0; round < 6; round += 1) {
            if (round % 3 === 0) s.time += HOUR;
            const { json } = await s.api('POST', '/login', { body: { email: victim }, ...from(one) });
            for (let i = 0; i < 5 && json.loginId; i += 1) wrong += await statusOf(s.api('POST', '/login/verify', { body: { loginId: json.loginId, code: 'x' }, ...from(one) })) === 400;
        }
        return wrong;
    };
    assert.equal(await guess(), 10);
    for (let hour = 0; hour < 5; hour += 1) {
        s.time += HOUR;
        for (let i = 0; i < 60; i += 1) await appLogin(s, `filler${hour}-${i}@example.com`, one);
    }
    assert.equal(await guess(), 0);
});

test('attack: every /64 of two /48 networks cannot keep a new customer from logging in', async t => {
    const s = await startService(t);
    for (const wide of ['2001:db8:1', '2001:db8:2']) {
        const answers = [];
        for (let i = 0; i < 320; i += 1) answers.push(await wrongCode(s, `${wide}:${i.toString(16)}::1`));
        assert.equal(answers.indexOf(429), 300);
        assert.equal(answers.filter(status => status === 429).length, 20);
    }
    assert.equal(await appLogin(s, 'new@example.com', '2001:db8:3:1::1'), 202);
    assert.ok(await s.appLogin('app@example.com'));
    assert.ok(await s.login('site@example.com'));
});

test('attack: a full memory keeps nobody out of login, reports, withdrawals or the link check', async t => {
    const s = await startService(t, { LINK_CHECK: '1' }, { maxKeys: 8 });
    assert.deepEqual(await health(s), [200, 'ok']);
    for (let i = 1; i <= 30; i += 1) {
        const ip = `198.51.100.${i}`;
        assert.equal(await appLogin(s, `user${i}@example.com`, ip), 202, `login ${i}`);
        assert.equal(await wrongCode(s, ip), 410);
        assert.equal(await report(s, ip), 400);
        assert.equal(await withdraw(s, `user${i}@example.com`, ip), 200);
        assert.equal(await checkLink(s, ip), 200);
    }
    assert.ok(await s.appLogin('new@example.com'));
    assert.ok(await s.login('site@example.com'));
    assert.deepEqual(await health(s), [503, 'too many networks at login']);
    assert.deepEqual(await health(s, 'link-check'), [503, 'too many networks that check links']);
    assert.equal((await s.request('/health')).status, 200, 'the container must not be restarted for this');

    const full = s.logs.filter(line => /memory for limits/.test(line));
    assert.equal(full.length, 5, 'one line for each kind');
    assert.equal(new Set(full).size, 5);
    assert.doesNotMatch(full.join(), /198\.51|@example/);
    s.time += HOUR;
    assert.deepEqual(await health(s), [200, 'ok']);

    // One visitor is still stopped.
    const one = '203.0.113.9';
    const refusedAt = async (times, ask) => {
        const answers = [];
        for (let i = 0; i < times; i += 1) answers.push(await ask(i));
        return answers.indexOf(429);
    };
    assert.equal(await refusedAt(25, i => siteLogin(s, `one${i}@example.com`, one)), 20);
    assert.equal(await refusedAt(35, () => wrongCode(s, one)), 30);
    assert.equal(await refusedAt(15, () => report(s, one)), 10);
    assert.equal(await refusedAt(15, i => withdraw(s, `one${i}@example.com`, one)), 10);
    assert.equal(await refusedAt(105, () => checkLink(s, one)), 100);
});

test('attack: the limits on one address hold although strangers fill the memory', async t => {
    const s = await startService(t, {}, { maxKeys: 8 });
    const victim = 'owner@example.com';
    for (let i = 0; i < 5; i += 1) {
        assert.equal(await appLogin(s, victim, `203.0.113.${i}`), 202);
        assert.equal(await withdraw(s, victim, `203.0.113.${i}`), 200);
    }
    for (let i = 1; i <= 40; i += 1) {
        await appLogin(s, `user${i}@example.com`, `198.51.100.${i}`);
        await withdraw(s, `user${i}@example.com`, `198.51.100.${i}`);
    }
    assert.equal(await appLogin(s, victim, '203.0.113.99'), 429);
    assert.equal(await withdraw(s, victim, '203.0.113.99'), 429);
});

test('attack: filling one kind of limit does not touch another', async t => {
    const s = await startService(t, {}, { maxKeys: 45 });
    const one = '203.0.113.9';
    for (let i = 0; i < 20; i += 1) assert.equal(await siteLogin(s, `one${i}@example.com`, one), 200);
    for (let i = 1; i <= 60; i += 1) {
        await report(s, `198.51.100.${i}`);
        await withdraw(s, `user${i}@example.com`, `198.51.100.${i}`);
    }
    assert.equal(await siteLogin(s, 'more@example.com', one), 429);
    assert.deepEqual(await health(s), [503, 'too many networks at the forms']);
});

test('login: a right code is given back to the network, a wrong one is not', async t => {
    const s = await startService(t);
    const one = '203.0.113.9';
    for (let i = 0; i < 29; i += 1) assert.equal(await wrongCode(s, one), 410);
    const { json } = await s.api('POST', '/login', { body: { email: 'owner@example.com' } });
    const right = await s.api('POST', '/login/verify', { body: { loginId: json.loginId, code: s.codeIn(s.mails.at(-1)) }, ...from(one) });
    assert.equal(right.status, 200);
    assert.equal(await wrongCode(s, one), 410);
    assert.equal(await wrongCode(s, one), 429);
});
