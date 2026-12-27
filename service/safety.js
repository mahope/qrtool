'use strict';

const net = require('node:net');
const { transaction } = require('./db');

const MAX_TARGET_LENGTH = 2000;
const RECHECK_MS = 24 * 60 * 60 * 1000;
// The longest Google lets a warning be shown when the answer does not say (Service Specific Terms, "Web Risk").
const NO_EXPIRY_MS = 30 * 60 * 1000;
const MAX_REMEMBERED = 1000;
const RETRY_MS = 60 * 1000;
const BLOCKLISTED = { threat: 'BLOCKLIST', checked: true };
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
    if (ownHosts.includes(url.port ? `${host}:${url.port}` : host)) return { error: 'targetLoop' };
    if (SHORTENERS.some(domain => within(host, domain))) return { error: 'targetShortener' };
    if (url.href.length > MAX_TARGET_LENGTH) return { error: 'targetTooLong' };
    return { url: url.href };
}

// Google answers {} for a clean address. Everything else that is not a warning in the form
// it describes is not an answer, and must never be taken for a clean one.
function readAnswer(body) {
    const fail = () => { throw new Error('Web Risk: unexpected answer'); };
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail();
    if (!Object.keys(body).length) return { threat: null, expires: null };
    const { threatTypes, expireTime } = body.threat || {};
    if (body.error || !Array.isArray(threatTypes) || typeof threatTypes[0] !== 'string' || !/^[A-Z_]+$/.test(threatTypes[0])) fail();
    const expires = expireTime === undefined ? null : Date.parse(expireTime);
    if (Number.isNaN(expires)) fail();
    return { threat: threatTypes[0], expires };
}

// Google's Safe Browsing API is for non-commercial use only; Web Risk is the
// same data for paid products.
function createWebRisk({ key, fetch = globalThis.fetch }) {
    if (!key) return null;
    // { threat, expires }: expires is when the answer may no longer be shown, null when Google
    // does not say. Only uris:search: a single call to threatLists.computeDiff on the same Google
    // account makes every uris:search a hundred times as expensive.
    return async function lookup(target, signal = AbortSignal.timeout(5000)) {
        const query = new URLSearchParams([...THREATS.map(t => ['threatTypes', t]), ['uri', target]]);
        const response = await fetch(`https://webrisk.googleapis.com/v1/uris:search?${query}`, {
            headers: { 'X-Goog-Api-Key': key }, signal
        });
        if (!response.ok) throw new Error(`Web Risk: ${response.status}`);
        // What JSON.parse says can quote the answer.
        return readAnswer(await response.json().catch(error => { if (error instanceof SyntaxError) return null; throw error; }));
    };
}

// The same page written in another way: http or https with their usual ports, a dot after the host,
// "%6C" for "l", an empty query and what comes after "#" make no difference. new URL() has already
// made the host lower case. Everything else in the address makes it another page.
function pageOf(target) {
    const { hostname, port, pathname, search } = new URL(target);
    const path = (pathname + search).replace(/%[0-9a-f]{2}/gi, code => {
        const char = String.fromCharCode(parseInt(code.slice(1), 16));
        return /[\w.~-]/.test(char) ? char : code.toUpperCase();
    });
    return `${hostname.replace(/\.$/, '')}:${['80', '443'].includes(port) ? '' : port}${path}`;
}
const samePage = (a, b) => a === b || pageOf(a) === pageOf(b);
const hostOf = target => new URL(target).hostname.replace(/\.$/, '').replace(/^www\./, '');
const sameHost = (a, b) => hostOf(a) === hostOf(b);

// At version 8 (STAYS_ON in db.js) there is no such table and nothing to remember.
const remembers = db => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'warnings'").get());
// The warnings a code has got, a person's first. With id = null those of all codes.
const warningsOf = (db, id) => (!remembers(db) ? []
    : id === null ? db.prepare('SELECT * FROM warnings').all() : db.prepare('SELECT * FROM warnings WHERE code_id = ? ORDER BY state_by').all(id));

function forgetWarnings(db, id, target, by = ['admin', 'auto']) {
    for (const row of warningsOf(db, id)) {
        if (by.includes(row.state_by) && samePage(row.target, target)) db.prepare('DELETE FROM warnings WHERE code_id = ? AND target = ?').run(id, row.target);
    }
}

