'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { CLOUDFLARE, createClientIp, isCloudflare, readAddress } = require('../service/client-ip');
const { createLimiter, networkOf } = require('../service/http');
const { startService } = require('./helpers/service');

const BEHIND = { CLIENT_IP_HEADER: 'cf-connecting-ip' };
const EDGE = '172.70.1.2'; // one of Cloudflare's
const DIRECT = '203.0.113.50';
const HOUR = 60 * 60 * 1000;

const reader = (header = 'cf-connecting-ip') => {
    const logs = [];
    const clock = { time: 1000 };
    const read = createClientIp({ header, log: line => logs.push(line), now: () => clock.time });
    return { logs, clock, of: (headers, remoteAddress = '10.0.1.2') => read({ headers, socket: { remoteAddress } }) };
};
const through = (peer, visitor) => ({ 'x-forwarded-for': peer, ...(visitor !== undefined && { 'cf-connecting-ip': visitor }) });

test('Cloudflare\'s addresses: the list has the right form, a date and a source', () => {
    assert.match(CLOUDFLARE.read, /^\d{4}-\d\d-\d\d$/);
    assert.equal(CLOUDFLARE.source, 'https://www.cloudflare.com/ips/');
    assert.ok(CLOUDFLARE.ranges.length > 10);
    assert.equal(new Set(CLOUDFLARE.ranges).size, CLOUDFLARE.ranges.length);
    for (const range of CLOUDFLARE.ranges) {
        const [address, bits, ...more] = range.split('/');
        assert.ok(net.isIP(address) && !more.length, range);
        // A mistake like /1 would trust half the internet.
        const [least, most] = net.isIPv4(address) ? [12, 24] : [29, 48];
        assert.ok(Number(bits) >= least && Number(bits) <= most, range);
        assert.ok(isCloudflare(address), range);
    }
    for (const address of ['10.0.0.1', '172.17.0.1', '172.18.0.1', '127.0.0.1', '192.168.0.1', '8.8.8.8', '::1', 'fd00::1', 'fe80::1', '2a01:4f8::1']) assert.ok(!isCloudflare(address), address);
});

test('client address: the header counts when Cloudflare connected', () => {
    const { of, logs } = reader();
    assert.equal(of(through(EDGE, '198.51.100.7')), '198.51.100.7');
    assert.equal(of(through('2606:4700::1', '198.51.100.7')), '198.51.100.7');
    assert.equal(of(through(`::ffff:${EDGE}`, '198.51.100.7')), '198.51.100.7', 'IPv4 in IPv6');
    assert.equal(of(through('::ffff:ac46:102', '198.51.100.7')), '198.51.100.7', 'the same, in hex');
    assert.equal(of(through(EDGE, '::ffff:198.51.100.7')), '198.51.100.7');
    assert.equal(of(through(EDGE, '2001:db8:1:2:3::4')), '2001:db8:1:2::/64');
    assert.equal(of(through(`1.2.3.4, ${EDGE}`, '198.51.100.7')), '198.51.100.7', 'the last entry is the one the proxy saw');
    assert.equal(of({ 'cf-connecting-ip': '198.51.100.7' }, EDGE), '198.51.100.7', 'without a proxy the connection itself says it');
    assert.deepEqual(logs, []);
});

test('client address: a forged header does not count, whoever sends it', () => {
    const { of } = reader();
    assert.equal(of(through(DIRECT, '198.51.100.7')), DIRECT);
    assert.equal(of(through(`${EDGE}, ${DIRECT}`, '198.51.100.7')), DIRECT, 'nor with a forged x-forwarded-for');
    for (const gateway of ['172.17.0.1', '10.0.1.1', '127.0.0.1', 'fd00::1']) assert.equal(of(through(gateway, '198.51.100.7')), networkOf(gateway), gateway);
    assert.equal(of({ 'cf-connecting-ip': '198.51.100.7' }), '10.0.1.2');
    assert.equal(of(through('nonsense', '198.51.100.7'), EDGE), EDGE, 'an unreadable peer gives no trust');
});

test('client address: a missing or wrong value falls back to who connected, and is never used as text', () => {
    const { of } = reader();
    assert.equal(of(through(EDGE)), EDGE);
    for (const value of ['', 'x'.repeat(14000), '198.51.100.7, 198.51.100.8', '198.51.100.7:80', '1.2.3', 'fe80::1%eth0', '999.1.1.1']) assert.equal(of(through(EDGE, value)), EDGE, value.slice(0, 30));
    const plain = reader('x-forwarded-for');
    assert.equal(plain.of({ 'x-forwarded-for': 'x'.repeat(14000) }), '10.0.1.2');
    assert.equal(plain.of({}, 'gone'), 'unknown');
    assert.equal(readAddress('::ffff:c0a8:101'), '192.168.1.1');
    assert.equal(readAddress('::ffff:192.168.1.1'), '192.168.1.1');
});

test('client address: without Cloudflare the last entry of x-forwarded-for is used as before', () => {
    const { of, logs } = reader('x-forwarded-for');
    assert.equal(of({ 'x-forwarded-for': '1.1.1.1, 203.0.113.9' }), '203.0.113.9');
    assert.equal(of({ 'x-forwarded-for': '203.0.113.9', 'cf-connecting-ip': '198.51.100.7' }), '203.0.113.9');
    assert.equal(of({}), '10.0.1.2');
    assert.deepEqual(logs, []);
});

test('client address: a header from outside Cloudflare is logged once a day, without addresses', () => {
    const { of, logs, clock } = reader();
    for (let i = 0; i < 5; i += 1) of(through(DIRECT, '198.51.100.7'));
    of(through(DIRECT));
    assert.equal(logs.length, 1);
    assert.doesNotMatch(logs[0], /203\.0|198\.51|10\.0\.1/);
    clock.time += 24 * HOUR;
    of(through(DIRECT, '198.51.100.7'));
    assert.equal(logs.length, 2);
});

test('login limit: a new cf-connecting-ip each time does not get around it, but works behind Cloudflare', async t => {
    const s = await startService(t, BEHIND);
    const ask = (peer, i) => s.api('POST', '/login', {
        body: { email: `user${i}@example.com` }, headers: { 'X-Forwarded-For': peer, 'CF-Connecting-IP': `198.51.100.${i}` }
    });
    const direct = [];
    for (let i = 0; i < 25; i += 1) direct.push((await ask(DIRECT, i)).status);
    assert.deepEqual(direct, [...Array(20).fill(202), ...Array(5).fill(429)]);
    for (let i = 100; i < 125; i += 1) assert.equal((await ask(EDGE, i)).status, 202, 'visitors behind Cloudflare do not share a limit');
    assert.equal((await s.request('/health', { headers: { 'X-Forwarded-For': DIRECT } })).status, 200);
    assert.equal((await s.request('/health')).status, 200, 'the container\'s own check');
});

test('limiter: at most so many keys, closed when it is full, open again when they expire', () => {
    let time = 0;
    const limiter = createLimiter(() => time, 3);
    for (const key of ['a', 'b', 'c']) assert.ok(limiter.take(key, 5, HOUR));
    assert.equal(limiter.take('d', 5, HOUR), null);
    assert.ok(limiter.crowded());
    assert.ok(limiter.take('a', 5, HOUR), 'those already there go on');
    time = HOUR;
    assert.ok(limiter.take('d', 5, HOUR));
    assert.ok(!limiter.crowded());
});
