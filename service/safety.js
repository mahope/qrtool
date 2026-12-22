'use strict';

const net = require('node:net');

const MAX_TARGET_LENGTH = 2000;
const RECHECK_MS = 24 * 60 * 60 * 1000;
const THREATS = ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE'];

// A shortener hides the real destination and lets it change after the check.
const SHORTENERS = ['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'v.gd', 'buff.ly',
    'rebrand.ly', 'cutt.ly', 'shorturl.at', 'rb.gy', 't.ly', 'tiny.cc', 'bl.ink', 'short.io'];

const within = (host, domain) => host === domain || host.endsWith(`.${domain}`);

// Returns { url } or { error }, where error is a key in strings.js.
function parseTarget(input, ownHosts) {
    const text = String(input || '').trim();
    if (!text) return { error: 'targetMissing' };
    if (text.length > MAX_TARGET_LENGTH) return { error: 'targetTooLong' };
    let url;
    try {
        url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/]+:\d/.test(text) ? text : `https://${text}`);
    } catch {
        return { error: 'targetInvalid' };
    }
    if (!['http:', 'https:'].includes(url.protocol)) return { error: 'targetProtocol' };
    const host = url.hostname.replace(/\.$/, '');
    if (url.username || url.password || net.isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.')
        || /\.(local|internal|localhost|test|invalid|onion)$/.test(host)) return { error: 'targetInvalid' };
    if (ownHosts.includes(url.host)) return { error: 'targetLoop' };
    if (SHORTENERS.some(domain => within(host, domain))) return { error: 'targetShortener' };
    if (url.href.length > MAX_TARGET_LENGTH) return { error: 'targetTooLong' };
    return { url: url.href };
}

// Google's Safe Browsing API is for non-commercial use only; Web Risk is the
// same data for paid products.
function createWebRisk({ key, fetch = globalThis.fetch }) {
    if (!key) return null;
    return async function lookup(target) {
        const query = new URLSearchParams([...THREATS.map(t => ['threatTypes', t]), ['uri', target]]);
        const response = await fetch(`https://webrisk.googleapis.com/v1/uris:search?${query}`, {
            headers: { 'X-Goog-Api-Key': key }, signal: AbortSignal.timeout(5000)
        });
        if (!response.ok) throw new Error(`Web Risk: ${response.status}`);
        return (await response.json()).threat?.threatTypes?.[0] || null;
    };
}

function createSafety({ db, webRisk, log, now }) {
    const domains = db.prepare('SELECT domain FROM blocked_domains');

    // { threat, checked }: checked is false when Web Risk is unreachable, so the
    // sweep below tries again.
    async function check(target) {
        const host = new URL(target).hostname.replace(/\.$/, '');
        if (domains.all().some(row => within(host, row.domain))) return { threat: 'BLOCKLIST', checked: true };
        if (!webRisk) return { threat: null, checked: true };
        try {
            return { threat: await webRisk(target), checked: true };
        } catch (error) {
            log(`target check failed: ${error.message}`);
            return { threat: null, checked: false };
        }
    }

    // Sites turn bad after the code is made, so targets are checked again daily.
    // Returns the slugs that were flagged.
    async function sweep(limit = 200) {
        const due = db.prepare(`SELECT id, slug, target FROM codes
            WHERE state = 'active' AND (checked_at IS NULL OR checked_at < ?)
            ORDER BY checked_at NULLS FIRST LIMIT ?`).all(now() - RECHECK_MS, limit);
        const flagged = [];
        for (const code of due) {
            const { threat, checked } = await check(code.target);
            // "AND target = ?": the owner may have changed it during the lookup.
            if (threat) {
                const { changes } = db.prepare(`UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = ?, checked_at = ?
                    WHERE id = ? AND target = ? AND state = 'active'`).run(threat, now(), code.id, code.target);
                if (changes) flagged.push(code.slug);
            } else if (checked) {
                db.prepare('UPDATE codes SET checked_at = ? WHERE id = ? AND target = ?').run(now(), code.id, code.target);
            }
        }
        return flagged;
    }

    return { check, sweep };
}

module.exports = { createSafety, createWebRisk, parseTarget };
