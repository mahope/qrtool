'use strict';

const { HttpError } = require('./http');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GIVE_UP_MS = 30 * DAY; // no longer than the backups hold a deleted account
const PER_ROUND = 50;
const NAMES = { google: 'Google', apple: 'Apple' };

// Apple wants its access ended when the account is deleted or no longer uses it. The account goes at once and
// waits for nobody, and the token is kept alone until Apple has ended it. Call it in the
// transaction that deletes the account or the identity, before that. The admin command uses it too.
function keepAppleTokens(db, accountId, time) {
    db.prepare(`INSERT OR IGNORE INTO apple_revocations (token, created_at, next_at)
        SELECT token, ?2, ?2 FROM identities WHERE account_id = ?1 AND provider = 'apple' AND token IS NOT NULL`).run(accountId, time);
}

// Who an account is at Google and Apple, and whether the two answer. google and apple are the
// clients (google.js, apple.js), or null when that login is switched off.
function createIdentities({ db, google = null, apple = null, log, now }) {
    const clients = { google, apple };
    const trouble = new Map(Object.keys(NAMES).map(provider => [provider, { inARow: 0, at: -Infinity, loggedAt: -Infinity, otherAppAt: -Infinity }]));

    const find = ({ provider, subject }) => db.prepare(`SELECT accounts.* FROM identities JOIN accounts ON accounts.id = identities.account_id
        WHERE provider = ? AND subject = ?`).get(provider, subject);

    function add(accountId, { provider, subject, token }) {
        db.prepare('INSERT INTO identities (provider, subject, account_id, token, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
            .run(provider, subject, accountId, token, now());
        db.prepare('DELETE FROM login_handoffs WHERE provider = ? AND subject = ?').run(provider, subject);
    }

    function remove(accountId, provider) {
        if (provider === 'apple') keepAppleTokens(db, accountId, now());
        db.prepare('DELETE FROM identities WHERE account_id = ? AND provider = ?').run(accountId, provider);
    }

    // Any of Apple's tokens can end the access, and the newest is the least likely to have ended by itself.
    function renew({ provider, subject, token }) {
        if (token) db.prepare('UPDATE identities SET token = ? WHERE provider = ? AND subject = ?').run(token, provider, subject);
    }

    const providersOf = accountId => db.prepare('SELECT DISTINCT provider FROM identities WHERE account_id = ?').all(accountId).map(row => row.provider);

    // Returns the identity, or throws loginFailed for what a visitor can cause and loginDown for the rest.
    // The log gets the reason in our words, never an answer, a token or an address.
    async function identify(provider, proof) {
        const state = trouble.get(provider);
        try {
            const identity = await clients[provider].identify(proof);
            state.inARow = 0;
            return identity;
        } catch (error) {
            if (error.visitor) {
                // Anyone can have a real token for another app, so it sets off no alarm. But a wrong bundle id looks the same.
                if (error.otherApp && now() - state.otherAppAt >= HOUR) {
                    state.otherAppAt = now();
                    log('login with Apple refused: the token was for another app. If nobody can log in with Apple, see if APPLE_LOGIN_BUNDLE_ID is right');
                }
                throw new HttpError(400, 'loginFailed');
            }
            state.inARow += 1;
            state.at = now();
            if (now() - state.loggedAt >= 10 * MINUTE) {
                state.loggedAt = now();
                log(`login with ${NAMES[provider]} does not work: ${'visitor' in error ? error.message : 'unexpected error'}`);
            }
            throw new HttpError(502, 'loginDown', { provider: NAMES[provider] });
        }
    }

    let revoking = false;
    async function maintain() {
        const { changes } = db.prepare('DELETE FROM apple_revocations WHERE created_at <= ?').run(now() - GIVE_UP_MS);
        if (changes) log(`gave up ending Apple's access for ${changes} deleted account(s) after 30 days`);
        if (!apple || revoking) return;
        revoking = true;
        try {
            let failures = 0;
            for (const row of db.prepare('SELECT * FROM apple_revocations WHERE next_at <= ? ORDER BY next_at LIMIT ?').all(now(), PER_ROUND)) {
                try {
                    await apple.revoke(row.token);
                    failures = 0;
                    db.prepare('DELETE FROM apple_revocations WHERE id = ?').run(row.id);
                } catch (error) {
                    log(`Apple's access for a deleted account not ended, tried again later: ${'visitor' in error ? error.message : 'unexpected error'}`);
                    db.prepare('UPDATE apple_revocations SET attempts = attempts + 1, next_at = ? WHERE id = ?')
                        .run(now() + Math.min(5 * MINUTE * 2 ** row.attempts, 6 * HOUR), row.id);
                    if (++failures === 3) return; // the others would fail too
                }
            }
        } finally {
            revoking = false;
        }
    }

    // Right after a deletion: somebody who comes back at once must not have the new access ended by the
    // old token. Nobody waits for Apple, and maintain tries again.
    const revokeSoon = () => { maintain().catch(error => log(`Apple's access not ended: ${error.message}`)); };

    // What a monitor outside the service needs to hear, or null.
    function problem() {
        for (const [provider, { inARow, at }] of trouble) {
            if (clients[provider] && inARow >= 3 && now() - at < HOUR) return `login with ${NAMES[provider]} does not work`;
        }
        const { at } = db.prepare('SELECT min(created_at) AS at FROM apple_revocations').get();
        return at !== null && now() - at > DAY ? 'deleted accounts have waited over a day for Apple' : null;
    }

    return { add, find, googleUrl: google?.authorizeUrl, identify, on: provider => Boolean(clients[provider]), maintain, problem, providersOf, remove, renew, revokeSoon };
}

module.exports = { createIdentities, keepAppleTokens };
