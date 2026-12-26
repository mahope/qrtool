'use strict';

const crypto = require('node:crypto');

const { dayOf } = require('./accounts');
const { transaction } = require('./db');
const { parseEmail } = require('./email');
const { HttpError, widerThan } = require('./http');
const mails = require('./mails');
const { createPasswords } = require('./passwords');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LOGIN_MS = 15 * 60 * 1000;
const HANDOFF_MS = 2 * 60 * 1000;
const SESSION_MS = 30 * DAY;
const API_TOKEN_MS = 90 * DAY; // from the last day the app was used
const CODE_ATTEMPTS = 5; // wrong guesses at one mailed code
// Wrong guesses at the codes for one address, from one network and from all of them. A stranger's share must not close
// for the owner, and all of them together must not have a chance: docs/dynamic-codes.md has the sum.
const WRONG_CODES_FROM_ONE = 10;
const WRONG_CODES_PER_DAY = 40;
const WRONG_PASSWORDS_PER_DAY = 20; // the same for passwords, counted apart so they never close for codes
// Login mails to one address in LOGIN_MS, from one network and from all of them.
const MAILS_FROM_ONE = 3;
const MAILS = 5;
const MANY_MAILS = 1000; // in a day, from the whole service: far more than the customers ask for

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

// Never keeps the process running.
const afterwards = (ms, work) => setTimeout(work, ms).unref();

// The account with the address, made if there is none. One made by the previous version
// during a deploy has no app_user_id yet. It opens nothing: only a login does.
function openAccount(db, { email, lang }, review, now) {
    db.prepare(`INSERT INTO accounts (email, lang, app_user_id, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (email) DO UPDATE SET app_user_id = excluded.app_user_id WHERE app_user_id IS NULL`)
        .run(email, lang, email === review?.email ? review.appUserId : crypto.randomUUID(), now());
    return db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
}