function createSafety({ db, webRisk, log, now }) {
    const domains = db.prepare('SELECT domain FROM blocked_domains');
    const refused = target => {
        const host = new URL(target).hostname.replace(/\.$/, '');
        return domains.all().some(row => within(host, row.domain));
    };
    const touch = db.prepare('UPDATE codes SET checked_at = ? WHERE id = ? AND target = ?');
    const releasedTarget = db.prepare('SELECT released_target FROM codes WHERE id = ?');
    // Without a Web Risk key only a blocklist warning can be cleared: not asking
    // Google is not the same as Google saying the site is clean.
    const lift = db.prepare(`UPDATE codes SET state = 'active', state_by = NULL, state_reason = NULL
        WHERE id = ? AND target = ? AND state = 'flagged' AND state_by = 'auto'
        AND (state_reason = 'BLOCKLIST' OR ?)`);
    const renewReason = db.prepare(`UPDATE codes SET state_reason = ?
        WHERE id = ? AND target = ? AND state = 'flagged' AND state_by = 'auto'`);

    // Google's warnings while they may be shown, for the warning page and the app. Only in memory.
    const remembered = new Map(); // target -> { threat, expires }
    // Returns the warning, or null when it has already expired.
    function remember(target, { threat, expires }) {
        const entry = { threat, expires: expires ?? now() + NO_EXPIRY_MS };
        if (entry.expires <= now()) return null;
        if (remembered.size >= MAX_REMEMBERED) remembered.delete(remembered.keys().next().value);
        remembered.set(target, entry);
        return entry;
    }
    const known = target => {
        const entry = remembered.get(target);
        return entry?.expires > now() ? entry : null;
    };

    // { threat, checked }: checked is false when Web Risk is unreachable, so the
    // sweep below tries again. The answer can be old when it arrives: pass it
    // through recheck() in the transaction that acts on it.
    async function check(target, signal) {
        if (refused(target)) return BLOCKLISTED;
        if (!webRisk) return { threat: null, checked: true };
        try {
            const found = await webRisk(target, signal);
            if (found.threat) remember(target, found);
            return { threat: found.threat, checked: true };
        } catch (error) {
            log(`target check failed: ${error.message}`);
            return { threat: null, checked: false };
        }
    }

    // block-domain runs in its own process. Inside a transaction it is either
    // seen here, or it waits and then has the written code checked again.
    const recheck = (target, result) => refused(target) ? BLOCKLISTED : result;

    // Whether the owner can lift the warning by saving a clean target, the same or a new one.
    const canClear = code => code.state === 'flagged' && code.state_by === 'auto' && (Boolean(webRisk) || code.state_reason === 'BLOCKLIST');

    // What our own warning (a person's, or the blocklist's) on a code is about: its address now
    // ('warning'), another page on the same host ('sameHost') or an address it had before ('moved').
    // null when it is for Google to say.
    function ourWarning(code) {
        if (refused(code.target)) return 'warning';
        const given = warningsOf(db, code.id).filter(row => row.state_by === code.state_by);
        const here = row => samePage(row.target, code.target);
        if (code.state_reason === 'BLOCKLIST' && !remembers(db)) return 'warning';
        if (code.state_by !== 'admin') return given.some(row => row.state_reason === 'BLOCKLIST' && code.state_reason === 'BLOCKLIST' && here(row)) ? 'warning' : null;
        if (given.some(here) || !remembers(db)) return 'warning';
        return given.some(row => sameHost(row.target, code.target)) ? 'sameHost' : 'moved';
    }

    // The keys in strings.js for what the owner of a flagged code is told. It says the same about
    // the address as the page a visitor sees.
    function ownerNotice(code, open) {
        const clears = canClear(code);
        const about = ourWarning(code) ?? (!remembers(db) || warningsOf(db, code.id).some(row => samePage(row.target, code.target)) ? 'warning' : 'moved');
        if (about !== 'warning') return ['flaggedEarlier', ...(!clears ? ['flaggedUntilUs'] : open ? ['flaggedRecheck'] : [])];
        if (!clears) return ['flaggedStays'];
        return open ? ['flaggedNotice', 'flaggedRecheck'] : ['flaggedEnded'];
    }

    // Only a clean answer from Web Risk ends what Web Risk said.
    const foundClean = (id, target) => { if (webRisk) forgetWarnings(db, id, target, ['auto']); };

    // The warning a code must have again when it comes back to this target, or null.
    // Not the blocklist's: that list is always at hand. A person's holds for the whole host, or a
    // "?1" would be enough to get rid of it. Only this code is affected, also where many share a host.
    function earlierWarning(id, target) {
        return warningsOf(db, id).find(given => (given.state_by === 'admin' ? sameHost(given.target, target)
            : given.state_reason !== 'BLOCKLIST' && samePage(given.target, target))) ?? null;
    }

    // Whether a person has marked this page in another code than this one.
    const markedElsewhere = (target, id) => warningsOf(db, null)
        .some(row => row.state_by === 'admin' && row.code_id !== id && samePage(row.target, target));

    // Returns whether the code was flagged.
    function record(code, result) {
        const { threat, checked } = recheck(code.target, result);
        const released = releasedTarget.get(code.id)?.released_target;
        // "AND target = ?": the owner may have changed it during the lookup,
        // and a person may have released it.
        if (threat && code.target !== released) {
            const { changes } = db.prepare(`UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = ?, checked_at = ?
                WHERE id = ? AND target = ? AND state = 'active' AND target IS NOT released_target`).run(threat, now(), code.id, code.target);
            if (changes) return true;
            // BLOCKLIST does not replace what Web Risk said: Web Risk was not asked.
            if (threat !== 'BLOCKLIST') renewReason.run(threat, code.id, code.target);
            touch.run(now(), code.id, code.target);
        } else if (checked) {
            touch.run(now(), code.id, code.target);
            lift.run(code.id, code.target, webRisk ? 1 : 0);
            if (!threat && webRisk) {
                db.prepare('UPDATE codes SET released_target = NULL WHERE id = ? AND target = ?').run(code.id, code.target);
                foundClean(code.id, code.target);
            }
        }
        return false;
    }

    // What to tell somebody who scans a code that Google once warned about. Google does not allow
    // an old answer to be shown, so it is asked again when the last one has expired.
    // { threat }: a warning to show; { ours }: we refuse the domain; { clean }: the warning is
    // lifted; {}: we do not know.
    const asking = new Map(); // target -> { answer, at }: many scans at once are one question
    async function renew(code) {
        if (refused(code.target)) return { ours: true };
        const entry = known(code.target);
        if (entry) return { threat: entry.threat };
        if (!webRisk) return {};
        let question = asking.get(code.target);
        if (!question || question.at <= now() - RETRY_MS) {
            question = { at: now(), answer: check(code.target, AbortSignal.timeout(2000)) };
            asking.set(code.target, question);
        }
        const result = await question.answer;
        if (!result.checked) return {};
        asking.delete(code.target);
        transaction(db, () => record(code, result));
        if (result.threat) return known(code.target) ? { threat: result.threat } : {};
        return { clean: true };
    }

    function forget() {
        for (const [target, { expires }] of remembered) if (expires <= now()) remembered.delete(target);
        for (const [target, { at }] of asking) if (at <= now() - RETRY_MS) asking.delete(target);
    }

    // Sites turn bad after the code is made, so targets are checked again daily.
    // A target a person released is not flagged again until it has been clean once:
    // then the mistake is corrected at Google, and a later hit is news.
    // Returns the slugs that were flagged.
    async function sweep(limit = 200) {
        const due = db.prepare(`SELECT id, slug, target FROM codes
            WHERE (state = 'active' OR (state = 'flagged' AND state_by = 'auto')) AND (checked_at IS NULL OR checked_at < ?)
            ORDER BY checked_at NULLS FIRST LIMIT ?`).all(now() - RECHECK_MS, limit);
        const flagged = [];
        for (const code of due) {
            const result = await check(code.target);
            if (transaction(db, () => record(code, result))) flagged.push(code.slug);
        }
        return flagged;
    }

    return { check, recheck, refused, canClear, ourWarning, ownerNotice, earlierWarning, markedElsewhere, foundClean, sweep, renew, remember, known, forget };
}

module.exports = { SHORTENERS, createSafety, createWebRisk, forgetWarnings, parseTarget, samePage, warningsOf, within };
