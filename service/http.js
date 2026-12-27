'use strict';

const { isIPv6 } = require('node:net');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// key names the text in strings.js, and values fill its placeholders.
class HttpError extends Error {
    constructor(status, key, values = {}) {
        super(key);
        this.status = status;
        this.key = key;
        this.values = values;
    }
}

// For all of it, however little comes at a time.
const BODY_MS = 8 * 1000;

// The sender decides how fast the body comes and whether it ever ends, so nothing may wait for this but the sender.
function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        let chunks = [];
        let size = 0;
        const done = (settle, value) => {
            clearTimeout(timer);
            chunks = null; // what still comes is thrown away
            settle(value);
        };
        const tooSlow = () => done(reject, new HttpError(408, 'tooSlow'));
        const timer = setTimeout(tooSlow, BODY_MS);
        req.on('data', chunk => {
            if (!chunks) return;
            size += chunk.length;
            if (size > limit) done(reject, new HttpError(413, 'error'));
            else chunks.push(chunk);
        });
        req.on('end', () => { if (chunks) done(resolve, Buffer.concat(chunks)); });
        // Whoever sent it has gone. Nobody hears the answer.
        req.on('error', tooSlow);
        req.on('close', () => { if (chunks) tooSlow(); });
    });
}

// What the answer to an error says to the program that asked, besides the status.
const headersFor = key => ({ waitedTooLong: { 'Retry-After': '5' }, tooSlow: { Connection: 'close' } })[key] || {};

const CLEAN_MS = 10 * 1000;

// Never more than maxKeys in memory, and never closed to new ones because it is full: a stranger
// who fills it would keep every new customer out. The keys that no longer count go first. Then
// either the oldest one goes (for networks, of which a stranger has plenty), or the least used
// one, never one that has reached its limit: that is for the limits on a mail address or an
// account, which nobody may lift by filling the memory. So keep the two kinds apart.
// The window starts with the first hit and ends for all of them at once, or each hit counts for its own
// time (`sliding`): then nobody gets twice the limit by waiting for the change.
function createLimiter(now, { maxKeys = 100000, evict = 'least used', name = 'keys', log = () => {}, sliding = false } = {}) {
    const hits = new Map(); // key -> { max, ends: when each hit stops counting }, the oldest key first
    let cleanedAt = -Infinity;
    let fullAt = -Infinity;
    let loggedAt = -Infinity;

    // The entry with the hits that still count, or undefined.
    function current(key) {
        const entry = hits.get(key);
        while (entry?.ends[0] <= now()) entry.ends.shift();
        return entry?.ends.length ? entry : void hits.delete(key);
    }

    function leastUsed() {
        let least = null;
        for (const [key, { ends, max }] of hits) {
            if (ends.length >= max || ends.length >= least?.count) continue;
            least = { key, count: ends.length };
            if (least.count <= 1) break;
        }
        return least?.key;
    }

    // Returns whether there is room for one more.
    function makeRoom() {
        if (hits.size < maxKeys) return true;
        if (now() - cleanedAt >= CLEAN_MS) clean();
        if (hits.size < maxKeys) return true;
        fullAt = now();
        if (now() - loggedAt >= DAY) {
            loggedAt = now();
            log(`the memory for limits is full of ${name}, so some are forgotten early`);
        }
        return hits.delete(evict === 'oldest' ? hits.keys().next().value : leastUsed());
    }

    // Returns { giveBack }, or null at the limit. A key without hits is not kept, so what is refused or
    // given back takes no room. Ask for the limit a stranger pays for before the one on somebody's address.
    const take = (key, max, windowMs = HOUR) => {
        let entry = current(key);
        if (entry?.ends.length >= max) return null;
        if (!entry) {
            if (!makeRoom()) return null;
            entry = { max, ends: [] };
            hits.set(key, entry);
        }
        const end = sliding || !entry.ends.length ? now() + windowMs : entry.ends[0];
        entry.ends.push(end);
        let given = false;
        return {
            giveBack() {
                const place = given ? -1 : entry.ends.lastIndexOf(end);
                given = true;
                if (place >= 0) entry.ends.splice(place, 1);
                if (!entry.ends.length && hits.get(key) === entry) hits.delete(key);
            }
        };
    };
    const full = (key, max) => current(key)?.ends.length >= max;
    function clean() {
        cleanedAt = now();
        for (const [key, { ends }] of hits) if (ends.at(-1) <= now()) hits.delete(key);
    }
    // What a monitor outside the service needs to hear, or null. Never a key.
    const problem = () => (now() - fullAt < HOUR ? `too many ${name}` : null);
    return { take, full, clean, problem };
}

// The /48 around an IPv6 network, which one rented server can have. Anything else is its own.
const widerThan = network => network.replace(/^((?:[^:]+:){2}[^:]+):[^:]+::\/64$/, '$1::/48');

// Limits per network, as networkOf gives it. The /48 around an IPv6 network has a limit too, or
// its 65,536 networks would be as many visitors. It is higher, because a mobile network can
// have many customers in one, and a network at its own limit uses up nothing of it.
function createNetworkLimiter(now, options) {
    const limiter = createLimiter(now, { maxKeys: 50000, ...options, evict: 'oldest' });
    // Returns { giveBack }, or null at the limit.
    function take(name, network, max, { windowMs = HOUR, around = 10 * max } = {}) {
        const key = of => `${name} ${windowMs} ${of}`;
        if (limiter.full(key(network), max)) return null;
        const wide = widerThan(network);
        const counters = [];
        const giveBack = () => { for (const counter of counters) counter.giveBack(); };
        for (const [of, limit] of wide === network ? [[network, max]] : [[wide, around], [network, max]]) {
            const counter = limiter.take(key(of), limit, windowMs);
            if (!counter) {
                giveBack();
                return null;
            }
            counters.push(counter);
        }
        return { giveBack };
    }
    return { take, clean: limiter.clean, problem: limiter.problem };
}

// What a limit per address counts. One subscriber has a whole /64 of IPv6 addresses.
function networkOf(address) {
    if (!isIPv6(address)) return address;
    const mapped = /^::ffff:([\d.]+)$/i.exec(address);
    if (mapped) return mapped[1];
    const [head, tail] = address.split('%')[0].split('::').map(part => part.split(':').filter(Boolean));
    const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
    return `${groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

module.exports = { HttpError, createLimiter, createNetworkLimiter, headersFor, networkOf, readBody, widerThan };
