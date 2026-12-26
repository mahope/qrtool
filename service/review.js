#!/usr/bin/env node
'use strict';

// Access for the people at Apple and Google who review the app: they buy in the store's
// sandbox and cannot receive our mail. Everything here is off unless its settings are in
// the environment. See "Access for the stores' reviewers" in docs/dynamic-codes.md.

const crypto = require('node:crypto');

const { parseEmail } = require('./logins');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NAMES = ['REVIEW_LOGIN_EMAIL', 'REVIEW_LOGIN_CODE_HASH', 'REVIEW_LOGIN_APP_USER_ID'];

// With the address in it, a hash cannot be moved to somebody else's address.
const codeHash = (email, code) => crypto.createHash('sha256').update(`${email}:${code}`).digest('hex');

// The codes a guesser tries first: 000000, 112233, 123123, 654321 and the like.
const ROWS = ['012345', '123456', '234567', '345678', '456789', '567890'].flatMap(code => [code, [...code].reverse().join('')]);
const isEasy = code => new Set(code).size <= 3 || ROWS.includes(code);
const allCodes = () => Array.from({ length: 1e6 }, (_, code) => String(code).padStart(6, '0'));

// The accounts whose sandbox purchases count, as app user ids.
function readSandboxUsers(env) {
    if (!env.REVENUECAT_SANDBOX_USERS) return [];
    if (env.REVENUECAT_SANDBOX === '1') throw new Error('Set REVENUECAT_SANDBOX or REVENUECAT_SANDBOX_USERS, not both');
    const users = env.REVENUECAT_SANDBOX_USERS.split(',').map(user => user.trim());
    if (!users.every(user => UUID.test(user))) throw new Error('REVENUECAT_SANDBOX_USERS must be app user ids (UUIDs) with commas between them');
    return users;
}

// The one account that can log in to the app with a fixed code, or null.
function readReview(env, revenuecat) {
    const absent = NAMES.filter(name => !env[name]);
    if (absent.length === NAMES.length) return null;
    if (absent.length) throw new Error(`Missing environment variables: ${absent.join(', ')} (set all REVIEW_LOGIN_ settings or none)`);
    const [address, hash, appUserId] = NAMES.map(name => env[name]);
    const email = parseEmail(address);
    if (!email) throw new Error('REVIEW_LOGIN_EMAIL is not an email address');
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('REVIEW_LOGIN_CODE_HASH is not a hash from service/review.js');
    if (allCodes().some(code => isEasy(code) && codeHash(email, code) === hash)) throw new Error('REVIEW_LOGIN_CODE_HASH is the hash of a code that is easy to guess');
    if (!UUID.test(appUserId)) throw new Error('REVIEW_LOGIN_APP_USER_ID is not an app user id (UUID)');
    if (!revenuecat?.sandbox && !revenuecat?.sandboxUsers.includes(appUserId)) {
        throw new Error('REVIEW_LOGIN_APP_USER_ID must also be in REVENUECAT_SANDBOX_USERS, or the reviewer cannot buy');
    }
    return { email, appUserId, isCode: code => codeHash(email, code) === hash };
}

// Nobody reads mail to the reviewers' address, so none is sent. A login answers when its
// mail is sent, so the caller waits as long as for the last real one, and the time does
// not tell which address is special.
function withoutReviewMail(send, review, wait = ms => new Promise(resolve => { setTimeout(resolve, ms); })) {
    if (!review) return send;
    let last = 500;
    return async (to, mail) => {
        if (to === review.email) return wait(last * (0.8 + Math.random() * 0.4));
        const start = performance.now();
        await send(to, mail);
        last = performance.now() - start;
    };
}

// A real customer's account must never open with the fixed code, and no other account may
// have the reviewer's id. So the address and the id belong together, or are both unused.
function checkReviewAccount(db, review) {
    if (!review) return;
    const accounts = db.prepare('SELECT email, app_user_id FROM accounts WHERE email = ? OR app_user_id = ?').all(review.email, review.appUserId);
    if (accounts.some(account => account.email !== review.email || account.app_user_id !== review.appUserId)) {
        throw new Error('REVIEW_LOGIN_EMAIL or REVIEW_LOGIN_APP_USER_ID belongs to another account: use an address that has never logged in, and a new id');
    }
    // Its account was deleted while these settings were off. The reviewers' next purchase would be deleted with it.
    if (db.prepare('SELECT 1 FROM store_deletions WHERE app_user_id = ?').get(review.appUserId)) {
        throw new Error('REVIEW_LOGIN_APP_USER_ID is being deleted at RevenueCat: make new settings with service/review.js');
    }
}

// node service/review.js <domain>: makes an address nobody can guess, a code and the settings.
function create(domain) {
    const email = parseEmail(`review-${crypto.randomBytes(5).toString('hex')}@${domain}`);
    if (!email) throw new Error('Usage: node service/review.js example.com');
    let code;
    do code = String(crypto.randomInt(1e6)).padStart(6, '0'); while (isEasy(code));
    const id = crypto.randomUUID();
    return {
        email, code,
        settings: { REVIEW_LOGIN_EMAIL: email, REVIEW_LOGIN_CODE_HASH: codeHash(email, code), REVIEW_LOGIN_APP_USER_ID: id, REVENUECAT_SANDBOX_USERS: id }
    };
}

if (require.main === module) {
    try {
        const { email, code, settings } = create(process.argv[2]);
        console.log(`For the stores' review forms:\n  Email: ${email}\n  Code:  ${code}\n\nFor the environment (new every time the access is switched on, never the old ones):`);
        for (const [name, value] of Object.entries(settings)) console.log(`${name}=${value}`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = { UUID, checkReviewAccount, codeHash, create, readReview, readSandboxUsers, withoutReviewMail };
