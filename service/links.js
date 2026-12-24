'use strict';

// The app asks here about the address in a code somebody has just scanned. What people
// scan is their own business: an address must never reach the database, the log, an error
// or a statistic. Answers and limits are only kept in memory.
//
// Web Risk is only asked with uris:search, which is free up to 100,000 a month. Never call
// threatLists.computeDiff on the same Google account: one call raises the price of
// uris:search a hundredfold, for the dynamic codes too (docs/dynamic-codes.md).

const { Resolver } = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { createLimiter } = require('./http');
const { SHORTENERS, within } = require('./safety');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const TEN_MINUTES = 10 * 60 * 1000;
const MAX_LENGTH = 2000;
const MAX_HOPS = 5;
const MAX_NETWORKS = 50000;
const MAX_INTERIM = 5;

// The customer of these cannot choose the address in the code, so it hides where it leads.
const REDIRECTORS = [...SHORTENERS, 'qrco.de', 'qrs.ly', 'me-qr.com'];
const LOCAL_NAMES = /(^|\.)(localhost|localdomain|local|internal|lan|home|corp|arpa|test|invalid|onion)$/;

const SPECIAL = new net.BlockList();
for (const [range, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) SPECIAL.addSubnet(range, bits, 'ipv4');
// 2001::/23 and 2002::/16 can hold a private IPv4 address.
for (const [range, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) SPECIAL.addSubnet(range, bits, 'ipv6');
const GLOBAL_IPV6 = new net.BlockList();
GLOBAL_IPV6.addSubnet('2000::', 3, 'ipv6');

function isPublicAddress(address) {
    const family = net.isIP(address);
    if (family === 4) return !SPECIAL.check(address, 'ipv4');
    return family === 6 && GLOBAL_IPV6.check(address, 'ipv6') && !SPECIAL.check(address, 'ipv6');
}

function isPublicHost(host) {
    const address = host.replace(/^\[|\]$/g, '');
    return net.isIP(address) ? isPublicAddress(address) : /[^.]\.[^.]/.test(host) && !LOCAL_NAMES.test(host);
}

// Without the parts that are not Google's business: a login and what comes after #.
function clean(input, base) {
    let url;
    try {
        url = new URL(input, base);
    } catch {
        return null;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    url.username = url.password = url.hash = '';
    url.hostname = url.hostname.replace(/\.+$/, '');
    return url;
}

// Only the headers, and only from this address: the name is not looked up again here, so
// DNS cannot give one address to the check and another to the connection.
function readRedirect(url, address, signal) {
    return new Promise((resolve, reject) => {
        const request = (url.protocol === 'https:' ? https : http).request({
            host: address, servername: url.hostname, port: url.port || undefined, path: url.pathname + url.search,
            method: 'HEAD', agent: false, signal, headers: { Host: url.host, Accept: '*/*', 'User-Agent': 'QRTool' }
        }, response => {
            const { location } = response.headers;
            response.on('error', () => {});
            response.destroy();
            // Node reads headers as latin1; browsers read an address in one as UTF-8.
            resolve([301, 302, 303, 307, 308].includes(response.statusCode) && location ? Buffer.from(location, 'latin1').toString('utf8') : null);
        });
        request.on('error', reject);
        // An endless row of "103 Early Hints" would keep a processor busy until the deadline.
        let interim = 0;
        request.on('information', () => {
            interim += 1;
            if (interim > MAX_INTERIM) request.destroy(new Error('too many interim answers'));
        });
        request.end();
    });
}

// The /48 around an IPv6 network, which one rented server can have. An IPv4 address is its own.
const widerThan = network => network.replace(/^((?:[^:]+:){2}[^:]+):[^:]+::\/64$/, '$1::/48');

const resolve4 = host => new Resolver({ timeout: 1000, tries: 1 }).resolve4(host);

const untilAborted = (signal, promise) => Promise.race([promise, new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
})]);

const CLEAN = { result: 'none' };
const UNKNOWN = { result: 'unknown' };
const warn = (type, source, expires = null) => ({ result: 'warning', warning: { type, source, expiresAt: expires && new Date(expires).toISOString() } });
const OURS = warn('blocked', 'qrtool');

function createLinks({ db, config, safety, webRisk, log, now, resolve = resolve4, head = readRedirect, deadlineMs = 2500, maxAtOnce = 20 }) {
    const redirectHost = new URL(config.redirectUrl).host;
    const codeBySlug = db.prepare('SELECT target, state, state_by, state_reason FROM codes WHERE slug = ?');
    const retired = db.prepare('SELECT blocked FROM retired_slugs WHERE slug = ?');
    const { daily, hourly } = config.linkCheck;
    const budget = createLimiter(now);
    // Apart from the logins' limiter, so that nobody can fill that one from here.
    const networks = createLimiter(now, MAX_NETWORKS);
    let running = 0;
    let failures = 0; // at Google, in a row
    let failedAt = 0;

    const logSometimes = (message, quietMs = TEN_MINUTES) => budget.take(message, 1, quietMs) && log(message);

    // Whether this network may ask now.
    function allow(network) {
        const wide = widerThan(network);
        const take = (key, max, windowMs) => networks.take(`${windowMs} ${key}`, max, windowMs);
        return Boolean((wide === network || (take(wide, 200, TEN_MINUTES) && take(wide, 1600, DAY)))
            && take(network, 100, TEN_MINUTES) && take(network, 800, DAY));
    }

    // One network gets at most half of an hour's lookups, so it cannot switch the check off for everybody.
    function mayLookUp(network) {
        if (!networks.take(`share ${widerThan(network)}`, Math.ceil(hourly / 2), HOUR)) return false;
        for (const [name, max, windowMs] of [['hour', hourly, HOUR], ['day', daily, DAY]]) {
            if (budget.take(name, max, windowMs)) continue;
            logSometimes(`link check: the limit of ${max} lookups in ${name === 'day' ? 'a day' : 'an hour'} is reached, so the app is told that links could not be checked`, windowMs);
            return false;
        }
        return true;
    }

    // For a monitor outside the service, or null. Never an address.
    function problem() {
        if (budget.full('day', daily)) return 'the limit for the day is reached';
        if (budget.full('hour', hourly)) return 'the limit for the hour is reached';
        if (failures >= 3 && now() - failedAt < HOUR) return 'Web Risk does not answer';
        return networks.crowded() ? 'too many networks at once' : null;
    }

    const slugOf = url => (url.host === redirectHost && /^\/k\/([a-z0-9]+)\/?$/.exec(url.pathname)?.[1]) || null;
    const isShort = url => REDIRECTORS.some(domain => within(url.hostname, domain));

    async function askGoogle(url, signal, network) {
        const known = safety.known(url.href);
        if (known) return warn(known.threat.toLowerCase(), 'google', known.expires);
        if (!mayLookUp(network)) return UNKNOWN;
        let found;
        try {
            found = await untilAborted(signal, webRisk(url.href, signal));
        } catch {
            // Not the error: it can quote an answer with the address in it.
            failures += 1;
            failedAt = now();
            logSometimes('link check: no answer from Web Risk');
            return UNKNOWN;
        }
        failures = 0;
        if (!found.threat) return CLEAN;
        const warning = safety.remember(url.href, found);
        return warning ? warn(warning.threat.toLowerCase(), 'google', warning.expires) : UNKNOWN;
    }

    // Never fails: a short link is asked about while its redirect is read, and nobody listens
    // to an error in the meantime. That would stop the process, and the printed codes with it.
    async function ask(url, signal, network) {
        try {
            if (!isPublicHost(url.hostname)) return UNKNOWN;
            return safety.refused(url.href) ? OURS : await askGoogle(url, signal, network);
        } catch {
            logSometimes('link check: an unexpected error');
            return UNKNOWN;
        }
    }

    async function nextOf(url, signal) {
        if (url.port) return null; // anything but 80 and 443
        const addresses = await untilAborted(signal, resolve(url.hostname));
        if (!addresses.length || !addresses.every(isPublicAddress)) return null;
        const location = await untilAborted(signal, head(url, addresses[0], signal));
        return location && clean(location, url);
    }

    // Follows a short link to the first address that is not one, which is not visited.
    // Returns {} when that cannot be seen.
    async function follow(start, signal) {
        let url = start;
        for (let hops = 0; hops <= MAX_HOPS; hops += 1) {
            const slug = slugOf(url);
            if (!slug && !isShort(url)) return url.href.length > MAX_LENGTH ? {} : { url };
            if (hops === MAX_HOPS) return {};
            if (slug) {
                // Read here and not by opening it, so that it does not count as a scan.
                const code = codeBySlug.get(slug);
                if (code ? code.state === 'blocked' : retired.get(slug)?.blocked) return { verdict: OURS };
                url = code ? clean(code.target) : null;
                // A warning from Google is not repeated from here: only a fresh answer may be shown.
                if (code?.state === 'flagged' && (code.state_by === 'admin' || code.state_reason === 'BLOCKLIST')) return { url, verdict: OURS };
            } else {
                url = await nextOf(url, signal).catch(() => null);
            }
            if (!url) return {};
        }
        return {};
    }

    async function verdictOf(start, hidden, network) {
        const signal = AbortSignal.timeout(deadlineMs);
        if (!hidden) return { verdict: await ask(start, signal, network) };
        const first = slugOf(start) ? CLEAN : ask(start, signal, network);
        const { url, verdict } = await follow(start, signal);
        const verdicts = await Promise.all([first, verdict || (url ? ask(url, signal, network) : UNKNOWN)]);
        const worst = ['warning', 'unknown', 'none'].map(result => verdicts.find(one => one.result === result)).find(Boolean);
        return { verdict: worst, url };
    }

    async function lookUp(start, network) {
        const hidden = Boolean(slugOf(start)) || isShort(start);
        const answer = ({ verdict, url }) => ({ warning: null, ...verdict, redirect: hidden ? { pointsTo: url?.href ?? null } : null });
        if (running >= maxAtOnce) {
            logSometimes('link check: too many at once');
            return answer({ verdict: UNKNOWN });
        }
        running += 1;
        try {
            return answer(await verdictOf(start, hidden, network));
        } catch {
            logSometimes('link check: an unexpected error');
            return answer({ verdict: UNKNOWN });
        } finally {
            running -= 1;
        }
    }

    // Our own codes first: the service itself can run on a local address.
    const mayAsk = url => Boolean(slugOf(url)) || isPublicHost(url.hostname);

    // Returns null for something the app should not have sent.
    async function check(input, network) {
        const url = input && input.length <= MAX_LENGTH ? clean(input) : null;
        return url && mayAsk(url) ? lookUp(url, network) : null;
    }

    function forget() {
        budget.clean();
        networks.clean();
    }

    return { allow, check, forget, problem };
}

module.exports = { createLinks, isPublicAddress, readRedirect };
