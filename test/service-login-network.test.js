'use strict';

// Wrong passwords in the app: the limits for one network and for mails with codes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startService } = require('./helpers/service');
const { ON, OWNER, SECRET, OTHER, ask, enter, choose, refusal } = require('./helpers/logins');

test('password: one network gets 30 wrong ones an hour, and right ones do not count', async t => {
    const s = await startService(t, ON);
    await choose(s);
    for (let i = 0; i < 5; i += 1) assert.equal((await enter(s, SECRET, OWNER, '198.51.100.7')).status, 200);
    const answers = [];
    for (let i = 0; i < 32; i += 1) answers.push((await enter(s, OTHER, `user${i}@example.com`, '198.51.100.7')).status);
    assert.equal(answers.indexOf(429), 30);
    assert.equal((await enter(s, SECRET, OWNER, '198.51.100.8')).status, 200);
});

test('password: wrong ones do not use up the mails with codes', async t => {
    const s = await startService(t, ON);
    for (let i = 0; i < 6; i += 1) assert.deepEqual(refusal(await enter(s, `wrong word ${i}`)), [400, 'login_wrong']);
    assert.equal((await ask(s)).status, 202);
});