// Login by mail, for the pages (link and cookie) and the app (code and token).
// The two kinds of keys are in separate tables, so neither opens the other's door.
// networks, emails, codeGuesses, passwordGuesses and testLimits are limiters (http.js), one for each kind of key.
function createLogins({ db, config, ways, send, networks, emails, codeGuesses, passwordGuesses, testLimits, identities, log, now, later = afterwards, passwords = createPasswords() }) {
    const { review } = config; // null, unless the stores are reviewing the app (review.js)
    const sending = new Map(); // address -> login mails the mail server has not answered for
    const mailsSent = new Map(); // hour -> login mails sent in it, for the monitor and the log
    const inTest = new Map(); // passwords chosen in the closed login test, until the code is used: see chooseInTest
    const startedAt = now();
    let loggedDay = dayOf(startedAt);
    // What one network does at one address. A whole /48 counts as one: a rented server can have that many.
    const shareOf = (email, ip) => `${email} ${widerThan(ip)}`;
    const noGuessLeft = (email, ip) => codeGuesses.full(shareOf(email, ip), WRONG_CODES_FROM_ONE) || codeGuesses.full(email, WRONG_CODES_PER_DAY);
    const session = db.prepare(`SELECT accounts.* FROM sessions JOIN accounts ON accounts.id = sessions.account_id
        WHERE sessions.hash = ? AND sessions.expires_at > ?`);
    const apiToken = db.prepare(`SELECT accounts.*, api_tokens.expires_at AS token_expires_at
        FROM api_tokens JOIN accounts ON accounts.id = api_tokens.account_id WHERE api_tokens.hash = ? AND api_tokens.expires_at > ?`);

    // Takes one of each: both, or none and null.
    function takeBoth(limiter, [one, max], [other, otherMax], windowMs) {
        if (limiter.full(one, max) || limiter.full(other, otherMax)) return null;
        const slots = [limiter.take(one, max, windowMs), limiter.take(other, otherMax, windowMs)];
        const giveBack = () => { for (const slot of slots) slot?.giveBack(); };
        if (slots.every(Boolean)) return { giveBack };
        giveBack();
        return null;
    }

    // Before every counter for the address, or one network could fill the memory with addresses.
    function countRequest(ip) {
        if (!networks.take('login', ip, 20)) throw new HttpError(429, 'tooMany');
    }

    // Sends a login mail within the limits for the address. build() stores what the mail needs and returns it.
    async function sendMail(email, ip, build) {
        // Anyone can ask for links to someone else's address. The window is as long
        // as a link lives, so an owner who is refused still has working links in the
        // inbox, unless they have used them, ended them with a code since (endMails)
        // or deleted the account.
        // The refusal must therefore not promise that they work. The slot is taken before sending, or parallel requests would pass
        // the limit, and given back if the mail fails. Until then nothing may have
        // arrived, so the refusal must not say that links were sent. One network cannot
        // have them all, or it could keep the owner from ever getting a code in the app.
        const slot = takeBoth(emails, [shareOf(email, ip), MAILS_FROM_ONE], [email, MAILS], LOGIN_MS);
        if (!slot) throw new HttpError(429, sending.has(email) ? 'stillSending' : 'alreadySent', { email });
        sending.set(email, (sending.get(email) || 0) + 1);
        try {
            await send(email, await build());
            countMail();
        } catch (error) {
            slot.giveBack();
            throw error;
        } finally {
            const left = sending.get(email) - 1;
            if (left) sending.set(email, left);
            else sending.delete(email);
        }
    }

    function countMail() {
        const hour = Math.floor(now() / HOUR);
        mailsSent.set(hour, (mailsSent.get(hour) || 0) + 1);
        for (const old of mailsSent.keys()) if (old <= hour - 24) mailsSent.delete(old);
    }

    function mailsInADay() {
        const since = Math.floor(now() / HOUR) - 24;
        return [...mailsSent].reduce((sum, [hour, count]) => sum + (hour > since ? count : 0), 0);
    }

    // For a monitor outside the service: never an address. Guessing at many addresses at once keeps
    // within the limits for each, but every five guesses need a mail. Anybody can read the answer, so it
    // only has the number when it is far too high.
    function problem() {
        const sent = mailsInADay();
        return sent >= MANY_MAILS ? `login mails in the last 24 hours: ${sent}, which is more than customers need` : null;
    }

    // Once a day, just after midnight in Denmark: what is normal, so MANY_MAILS can be chosen from it. The same
    // number as the monitor's, which counts whole hours, so the last 23 to 24 of them. Never an address.
    function logMails() {
        const today = dayOf(now());
        if (today === loggedDay) return;
        loggedDay = today;
        const hours = Math.floor((now() - startedAt) / HOUR);
        log(`login mails in the last 24 hours: ${mailsInADay()}${hours < 24 ? `, counted for ${hours} hours since the service started` : ''}`);
    }

    function newLink(email, lang) {
        const token = randomToken();
        db.prepare('INSERT INTO login_tokens (hash, email, lang, expires_at) VALUES (?, ?, ?, ?)').run(sha256(token), email, lang, now() + LOGIN_MS);
        return `${config.baseUrl}/login/${token}`;
    }

    async function sendLink(email, lang, ip) {
        countRequest(ip);
        await sendMail(email, ip, () => mails.login({ lang, url: newLink(email, lang), config }));
    }

    // Returns the id the app must send back with the code. The code's hash includes
    // it, so the few possible codes cannot be tried against a copy of the database,
    // and a stranger's guesses never use up the owner's code. The mail has a link for
    // the browser too: these mails share the limit, and a refusal points to the links that were sent.
    // A new password is only stored beside the code, and is the account's when the code is used:
    // nobody can choose one for an address they cannot read.
    // The same goes for a person at Google or Apple whose address must be shown to be theirs (`link`).
    async function sendCode(email, lang, ip, { password, link } = {}) {
        if (config.loginTest && password !== undefined && link === undefined) return chooseInTest(email, lang, ip, password);
        const identity = link === undefined ? null : db.prepare('SELECT * FROM login_handoffs WHERE hash = ? AND challenge IS NULL AND email = ? AND expires_at > ?').get(sha256(link), email, now());
        if (link !== undefined && !(identity && ways.admits(identity))) throw new HttpError(410, 'handoffExpired');
        countRequest(ip);
        if (noGuessLeft(email, ip)) throw new HttpError(429, 'tooManyCodes'); // the code could not be used
        const loginId = randomToken();
        await sendMail(email, ip, async () => {
            const hash = password === undefined ? null : await passwords.hash(password);
            const code = String(crypto.randomInt(1e6)).padStart(6, '0');
            transaction(db, () => {
                db.prepare('INSERT INTO login_codes (hash, code_hash, email, lang, expires_at) VALUES (?, ?, ?, ?, ?)')
                    .run(sha256(loginId), sha256(`${loginId}:${code}`), email, lang, now() + LOGIN_MS);
                // The stores' reviewers share a fixed code, so none of them may change how the others get in.
                if ((hash || identity) && email !== review?.email) {
                    db.prepare('INSERT INTO login_additions (login, password, provider, subject, token) VALUES (?, ?, ?, ?, ?)')
                        .run(sha256(loginId), hash, identity?.provider ?? null, identity?.subject ?? null, identity?.token ?? null);
                }
            });
            return mails.loginCode({ lang, code, adds: [hash && 'password', identity?.provider].filter(Boolean), url: newLink(email, lang), config });
        });
        return { loginId, expiresIn: LOGIN_MS / 1000 };
    }

    // A password chosen in the closed login test (login-ways.js). Everybody gets the same answers after the same
    // work, here and in useCode, but only the tester gets a mail. It is kept in memory and has limits of
    // its own, so nothing a stranger does here is stored or counts against the codes that everybody gets by mail.
    // For the others only a hash of the address is kept, for the limits. The time a hash takes bounds how many can wait.
    async function chooseInTest(email, lang, ip, password) {
        const who = sha256(email);
        const slots = [networks.take('choose password', ip, 20)];
        if (!slots[0]) throw new HttpError(429, 'tooMany');
        const [share, all] = testGuesses(who, ip);
        if (testLimits.full(...share) || testLimits.full(...all)) throw new HttpError(429, 'tooManyCodes');
        slots.push(takeBoth(testLimits, [`mail ${who} ${widerThan(ip)}`, MAILS_FROM_ONE], [`mail ${who}`, MAILS], LOGIN_MS));
        if (!slots[1]) throw new HttpError(429, 'tooMany');
        let hash;
        try {
            hash = await passwords.hash(password);
        } catch (error) {
            for (const slot of slots) slot.giveBack();
            throw error;
        }
        const loginId = randomToken();
        const code = String(crypto.randomInt(1e6)).padStart(6, '0');
        const codeHash = sha256(`${loginId}:${code}`);
        const row = { who, email: null, code_hash: null, attempts: 0, expires_at: now() + LOGIN_MS };
        if (ways.allows('password', accountOf(email)?.id)) {
            Object.assign(row, { email, lang, password: hash, code_hash: codeHash });
            // Making a mail holds up whoever calls next, so it is made at a random moment. Only then would the time
            // of the answer, or of the next call, not tell whose address it was.
            later(crypto.randomInt(1000, 5001), async () => {
                // Nobody waits for this, so an error that got out would stop the service, and the printed codes with it.
                try {
                    // The code may have been ended or grown old, or the test closed, while it waited.
                    if (!row.email || row.expires_at <= now() || !ways.allows('password', accountOf(email)?.id)) return;
                    await send(email, mails.loginCode({ lang, code, adds: ['password'], url: newLink(email, lang), config }));
                    countMail();
                } catch (error) {
                    log(`mail in the closed login test not sent: ${error.message}`);
                }
            });
        }
        inTest.set(sha256(loginId), row);
        return { loginId, expiresIn: LOGIN_MS / 1000 };
    }

    const testGuesses = (who, ip) => [[`guess ${who} ${widerThan(ip)}`, WRONG_CODES_FROM_ONE], [`guess ${who}`, WRONG_CODES_PER_DAY]];

    // Google or Apple can say that an address was somebody's once, which is enough for a new account. It may be
    // somebody else's now. So when it is shown whose it is, by mail or by the one who runs the mailbox,
    // whoever made the account is logged out and loses the way in: else they could wait there for the owner.
    function prove({ id }) {
        if (!db.prepare('DELETE FROM unproven_emails WHERE account_id = ?').run(id).changes) return;
        shutOut(id);
    }

    // Afterwards only the mailbox opens the account.
    function shutOut(id) {
        endAccess(id);
        db.prepare('DELETE FROM passwords WHERE account_id = ?').run(id);
        for (const provider of identities.providersOf(id)) identities.remove(id, provider);
    }

    // The account is created on first login, not when the mail is asked for.
    const open = row => openAccount(db, row, review, now);

    function openProven(row) {
        const account = open(row);
        prove(account);
        return account;
    }

    const linkLanguage = token => db.prepare('SELECT lang FROM login_tokens WHERE hash = ? AND expires_at > ?').get(sha256(token), now())?.lang;

    // Returns the session, or null when the link is used or too old.
    function useLink(token) {
        const value = randomToken();
        const session = transaction(db, () => {
            const row = db.prepare('DELETE FROM login_tokens WHERE hash = ? AND expires_at > ? RETURNING email, lang').get(sha256(token), now());
            if (!row) return null;
            db.prepare('INSERT INTO sessions (hash, account_id, expires_at) VALUES (?, ?, ?)').run(sha256(value), openProven(row).id, now() + SESSION_MS);
            return value;
        });
        identities.revokeSoon(); // openProven may have ended a connection to Apple
        return session;
    }

    // For the stores' reviewers the fixed code replaces the mailed one, which nobody has seen.
    // Everything around it is the same: the login id, the 15 minutes and every limit.
    function isRight(row, loginId, given) {
        const code = given.replace(/\s/g, '');
        if (row.email === review?.email) return review.isCode(code);
        return sha256(`${loginId}:${code}`) === row.code_hash;
    }

    // Returns the app's token. The counters are taken first and given back after a right code.
    // logoutOthers is for an owner who has had a stranger in: it leaves nobody else and no way in but this
    // code and what it adds. All at once, because a stranger who is still in can undo a login that comes first.
    function useCode(loginId, code, ip, { logoutOthers = false } = {}) {
        const networkSlot = networks.take('wrong code', ip, 30);
        if (!networkSlot) throw new HttpError(429, 'tooMany');
        const tested = ways.on('password') && inTest.get(sha256(loginId));
        const row = tested || db.prepare('SELECT * FROM login_codes WHERE hash = ?').get(sha256(loginId));
        if (!row || row.expires_at <= now() || row.attempts >= CODE_ATTEMPTS) throw new HttpError(410, 'codeExpired');
        const guess = tested ? takeBoth(testLimits, ...testGuesses(row.who, ip), DAY)
            : takeBoth(codeGuesses, [shareOf(row.email, ip), WRONG_CODES_FROM_ONE], [row.email, WRONG_CODES_PER_DAY], DAY);
        if (!guess) throw new HttpError(429, 'tooManyCodes');
        if (!isRight(row, loginId, code)) {
            if (tested) tested.attempts += 1;
            else db.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE hash = ?').run(row.hash);
            throw new HttpError(400, 'codeWrong');
        }
        networkSlot.giveBack();
        guess.giveBack();
        const { token, account, added } = transaction(db, () => {
            const known = accountOf(row.email);
            const additions = tested || db.prepare('SELECT * FROM login_additions WHERE login = ?').get(row.hash);
            if (tested) inTest.delete(sha256(loginId));
            else db.prepare('DELETE FROM login_codes WHERE hash = ?').run(row.hash);
            const opened = openProven(row);
            if (logoutOthers) {
                shutOut(opened.id);
                endMails(opened.email);
            }
            // Asked again: it may have been switched off since the code was sent, or somebody else at Google connected.
            const password = additions?.password && ways.allows('password', opened.id);
            const provider = additions?.provider && ways.admits({ ...additions, email: opened.email, trust: 'verified' }) && additions.provider;
            if (password) setPassword(opened, additions.password);
            if (provider) identities.add(opened.id, additions);
            return { token: newToken(opened.id), account: opened, added: known ? [password && 'password', provider].filter(Boolean) : [] };
        });
        identities.revokeSoon();
        for (const way of added) tell(account, way);
        return token;
    }

    // ---------------------------------------------------------------- Google and Apple

    // Keeps the result until the app that began fetches it. Only that app can: it holds the text
    // that challenge is the hash of, so the code is of no use to another app that catches the link.
    function handOff(identity, challenge, lang) {
        const code = randomToken();
        keep(code, identity, challenge, lang, HANDOFF_MS);
        return code;
    }

    const keep = (code, { provider, subject, email, trust, token }, challenge, lang, ms) =>
        db.prepare('INSERT INTO login_handoffs (hash, challenge, provider, subject, email, trust, token, lang, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(sha256(code), challenge, provider, subject, email, trust, token, lang, now() + ms);

    // A wrong verifier uses the code up too.
    function useHandoff(code, verifier) {
        const row = db.prepare('DELETE FROM login_handoffs WHERE hash = ? AND challenge IS NOT NULL RETURNING *').get(sha256(code));
        const right = row && row.expires_at > now() && crypto.createHash('sha256').update(verifier).digest('base64url') === row.challenge;
        if (!right) throw new HttpError(410, 'handoffExpired');
        return enter(row, row.lang);
    }

    // Returns the app's token for somebody Google or Apple has named. The provider's id for the person decides,
    // also after they change address. An address only opens an account that is there already when the
    // provider runs the mailbox (`owner`), or an old address would open its next owner's account.
    function enter(identity, lang) {
        const { email, provider, trust } = identity;
        const { token, account, link, tellOwner } = transaction(db, () => {
            if (!ways.admits(identity)) return {};
            const mine = identities.find(identity);
            if (mine) {
                identities.renew(identity);
                return { token: newToken(mine.id) };
            }
            if (!email || email === review?.email) return {};
            const known = accountOf(email);
            if (trust !== 'owner' && (known || trust !== 'verified')) {
                const ticket = randomToken();
                keep(ticket, identity, null, lang, LOGIN_MS);
                return { link: ticket };
            }
            const opened = trust === 'owner' ? openProven({ email, lang }) : open({ email, lang });
            if (trust !== 'owner') db.prepare('INSERT INTO unproven_emails (account_id) VALUES (?)').run(opened.id);
            identities.add(opened.id, identity);
            return { token: newToken(opened.id), account: opened, tellOwner: Boolean(known) };
        });
        identities.revokeSoon();
        if (link) throw new HttpError(409, 'useMail', { email, link });
        if (!token) throw new HttpError(400, 'loginFailed');
        if (tellOwner) tell(account, provider);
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

    // Logs everybody out, but the one who has the token.
    function endAccess(id, but = '') {
        db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id);
        db.prepare('DELETE FROM api_tokens WHERE account_id = ? AND hash <> ?').run(id, sha256(but));
    }

    // Ends the links and codes on their way. Only for somebody who has just used one: they are in the owner's
    // inbox, and a stranger with a token could otherwise go on ending them and keep the owner out.
    function endMails(email) {
        db.prepare('DELETE FROM login_tokens WHERE email = ?').run(email);
        db.prepare('DELETE FROM login_codes WHERE email = ?').run(email);
        // Then like everybody else's in the test: deleted, they would answer codeExpired for the tester alone.
        for (const row of inTest.values()) if (row.email === email) Object.assign(row, { email: null, code_hash: null, password: null });
    }

    function setPassword(account, hash) {
        endAccess(account.id);
        endMails(account.email);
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
        const slot = passwordGuesses.take(email, WRONG_PASSWORDS_PER_DAY, DAY);
        if (!slot) throw new HttpError(429, 'tooManyPasswords');
        const stored = () => {
            const row = db.prepare('SELECT account_id AS id, hash FROM passwords JOIN accounts ON accounts.id = account_id WHERE email = ?').get(email);
            return row && ways.allows('password', row.id) ? row : null;
        };
        const before = stored();
        let right;
        try {
            right = await passwords.verify(password, before?.hash ?? null);
        } catch (error) {
            networkSlot.giveBack();
            slot.giveBack();
            throw error;
        }
        // It may have been changed or removed, or the account deleted, while this was calculated.
        const after = stored();
        if (!right || after?.id !== before.id || after.hash !== before.hash) throw new HttpError(400, 'loginWrong');
        networkSlot.giveBack();
        slot.giveBack();
        return transaction(db, () => newToken(before.id));
    }

    function waysIn(accountId) {
        const providers = identities.providersOf(accountId);
        return {
            password: Boolean(db.prepare('SELECT 1 FROM passwords WHERE account_id = ?').get(accountId)),
            google: providers.includes('google'), apple: providers.includes('apple')
        };
    }

    // way is password, google or apple. Whoever removes one may do it because somebody else got in that way.
    function removeWay(account, way, token) {
        transaction(db, () => {
            if (way === 'password') db.prepare('DELETE FROM passwords WHERE account_id = ?').run(account.id);
            else identities.remove(account.id, way);
            endAccess(account.id, token);
        });
        identities.revokeSoon();
    }

    function tokenAccount(token) {
        const account = apiToken.get(sha256(token), now());
        if (account && account.token_expires_at < now() + API_TOKEN_MS - DAY) {
            db.prepare('UPDATE api_tokens SET expires_at = ? WHERE hash = ?').run(now() + API_TOKEN_MS, sha256(token));
        }
        return account;
    }

    function clean() {
        for (const [key, row] of inTest) if (row.expires_at <= now()) inTest.delete(key);
        for (const table of ['login_tokens', 'login_codes', 'login_handoffs', 'sessions', 'api_tokens']) {
            db.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).run(now());
        }
    }

    return {
        clean, endOthers: (account, token) => transaction(db, () => endAccess(account.id, token)), enter, handOff, linkLanguage, logMails, problem, removeWay, sendCode, sendLink, tokenAccount, useCode, useHandoff, useLink, usePassword, waysIn,
        sessionAccount: value => session.get(sha256(value), now()),
        endSession: value => db.prepare('DELETE FROM sessions WHERE hash = ?').run(sha256(value)),
        endToken: token => db.prepare('DELETE FROM api_tokens WHERE hash = ?').run(sha256(token))
    };
}

module.exports = { SESSION_MS, afterwards, createLogins, openAccount, parseEmail };
