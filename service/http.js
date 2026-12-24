'use strict';

const { isIPv6 } = require('node:net');

const HOUR = 60 * 60 * 1000;

// key names the text in strings.js, and values fill its placeholders.
class HttpError extends Error {
    constructor(status, key, values = {}) {
        super(key);
        this.status = status;
        this.key = key;
        this.values = values;
    }
}

function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > limit) reject(new HttpError(413, 'error'));
            else chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

const CLEAN_MS = 10 * 1000;

// Never more than maxKeys in memory. When it is full of keys that still count, new ones are
// refused: a stranger who fills it must not get the limits lifted.
function createLimiter(now, maxKeys = 100000) {
    const hits = new Map();
    let cleanedAt = -Infinity;
    const crowded = () => {
        if (hits.size < maxKeys) return false;
        if (now() - cleanedAt >= CLEAN_MS) clean();
        return hits.size >= maxKeys;
    };
    // Returns the counter, so the caller can give the hit back, or null at the limit.
    const take = (key, max, windowMs = HOUR) => {
        let entry = hits.get(key);
        if (!entry || entry.until <= now()) {
            if (!entry && crowded()) return null;
            entry = { count: 0, until: now() + windowMs };
            hits.set(key, entry);
        }
        if (entry.count >= max) return null;
        entry.count += 1;
        return entry;
    };
    const full = (key, max) => {
        const entry = hits.get(key);
        return Boolean(entry && entry.until > now() && entry.count >= max);
    };
    const clean = () => {
        cleanedAt = now();
        for (const [key, entry] of hits) if (entry.until <= now()) hits.delete(key);
    };
    return { take, full, clean, crowded };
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

module.exports = { HttpError, createLimiter, networkOf, readBody };
