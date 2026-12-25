'use strict';

const crypto = require('node:crypto');

const { transaction } = require('./db');
const { HttpError } = require('./http');
const mails = require('./mails');
const { createPasswords } = require('./passwords');

const DAY = 24 * 60 * 60 * 1000;
const LOGIN_MS = 15 * 60 * 1000;
const SESSION_MS = 30 * DAY;
const API_TOKEN_MS = 90 * DAY; // from the last day the app was used
const CODE_ATTEMPTS = 5; // wrong guesses at one mailed code
const WRONG_CODES_PER_DAY = 20; // wrong guesses for one address, across codes
const WRONG_PASSWORDS_PER_DAY = 20; // the same for passwords, counted apart so they never close for codes

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

function parseEmail(input) {
    const email = String(input || '').trim().toLowerCase();
    return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(email) ? email : null;
}

// Login by mail, for the pages (link and cookie) and the app (code and token).
// The two kinds of keys are in separate tables, so neither opens the other's door.
// networks, emails and guesses are limiters (http.js), one for each kind of key.
function createLogins({ db, config, send, networks, emails, guesses, log, now, passwords = createPasswords() }) {
    const { review } = config; // null, unless the stores are reviewing the app (review.js)
    const sending = new Map(); // address -> login mails the mail server has not answered for
    const wrongCodes = email => `wrong-code:${email}`;
    const session = db.prepare(`SELECT accounts.* FROM sessions JOIN accounts ON accounts.id = sessions.account_id
        WHERE sessions.hash = ? AND sessions.expires_at > ?`);
    const apiToken = db.prepare(`SELECT accounts.*, api_tokens.expires_at AS token_expires_at
        FROM api_tokens JOIN accounts ON accounts.id = api_tokens.account_id WHERE api_tokens.hash = ? AND api_tokens.expires_at > ?`);

    // Sends a login mail within the limits. build() stores what the mail needs and returns it.
    async function sendMail(email, ip, build) {
        if (!networks.take('login', ip, 20)) throw new HttpError(429, 'tooMany');
        // Anyone can ask for links to someone else's address. The window is as long
        // as a link lives, so an owner who is refused still has working links in the
        // inbox. The slot is taken before sending, or parallel requests would pass
        // the limit, and given back if the mail fails. Until then nothing may have
        // arrived, so the refusal must not say that links were sent.
        const slot = emails.take(`login:${email}`, 5, LOGIN_MS);
        if (!slot) throw new HttpError(429, sending.has(email) ? 'stillSending' : 'alreadySent', { email });
        sending.set(email, (sending.get(email) || 0) + 1);
        try {
            await send(email, await build());
        } catch (error) {
            slot.count -= 1;
            throw error;
        } finally {
            const left = sending.get(email) - 1;
            if (left) sending.set(email, left);
            else sending.delete(email);
        }
    }

    function newLink(email, lang) {
        const token = randomToken();
        db.prepare('INSERT INTO login_tokens (hash, email, lang, expires_at) VALUES (?, ?, ?, ?)').run(sha256(token), email, lang, now() + LOGIN_MS);
        return `${config.baseUrl}/login/${token}`;
    }

    const sendLink = (email, lang, ip) => sendMail(email, ip, () => mails.login({ lang, url: newLink(email, lang), config }));

    // Returns the id the app must send back with the code. The code's hash includes
    // it, so the few possible codes cannot be tried against a copy of the database,
    // and a stranger's guesses never use up the owner's code. The mail has a link for
    // the browser too: these mails share the limit, and a refusal promises a working link.
    // A new password is only stored beside the code, and is the account's when the code is used:
    // nobody can choose one for an address they cannot read.
    async function sendCode(email, lang, ip, { password } = {}) {
        if (emails.full(wrongCodes(email), WRONG_CODES_PER_DAY)) throw new HttpError(429, 'tooManyCodes');
        const loginId = randomToken();
        await sendMail(email, ip, async () => {
            const hash = password === undefined ? null : await passwords.hash(password);
            const code = String(crypto.randomInt(1e6)).padStart(6, '0');
            transaction(db, () => {
                db.prepare('INSERT INTO login_codes (hash, code_hash, email, lang, expires_at) VALUES (?, ?, ?, ?, ?)')
                    .run(sha256(loginId), sha256(`${loginId}:${code}`), email, lang, now() + LOGIN_MS);
                // The stores' reviewers share a fixed code, so none of them may change how the others get in.
                if (hash && email !== review?.email) db.prepare('INSERT INTO login_additions (login, password) VALUES (?, ?)').run(sha256(loginId), hash);
            });
            return mails.loginCode({ lang, code, adds: hash && 'password', url: newLink(email, lang), config });
        });
        return { loginId, expiresIn: LOGIN_MS / 1000 };
    }

    // The account is created on first login, not when the mail is asked for.
    // One made by the previous version during a deploy has no app_user_id yet.
    function openAccount({ email, lang }) {
        db.prepare(`INSERT INTO accounts (email, lang, app_user_id, created_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (email) DO UPDATE SET app_user_id = excluded.app_user_id WHERE app_user_id IS NULL`)
            .run(email, lang, email === review?.email ? review.appUserId : crypto.randomUUID(), now());
        return db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
    }

    const linkLanguage = token => db.prepare('SELECT lang FROM login_tokens WHERE hash = ? AND expires_at > ?').get(sha256(token), now())?.lang;

    // Returns the session, or null when the link is used or too old.
    function useLink(token) {
        const value = randomToken();
        return transaction(db, () => {
            const row = db.prepare('DELETE FROM login_tokens WHERE hash = ? AND expires_at > ? RETURNING email, lang').get(sha256(token), now());
            if (!row) return null;
            db.prepare('INSERT INTO sessions (hash, account_id, expires_at) VALUES (?, ?, ?)').run(sha256(value), openAccount(row).id, now() + SESSION_MS);
            return value;
        });
    }

    // For the stores' reviewers the fixed code replaces the mailed one, which nobody has seen.
    // Everything around it is the same: the login id, the 15 minutes and every limit.
    function isRight(row, loginId, given) {
        const code = given.replace(/\s/g, '');
        if (row.email === review?.email) return review.isCode(code);
        return sha256(`${loginId}:${code}`) === row.code_hash;
    }

    // Returns the app's token. The counters are taken first and given back after a right code.
    function useCode(loginId, code, ip) {
        const networkSlot = networks.take('wrong code', ip, 30);
        if (!networkSlot) throw new HttpError(429, 'tooMany');
        const row = db.prepare('SELECT * FROM login_codes WHERE hash = ? AND expires_at > ? AND attempts < ?').get(sha256(loginId), now(), CODE_ATTEMPTS);
        if (!row) throw new HttpError(410, 'codeExpired');
        const slot = emails.take(wrongCodes(row.email), WRONG_CODES_PER_DAY, DAY);
        if (!slot) throw new HttpError(429, 'tooManyCodes');
        if (!isRight(row, loginId, code)) {
            db.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE hash = ?').run(row.hash);
            throw new HttpError(400, 'codeWrong');
        }
        networkSlot.giveBack();
        slot.count -= 1;
        const { token, account, added } = transaction(db, () => {
            const known = accountOf(row.email);
            const additions = db.prepare('SELECT * FROM login_additions WHERE login = ?').get(row.hash);
            db.prepare('DELETE FROM login_codes WHERE hash = ?').run(row.hash);
            const opened = openAccount(row);
            if (additions?.password) setPassword(opened, additions.password);
            return { token: newToken(opened.id), account: opened, added: known && additions?.password && 'password' };
        });
        if (added) tell(account, added);
        return token;
    }

    const accountOf = email => db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);

    function newToken(accountId) {
        const token = randomToken();
        // From here on the app knows the account's app_user_id, so RevenueCat can too.
        db.prepare('UPDATE accounts SET app_used = 1 WHERE id = ?').run(accountId);
        db.prepare('INSERT INTO api_tokens (hash, account_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), accountId, now() + API_TOKEN_MS);
        return token;
    }

    // Logs everybody out, and ends the links and codes on their way: whoever sets a new password may do it
    // because somebody else got in.
    function endAll({ id, email }) {
        db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id);
        db.prepare('DELETE FROM api_tokens WHERE account_id = ?').run(id);
        db.prepare('DELETE FROM login_tokens WHERE email = ?').run(email);
        db.prepare('DELETE FROM login_codes WHERE email = ?').run(email);
    }

    function setPassword(account, hash) {
        endAll(account);
        db.prepare('INSERT OR REPLACE INTO passwords (account_id, hash, created_at) VALUES (?, ?, ?)').run(account.id, hash, now());
    }

    // To the owner, who may not be the one who did it. Nobody waits for the mail server.
    function tell({ email, lang }, added) {
        Promise.resolve().then(() => send(email, mails.loginAdded({ lang, added, config })))
            .catch(error => log(`mail about a new way to log in not sent: ${error.message}`));
    }

    // Returns the app's token. The answer, and the time it takes, is the same for a wrong password, an account
    // without one and an address without an account.
    async function usePassword(email, password, ip) {
        if (!networks.take('password', ip, 100)) throw new HttpError(429, 'tooMany');
        const networkSlot = networks.take('wrong password', ip, 30);
        if (!networkSlot) throw new HttpError(429, 'tooMany');
        const slot = guesses.take(email, WRONG_PASSWORDS_PER_DAY, DAY);
        if (!slot) throw new HttpError(429, 'tooManyPasswords');
        const stored = () => db.prepare('SELECT account_id AS id, hash FROM passwords JOIN accounts ON accounts.id = account_id WHERE email = ?').get(email);
        const before = stored();
        let right;
        try {
            right = await passwords.verify(password, before?.hash ?? null);
        } catch (error) {
            networkSlot.giveBack();
            slot.count -= 1;
            throw error;
        }
        // It may have been changed or removed, or the account deleted, while this was calculated.
        const after = stored();
        if (!right || after?.id !== before.id || after.hash !== before.hash) throw new HttpError(400, 'loginWrong');
        networkSlot.giveBack();
        slot.count -= 1;
        return transaction(db, () => newToken(before.id));
    }

    const waysIn = accountId => ({ password: Boolean(db.prepare('SELECT 1 FROM passwords WHERE account_id = ?').get(accountId)) });
    const removePassword = accountId => db.prepare('DELETE FROM passwords WHERE account_id = ?').run(accountId);

    function tokenAccount(token) {
        const account = apiToken.get(sha256(token), now());
        if (account && account.token_expires_at < now() + API_TOKEN_MS - DAY) {
            db.prepare('UPDATE api_tokens SET expires_at = ? WHERE hash = ?').run(now() + API_TOKEN_MS, sha256(token));
        }
        return account;
    }

    function clean() {
        for (const table of ['login_tokens', 'login_codes', 'sessions', 'api_tokens']) {
            db.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).run(now());
        }
    }

    return {
        clean, linkLanguage, removePassword, sendCode, sendLink, tokenAccount, useCode, useLink, usePassword, waysIn,
        sessionAccount: value => session.get(sha256(value), now()),
        endSession: value => db.prepare('DELETE FROM sessions WHERE hash = ?').run(sha256(value)),
        endToken: token => db.prepare('DELETE FROM api_tokens WHERE hash = ?').run(sha256(token))
    };
}

module.exports = { SESSION_MS, createLogins, parseEmail };
