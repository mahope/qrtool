'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startService } = require('./helpers/service');
const { run } = require('../service/admin');

const DAY = 86400 * 1000;
const admin = async (s, ...args) => {
    const lines = [];
    await run(s.db, args, { config: s.config, send: s.send, now: s.now, print: line => lines.push(line) });
    return lines.join('\n');
};

test('a known bad target is refused when the code is made and when it is changed', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    s.threats.set('https://bad.example.net/', 'SOCIAL_ENGINEERING');
    const refused = await s.createCode(cookie, 'https://bad.example.net/');
    assert.equal(refused.answer.status, 400);
    assert.match(refused.answer.text, /mulig svindel/);
    const { id, slug } = await s.createCode(cookie);
    assert.equal((await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://bad.example.net/' } })).status, 400);
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/menu');
});

test('a target that turns bad later gets a warning page at the daily check', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, 'https://shop.example.net/tilbud');
    s.threats.set('https://shop.example.net/tilbud', 'MALWARE');
    await s.app.maintain();
    assert.equal((await s.request(`/k/${slug}`)).status, 302, 'checked less than a day ago');
    s.time += DAY + 1;
    await s.app.maintain();
    const warning = await s.request(`/k/${slug}`);
    assert.equal(warning.status, 200);
    assert.equal(warning.location, null);
    assert.match(warning.text, /Stop, før du går videre/);
    assert.match(warning.text, /shop\.example\.net/);
    assert.match(warning.text, /Advarsel fra Google/);
    assert.equal(s.mails.at(-1).to, 'abuse@example.com');
    // A clean destination lifts the automatic warning; saving the same one does not.
    s.threats.clear();
    await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://shop.example.net/tilbud' } });
    assert.equal((await s.request(`/k/${slug}`)).status, 200);
    await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://example.com/ren' } });
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/ren');
});

test('an unreachable check lets the owner work and is made up for later', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    s.webRiskDown = true;
    s.threats.set('https://bad.example.net/', 'MALWARE');
    const { slug } = await s.createCode(cookie, 'https://bad.example.net/');
    assert.equal((await s.request(`/k/${slug}`)).status, 302);
    s.webRiskDown = false;
    await s.app.maintain();
    assert.equal((await s.request(`/k/${slug}`)).status, 200);
});

test('report form: stored, mailed to the operator, validated and limited', async t => {
    const s = await startService(t);
    const { slug } = await s.createCode(await s.subscriber());
    const data = { lang: 'da', code: `${s.origin}/k/${slug}`, reason: 'reasonPhishing', details: 'Falsk bankside', contact: '' };
    assert.match((await s.request(`/anmeld?kode=${slug}`)).text, new RegExp(`/k/${slug}`));
    assert.match((await s.request('/anmeld', { data })).text, /Tak for din anmeldelse/);
    assert.equal(s.mails.at(-1).to, 'abuse@example.com');
    assert.match(await admin(s, 'reports'), new RegExp(`${slug} phishing: Falsk bankside`));
    assert.equal((await s.request(`/k/${slug}`)).status, 302, 'a report alone never stops a code');
    for (const wrong of [{ code: 'nej' }, { reason: 'x' }, { contact: 'ikke en mail' }]) {
        assert.equal((await s.request('/anmeld', { data: { ...data, ...wrong } })).status, 400);
    }
    for (let i = 0; i < 9; i++) await s.request('/anmeld', { data });
    assert.equal((await s.request('/anmeld', { data })).status, 429);
    // The limit is per address the proxy saw, which is the last one in the header.
    const spoofed = { 'X-Forwarded-For': '198.51.100.1, 203.0.113.9' };
    assert.equal((await s.request('/anmeld', { data, headers: spoofed })).status, 200);
});

test('a blocked code is closed for visitors and locked for its owner, who is told why', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie);
    await assert.rejects(admin(s, 'block', slug), /reason/);
    await admin(s, 'block', slug, 'Falsk', 'bankside');
    const answer = await s.request(`/k/${slug}`);
    assert.equal(answer.status, 403);
    assert.match(answer.text, /Koden er spærret/);
    assert.doesNotMatch(answer.text, /example\.com\/menu/, 'the target is not shown');
    assert.equal(s.mails.at(-1).to, 'owner@example.com');
    assert.match(s.mails.at(-1).text, /Falsk bankside/);
    assert.equal((await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://example.org' } })).status, 403);
    assert.equal((await s.request(`/k/${slug}`)).status, 403);
    await admin(s, 'release', slug);
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/menu');
});

test('a warning set by a person stays when the owner changes the target', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie);
    await admin(s, 'flag', slug, 'Under vurdering');
    await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://example.org/' } });
    const answer = await s.request(`/k/${slug}`);
    assert.equal(answer.status, 200);
    assert.match(answer.text, /example\.org/);
    assert.doesNotMatch(answer.text, /Advarsel fra Google/);
});

test('a refused domain covers subdomains, new codes and existing codes', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { slug } = await s.createCode(cookie, 'https://a.spam.example/');
    const other = await s.createCode(cookie, 'https://notspam.example/');
    await admin(s, 'block-domain', 'spam.example');
    await s.app.maintain();
    assert.equal((await s.request(`/k/${slug}`)).status, 200);
    assert.equal((await s.request(`/k/${other.slug}`)).status, 302);
    assert.equal((await s.createCode(cookie, 'https://b.spam.example/')).answer.status, 400);
});
