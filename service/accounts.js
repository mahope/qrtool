'use strict';

const crypto = require('node:crypto');

const { transaction } = require('./db');
const { HttpError } = require('./http');
const { keepAppleTokens } = require('./identities');
const { parseTarget, sameHost, samePage, warningsOf } = require('./safety');

const DAY = 24 * 60 * 60 * 1000;
const SLUG_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'; // no 0/o, 1/i/l
const SLUG_LENGTH = 7;

// Slugs are never handed out again: a printed code must not open a
// stranger's page after its owner deletes it. A blocked one stays blocked.
const RETIRE = "INSERT OR IGNORE INTO retired_slugs (slug, blocked) SELECT slug, state = 'blocked' FROM codes WHERE";

// Making a formatter is slow, and every scan needs the day, so there is only one.
const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen' });
const dayOf = ms => dayFormat.format(ms);

// What an owner can do with codes and the account. The pages (app.js) and the
// app's API (api.js) both go through here, so the rules are the same.
// Refusals the owner can correct are returned as { error }, a key in strings.js.
function createAccounts({ db, config, billing, safety, storeDeletions, identities = null, now }) {
    const ownHosts = [...new Set([config.baseUrl, config.redirectUrl])].map(url => new URL(url).host);
    const taken = db.prepare('SELECT 1 FROM codes WHERE slug = ?1 UNION ALL SELECT 1 FROM retired_slugs WHERE slug = ?1');

    const listCodes = account => db.prepare(`SELECT codes.*, coalesce((SELECT sum(count) FROM scans WHERE code_id = codes.id), 0) AS total
        FROM codes WHERE account_id = ? ORDER BY created_at DESC, id DESC`).all(account.id);

    function ownCode(account, id) {
        const code = db.prepare('SELECT * FROM codes WHERE id = ? AND account_id = ?').get(Number(id), account.id);
        if (!code) throw new HttpError(404, 'notFound');
        return code;
    }

    // The last 30 days that had scans, newest first.
    function scansOf(code) {
        const days = db.prepare('SELECT day, count FROM scans WHERE code_id = ? AND day >= ? ORDER BY day DESC').all(code.id, dayOf(now() - 29 * DAY));
        const { total } = db.prepare('SELECT coalesce(sum(count), 0) AS total FROM scans WHERE code_id = ?').get(code.id);
        return { days, total, recent: days.reduce((sum, row) => sum + row.count, 0) };
    }

    // { name, target, result } or { error }
    async function readCode(data) {
        const name = String(data.name || '').trim();
        if (!name || name.length > 80) return { error: 'nameMissing' };
        const parsed = parseTarget(data.target, ownHosts);
        if (parsed.error) return parsed;
        return { name, target: parsed.url, result: await safety.check(parsed.url) };
    }

    // { checkedAt } or { error }. Call it in the transaction that saves the target:
    // block-domain may have refused the domain and ended the release since the lookup.
    function judge({ target, result }, id = null) {
        const { threat, checked } = safety.recheck(target, result);
        const released = db.prepare('SELECT released_target FROM codes WHERE id = ?').get(id)?.released_target;
        const blocked = db.prepare("SELECT 1 FROM codes WHERE target = ? AND state = 'blocked'").get(target);
        if (target !== released && (threat || blocked)) return { error: 'targetThreat' };
        return { checkedAt: checked ? now() : null };
    }

    function newSlug() {
        for (;;) {
            const slug = Array.from({ length: SLUG_LENGTH }, () => SLUG_ALPHABET[crypto.randomInt(SLUG_ALPHABET.length)]).join('');
            if (!taken.get(slug)) return slug;
        }
    }

    // { id } or { error }
    async function createCode(account, data) {
        if (!billing.hasAccess(account.id)) throw new HttpError(403, 'needSubscription');
        const read = await readCode(data);
        if (read.error) return read;
        return transaction(db, () => {
            const verdict = judge(read);
            if (verdict.error) return verdict;
            const { count } = db.prepare('SELECT count(*) AS count FROM codes WHERE account_id = ?').get(account.id);
            if (count >= billing.maxCodesOf(account.id)) return { error: 'maxReached' };
            const { lastInsertRowid } = db.prepare('INSERT INTO codes (slug, account_id, name, target, checked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .run(newSlug(), account.id, read.name, read.target, verdict.checkedAt, now(), now());
            return { id: lastInsertRowid };
        });
    }

    // {} or { error }
    async function updateCode(account, code, data) {
        if (!billing.hasAccess(account.id)) return { error: 'needSubscription' };
        if (code.state === 'blocked') return { error: 'blockedNotice' };
        const read = await readCode(data);
        if (read.error) return read;
        return transaction(db, () => {
            const verdict = judge(read, code.id);
            if (verdict.error) return verdict;
            // A destination that was checked and is clean, new or not, lifts an automatic warning;
            // unchecked, the warning waits for the sweep. One set by a person stays until
            // a person lifts it, and so does a block made meanwhile, or a warning set or
            // given a new reason meanwhile on the same target. One from Web Risk also stays
            // when there is no key, or the owner could change the target and change it back.
            const current = db.prepare('SELECT * FROM codes WHERE id = ?').get(code.id);
            const seen = code.state === 'flagged' && code.state_reason === current?.state_reason;
            if (current && verdict.checkedAt !== null && safety.canClear(current) && (seen || current.target !== read.target)) {
                db.prepare("UPDATE codes SET state = 'active', state_by = NULL, state_reason = NULL WHERE id = ?").run(code.id);
            }
            db.prepare("UPDATE codes SET name = ?, target = ?, checked_at = ?, updated_at = ? WHERE id = ? AND state <> 'blocked'")
                .run(read.name, read.target, verdict.checkedAt, now(), code.id);
            // Rollback version: a target that had a warning gets it back with the target, also after a
            // release at another one. One from Web Risk only when Web Risk has not just found the
            // target clean: here only the daily check and a scan delete it then. What a person
            // has set meanwhile, a block too, stays, and a person's warning holds for the whole host.
            if (current && !samePage(current.target, read.target) && current.released_target !== read.target) {
                const earlier = warningsOf(db, code.id)
                    .find(given => (given.state_by === 'admin' ? sameHost(given.target, read.target) : samePage(given.target, read.target))
                        && given.state_reason !== 'BLOCKLIST' && (verdict.checkedAt === null || !safety.canClear({ ...given, state: 'flagged' })));
                if (earlier) {
                    db.prepare("UPDATE codes SET state = 'flagged', state_by = ?, state_reason = ? WHERE id = ? AND state_by IS NOT 'admin'")
                        .run(earlier.state_by, earlier.state_reason, code.id);
                }
            }
            return {};
        });
    }

    // {} or { error }
    function deleteCode(code, confirmed) {
        // Deleting it would hide the case from the operator.
        if (code.state === 'blocked') return { error: 'deleteBlocked' };
        if (!confirmed) return { error: 'confirmMissing' };
        transaction(db, () => {
            db.prepare(`${RETIRE} id = ?`).run(code.id);
            db.prepare('DELETE FROM codes WHERE id = ?').run(code.id);
        });
        return {};
    }

    // { gone } or { error, status }. gone: somebody else deleted it while this waited.
    async function deleteAccount(account, confirmed) {
        // Only Stripe's word is final here: news of a cancellation in a store can be
        // hours old, so closeAccount asks before it refuses.
        if (billing.deleteBlocker(account.id) === 'deleteAccountFirst') return { error: 'deleteAccountFirst', status: 409 };
        if (!confirmed) return { error: 'confirmMissing', status: 400 };
        let gone = true;
        const blocker = await billing.closeAccount(account, () => transaction(db, () => {
            // The admin command runs beside the service, so only here is it certain whose id it is.
            if (!db.prepare('SELECT 1 FROM accounts WHERE id = ? AND email = ?').get(account.id, account.email)) return;
            gone = false;
            db.prepare(`${RETIRE} account_id = ?`).run(account.id);
            db.prepare('DELETE FROM login_tokens WHERE email = ?').run(account.email);
            db.prepare('DELETE FROM login_codes WHERE email = ?').run(account.email);
            db.prepare(`DELETE FROM login_handoffs WHERE email = ?1 OR EXISTS (SELECT 1 FROM identities
                WHERE identities.account_id = ?2 AND identities.provider = login_handoffs.provider AND identities.subject = login_handoffs.subject)`).run(account.email, account.id);
            storeDeletions.add(account.id);
            keepAppleTokens(db, account.id, now());
            db.prepare('DELETE FROM accounts WHERE id = ?').run(account.id);
        }));
        if (!blocker) identities?.revokeSoon();
        return blocker ? { error: blocker, status: 409 } : { gone };
    }

    const setLanguage = (account, lang) => db.prepare('UPDATE accounts SET lang = ? WHERE id = ?').run(lang, account.id);

    return { createCode, deleteAccount, deleteCode, listCodes, ownCode, scansOf, setLanguage, updateCode };
}

module.exports = { createAccounts, dayOf };
