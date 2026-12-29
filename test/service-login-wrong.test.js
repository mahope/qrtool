'use strict';

// Wrong passwords in the app: when an account closes for more of them, and what never counts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startService } = require('./helpers/service');
const { ON, OWNER, SECRET, OTHER, DAY, enter, choose, refusal } = require('./helpers/logins');

test('password: many wrong ones close for passwords and never for the code', async t => {
    const s = await startService(t, ON);
    await choose(s);
    for (let i = 0; i < 20; i += 1) assert.equal((await enter(s, OTHER, OWNER, `198.51.100.${i}`)).status, 400);
    assert.deepEqual(refusal(await enter(s, SECRET, OWNER, '203.0.113.1')), [429, 'too_many_passwords'], 'also the right one');
    assert.ok(await s.appLogin(OWNER));
    s.time += DAY;
    assert.equal((await enter(s, SECRET)).status, 200);
});

test('password: no more than 20 wrong ones in any 24 hours, also around the end of the first one', async t => {
    const s = await startService(t, ON);
    await choose(s);
    const begun = s.time;
    const wrong = async i => (await enter(s, OTHER, OWNER, `198.51.100.${i}`)).status;
    assert.equal(await wrong(0), 400);
    s.time = begun + DAY - 60 * 1000;
    for (let i = 1; i < 20; i += 1) assert.equal(await wrong(i), 400);
    s.time = begun + DAY + 60 * 1000;
    assert.deepEqual([await wrong(20), await wrong(21)], [400, 429], 'the first one no longer counts, the others do');
});

test('password: a full queue does not count as a wrong password', async t => {
    const s = await startService(t, ON);
    await choose(s);
    const others = Array.from({ length: 40 }, (_, i) => enter(s, OTHER, `user${i}@example.com`, `203.0.113.${i}`));
    const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => enter(s, SECRET, OWNER, `198.51.100.${i}`)));
    assert.ok(answers.filter(({ status }) => status === 503).length > 20, answers.map(({ status }) => status).join());
    await Promise.all(others);
    assert.equal((await enter(s, SECRET)).status, 200);
});
