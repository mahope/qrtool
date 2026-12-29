'use strict';

// What the service-login tests share. They are several files because node --test runs one file at a time
// in each process, and calculating passwords takes most of their time.
const assert = require('node:assert/strict');

const ON = { PASSWORD_LOGIN: '1' };
const OWNER = 'owner@example.com';
const SECRET = 'grøn cykel under broen';
const OTHER = 'syv stille lamper i haven';
const DAY = 24 * 60 * 60 * 1000;
const from = ip => ({ 'X-Forwarded-For': ip });
const ask = (s, body, ip = '192.0.2.1') => s.api('POST', '/login', { body: { email: OWNER, ...body }, headers: from(ip) });
const enter = (s, password, email = OWNER, ip = '192.0.2.1') => s.api('POST', '/login/password', { body: { email, password }, headers: from(ip) });
const verify = (s, { json }, mail = s.mails.at(-1)) => s.api('POST', '/login/verify', { body: { loginId: json.loginId, code: s.codeIn(mail) } });
const account = async (s, token) => (await s.api('GET', '/account', { token })).json;
async function choose(s, password = SECRET, email = OWNER) {
    const asked = await ask(s, { email, password });
    assert.equal(asked.status, 202, asked.text);
    const { json } = await verify(s, asked);
    await new Promise(resolve => setImmediate(resolve)); // the mail to the owner
    return json.token;
}
const refusal = ({ status, json }) => [status, json.error.code];

module.exports = { ON, OWNER, SECRET, OTHER, DAY, from, ask, enter, verify, account, choose, refusal };
