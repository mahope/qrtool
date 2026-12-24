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

const DAY = 24 * 60 * 60 * 1000;
const MAX_LENGTH = 2000;
const MAX_HOPS = 5;
const MAX_CACHED = 1000;
const QUIET_MS = 10 * 60 * 1000;
// The longest Google lets a warning be shown when the answer does not say (Service Specific Terms, "Web Risk").
const NO_EXPIRY_MS = 30 * 60 * 1000;

// The customer of these cannot choose the address in the code, so it hides where it leads.
const REDIRECTORS = [...SHORTENERS, 'qrco.de', 'qrs.ly', 'me-qr.com'];
const LOCAL_NAMES = /(^|\.)(localhost|local|internal|lan|home\.arpa|test|invalid|onion)$/;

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
    url.hostname = url.hostname.replace(/\.$/, '');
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
            response.destroy();
            // Node reads headers as latin1; browsers read an address in one as UTF-8.
            resolve([301, 302, 303, 307, 308].includes(response.statusCode) && location ? Buffer.from(location, 'latin1').toString('utf8') : null);
        });
        request.on('error', reject);
        request.end();
    });
}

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
    const limiter = createLimiter(now);
    const cached = new Map(); // address -> { type, expires }; only what Google lets us keep
    let running = 0;

    const logSometimes = message => limiter.take(message, 1, QUIET_MS) && log(message);

    const slugOf = url => (url.host === redirectHost && /^\/k\/([a-z0-9]+)\/?$/.exec(url.pathname)?.[1]) || null;
    const isShort = url => REDIRECTORS.some(domain => within(url.hostname, domain));

    async function ask(url, signal) {
        if (!isPublicHost(url.hostname)) return UNKNOWN;
        if (safety.refused(url.href)) return OURS;
        const known = cached.get(url.href);
        if (known?.expires > now()) return warn(known.type, 'google', known.expires);
        if (!limiter.take('day', config.linkCheck.daily, DAY)) {
            if (limiter.take('day logged', 1, DAY)) log(`link check: the daily limit of ${config.linkCheck.daily} is reached, so the app is told that links could not be checked`);
            return UNKNOWN;
        }
        let found;
        try {
            found = await untilAborted(signal, webRisk(url.href, signal));
        } catch {
            // Not the error: it can quote an answer with the address in it.
            logSometimes('link check: no answer from Web Risk');
            return UNKNOWN;
        }
        if (!found.threat) return CLEAN;
        // Google does not allow a warning to be shown after this.
        const expires = found.expires ?? now() + NO_EXPIRY_MS;
        if (expires <= now()) return UNKNOWN;
        const type = found.threat.toLowerCase();
        if (cached.size >= MAX_CACHED) cached.delete(cached.keys().next().value);
        cached.set(url.href, { type, expires });
        return warn(type, 'google', expires);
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

    async function lookUp(start) {
        const hidden = Boolean(slugOf(start)) || isShort(start);
        const answer = (verdict, target) => ({ warning: null, ...verdict, redirect: hidden ? { pointsTo: target?.href ?? null } : null });
        if (running >= maxAtOnce) {
            logSometimes('link check: too many at once');
            return answer(UNKNOWN);
        }
        running += 1;
        try {
            const signal = AbortSignal.timeout(deadlineMs);
            if (!hidden) return answer(await ask(start, signal));
            const first = slugOf(start) ? CLEAN : ask(start, signal);
            const { url, verdict } = await follow(start, signal);
            const verdicts = await Promise.all([first, verdict || (url ? ask(url, signal) : UNKNOWN)]);
            const worst = ['warning', 'unknown', 'none'].map(result => verdicts.find(one => one.result === result)).find(Boolean);
            return answer(worst, url);
        } finally {
            running -= 1;
        }
    }

    // Our own codes first: the service itself can run on a local address.
    const mayAsk = url => Boolean(slugOf(url)) || isPublicHost(url.hostname);

    // Returns null for something the app should not have sent.
    async function check(input) {
        const url = input && input.length <= MAX_LENGTH ? clean(input) : null;
        return url && mayAsk(url) ? lookUp(url) : null;
    }

    function forget() {
        limiter.clean();
        for (const [address, { expires }] of cached) if (expires <= now()) cached.delete(address);
    }

    return { check, forget };
}

module.exports = { createLinks, isPublicAddress, readRedirect };
