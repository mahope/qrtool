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

function createLimiter(now) {
    const hits = new Map();
    // Returns the counter, so the caller can give the hit back, or null at the limit.
    const take = (key, max, windowMs = HOUR) => {
        let entry = hits.get(key);
        if (!entry || entry.until <= now()) {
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
        for (const [key, entry] of hits) if (entry.until <= now()) hits.delete(key);
    };
    return { take, full, clean };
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
