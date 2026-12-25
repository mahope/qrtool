'use strict';

const { HttpError } = require('./http');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NAMES = { google: 'Google', apple: 'Apple' };

// Who an account is at Google and Apple, and whether the two answer. google and apple are the
// clients (google.js, apple.js), or null when that login is switched off.
function createIdentities({ db, google = null, apple = null, log, now }) {
    const clients = { google, apple };
    const trouble = new Map(Object.keys(NAMES).map(provider => [provider, { inARow: 0, at: -Infinity, loggedAt: -Infinity }]));

    const find = ({ provider, subject }) => db.prepare(`SELECT accounts.* FROM identities JOIN accounts ON accounts.id = identities.account_id
        WHERE provider = ? AND subject = ?`).get(provider, subject);

    function add(accountId, { provider, subject, token }) {
        db.prepare('INSERT INTO identities (provider, subject, account_id, token, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
            .run(provider, subject, accountId, token, now());
        db.prepare('DELETE FROM login_handoffs WHERE provider = ? AND subject = ?').run(provider, subject);
    }

    const remove = (accountId, provider) => db.prepare('DELETE FROM identities WHERE account_id = ? AND provider = ?').run(accountId, provider);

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
            if (error.visitor) throw new HttpError(400, 'loginFailed');
            state.inARow += 1;
            state.at = now();
            if (now() - state.loggedAt >= 10 * MINUTE) {
                state.loggedAt = now();
                log(`login with ${NAMES[provider]} does not work: ${'visitor' in error ? error.message : 'unexpected error'}`);
            }
            throw new HttpError(502, 'loginDown', { provider: NAMES[provider] });
        }
    }

    // What a monitor outside the service needs to hear, or null.
    function problem() {
        for (const [provider, { inARow, at }] of trouble) {
            if (clients[provider] && inARow >= 3 && now() - at < HOUR) return `login with ${NAMES[provider]} does not work`;
        }
        return null;
    }

    return { add, find, googleUrl: google?.authorizeUrl, identify, on: provider => Boolean(clients[provider]), problem, providersOf, remove };
}

module.exports = { createIdentities };
