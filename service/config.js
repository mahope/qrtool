'use strict';

// Reads and validates the environment once at start, so a missing or wrong
// setting stops the service instead of surfacing on a customer's request.

const crypto = require('node:crypto');

const { readReview, readSandboxUsers } = require('./review');

function origin(name, value) {
    const url = new URL(value);
    if (url.pathname !== '/' || url.search || url.hash) throw new Error(`${name} must be an origin without a path`);
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !local) throw new Error(`${name} must use https`);
    return url.origin;
}

function positiveInteger(name, value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`);
    return n;
}

// fetch puts a header it cannot send into its error, and errors are logged. So a key with
// a line break in it stops the service here, and the message must not show the key.
function checkKey(name, value) {
    if (/[^\x21-\x7e]/.test(value)) throw new Error(`${name} has a line break, a space or another character that is not in a key`);
}

// By the hour too, so that a burst cannot use up the day: 300 of 2,500.
const linkLimits = daily => ({ daily, hourly: Math.ceil(daily * 0.12) });

// For what must not stop the service when it is wrong: the printed codes matter more than a login. Returns
// the settings, or null and a line for the log, which names the settings and never shows them.
function optional(env, feature, tests, off) {
    const names = Object.keys(tests);
    const wrong = names.filter(name => !env[name] || !tests[name](env[name]));
    if (!wrong.length) return true;
    if (names.some(name => env[name])) off.push(`${feature} is off: ${wrong.join(', ')} ${wrong.length > 1 ? 'are' : 'is'} missing or wrong`);
    return false;
}

const GOOGLE_ID = /^[\w-]+\.apps\.googleusercontent\.com$/;
const visible = text => /^[\x21-\x7e]+$/.test(text);

// The password and Google for one named account, while they are off for everybody else (login-ways.js). It has settings
// of its own, so a missing one, or an older version of the service, closes the test and never opens the login for all.
function readLoginTest(env, review, redirectUri, off) {
    const { LOGIN_TEST_ACCOUNT: account, LOGIN_TEST_EMAIL_SHA256: emailHash } = env;
    if ([account, emailHash, env.LOGIN_TEST_USERS].every(value => value === undefined) && !env.LOGIN_TEST_GOOGLE_CLIENT_ID && !env.LOGIN_TEST_GOOGLE_CLIENT_SECRET) return null;
    const closed = why => {
        off.push(`the closed login test is closed: ${why}`);
        return null;
    };
    if (env.LOGIN_TEST_USERS !== undefined) return closed('LOGIN_TEST_USERS is not used any more');
    if (!/^[1-9]\d{0,14}$/.test(account || '')) return closed('LOGIN_TEST_ACCOUNT must be the number of exactly one account');
    if (!/^[0-9a-f]{64}$/.test(emailHash || '')) return closed('LOGIN_TEST_EMAIL_SHA256 must be 64 hex digits in small letters');
    // The reviewers' account is only ever opened with this address (checkReviewAccount).
    if (review && crypto.hash('sha256', review.email) === emailHash) return closed('it is the account of the stores\' reviewers');
    const others = Object.keys(env).filter(name => /^(PASSWORD_LOGIN$|GOOGLE_CLIENT_|APPLE_LOGIN_)/.test(name) && env[name] && !(name === 'PASSWORD_LOGIN' && env[name] === '0'));
    if (others.length) return closed(`${others.join(', ')} must not be set at the same time`);
    const googleOn = optional(env, 'Google in the closed login test', {
        LOGIN_TEST_GOOGLE_CLIENT_ID: text => GOOGLE_ID.test(text), LOGIN_TEST_GOOGLE_CLIENT_SECRET: visible
    }, off);
    return { account: Number(account), emailHash: Buffer.from(emailHash, 'hex'), google: googleOn ? { clientId: env.LOGIN_TEST_GOOGLE_CLIENT_ID, clientSecret: env.LOGIN_TEST_GOOGLE_CLIENT_SECRET, redirectUri } : null };
}

// Apple's .p8 file: as it is, with \n for the line breaks, or in base64. Returns the key, or null.
function appleKey(text) {
    const pem = text.includes('BEGIN') ? text.replaceAll('\\n', '\n') : Buffer.from(text, 'base64').toString('utf8');
    try {
        const key = crypto.createPrivateKey(pem);
        return key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
    } catch {
        return null; // the error could quote the key
    }
}

function loadConfig(env) {
    const required = ['BASE_URL', 'DATABASE_PATH', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
        'STRIPE_PRICE_MONTH', 'STRIPE_PRICE_YEAR', 'MAIL_FROM', 'ABUSE_EMAIL'];
    const missing = required.filter(name => !env[name]);
    if (!env.SMTP_URL && !env.MAIL_DIR) missing.push('SMTP_URL');
    if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);

    // fetch removes a line break at the ends, so one there has never done harm in these two.
    for (const name of ['STRIPE_SECRET_KEY', 'WEB_RISK_API_KEY']) checkKey(name, env[name]?.trim() ?? '');

    // Live keys need a second, deliberate switch: a live key pasted into the
    // wrong environment must not start charging people.
    const live = env.STRIPE_LIVE_MODE === '1';
    if (!/^(sk|rk)_(test|live)_/.test(env.STRIPE_SECRET_KEY)) throw new Error('STRIPE_SECRET_KEY is not a Stripe secret key');
    if (/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY) !== live) {
        throw new Error('STRIPE_SECRET_KEY does not match STRIPE_LIVE_MODE (test keys are the default)');
    }

    for (const name of ['STRIPE_PORTAL_CONFIGURATION', 'STRIPE_PORTAL_CONFIGURATION_APP']) {
        if (env[name] && !/^bpc_\w+$/.test(env[name])) throw new Error(`${name} is not a portal configuration id (bpc_...)`);
    }

    // Purchases in the app: all of it or nothing, so half a setup is found at start.
    const names = ['REVENUECAT_WEBHOOK_SECRET', 'REVENUECAT_API_KEY', 'REVENUECAT_ENTITLEMENT', 'REVENUECAT_PROJECT_ID'];
    const absent = names.filter(name => !env[name]);
    const storeOn = absent.length < names.length;
    if (storeOn && absent.length) throw new Error(`Missing environment variables: ${absent.join(', ')} (set all REVENUECAT_ settings or none)`);
    if (storeOn && env.REVENUECAT_WEBHOOK_SECRET.length < 32) throw new Error('REVENUECAT_WEBHOOK_SECRET must be at least 32 characters');
    if (storeOn && !env.REVENUECAT_API_KEY.startsWith('sk_')) throw new Error('REVENUECAT_API_KEY is not a secret key (sk_...)');
    // Optional and apart from the other key, which can only read: this one may delete customers.
    const deleteKey = env.REVENUECAT_DELETE_KEY || null;
    if (deleteKey && !storeOn) throw new Error('REVENUECAT_DELETE_KEY needs the other REVENUECAT_ settings');
    if (deleteKey && !deleteKey.startsWith('sk_')) throw new Error('REVENUECAT_DELETE_KEY is not a secret key (sk_...)');
    for (const name of ['REVENUECAT_API_KEY', 'REVENUECAT_DELETE_KEY']) checkKey(name, env[name] ?? '');
    const sandboxUsers = readSandboxUsers(env);
    if (sandboxUsers.length && !storeOn) throw new Error('REVENUECAT_SANDBOX_USERS needs the other REVENUECAT_ settings');
    const revenuecat = storeOn ? {
        webhookSecret: env.REVENUECAT_WEBHOOK_SECRET,
        apiKey: env.REVENUECAT_API_KEY,
        deleteKey,
        entitlement: env.REVENUECAT_ENTITLEMENT,
        projectId: env.REVENUECAT_PROJECT_ID,
        sandbox: env.REVENUECAT_SANDBOX === '1',
        sandboxUsers
    } : null;

    const baseUrl = origin('BASE_URL', env.BASE_URL);
    const off = [];
    const googleOn = optional(env, 'login with Google', {
        GOOGLE_CLIENT_ID: id => GOOGLE_ID.test(id), GOOGLE_CLIENT_SECRET: visible
    }, off);
    const appleOn = optional(env, 'login with Apple', {
        APPLE_LOGIN_TEAM_ID: id => /^[A-Z0-9]{10}$/.test(id), APPLE_LOGIN_KEY_ID: id => /^[A-Z0-9]{10}$/.test(id),
        APPLE_LOGIN_BUNDLE_ID: id => /^[\w-]+(\.[\w-]+)+$/.test(id), APPLE_LOGIN_PRIVATE_KEY: appleKey
    }, off);
    if (env.PASSWORD_LOGIN && !['0', '1'].includes(env.PASSWORD_LOGIN)) off.push('login with a password is off: PASSWORD_LOGIN must be 1');
    const review = readReview(env, revenuecat);
    const redirectUri = `${baseUrl}/app/login/google/callback`;
    return {
        baseUrl,
        redirectUrl: origin('REDIRECT_BASE_URL', env.REDIRECT_BASE_URL || baseUrl),
        siteUrl: origin('SITE_URL', env.SITE_URL || 'https://qrtool.dk'),
        databasePath: env.DATABASE_PATH,
        restoreCopy: env.RESTORE_DATABASE_COPY?.trim() || null,
        port: positiveInteger('PORT', env.PORT || 3000),
        maxCodes: positiveInteger('MAX_CODES', env.MAX_CODES || 50),
        clientIpHeader: (env.CLIENT_IP_HEADER || 'x-forwarded-for').toLowerCase(),
        stripe: {
            live,
            secretKey: env.STRIPE_SECRET_KEY,
            webhookSecret: env.STRIPE_WEBHOOK_SECRET,
            prices: { month: env.STRIPE_PRICE_MONTH, year: env.STRIPE_PRICE_YEAR },
            // The account's default portal belongs to other products; ours allows switching plans.
            portalConfiguration: env.STRIPE_PORTAL_CONFIGURATION || null,
            // The app must not lead to a purchase, so its portal has no plans to switch to.
            appPortalConfiguration: env.STRIPE_PORTAL_CONFIGURATION_APP || env.STRIPE_PORTAL_CONFIGURATION || null
        },
        revenuecat,
        review,
        mail: { smtpUrl: env.SMTP_URL || null, dir: env.MAIL_DIR || null, from: env.MAIL_FROM, abuse: env.ABUSE_EMAIL },
        // Login in the app. Off unless asked for, and a mistake here must not stop the printed codes.
        passwordLogin: env.PASSWORD_LOGIN === '1',
        google: googleOn ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, redirectUri } : null,
        apple: appleOn ? {
            teamId: env.APPLE_LOGIN_TEAM_ID, keyId: env.APPLE_LOGIN_KEY_ID, bundleId: env.APPLE_LOGIN_BUNDLE_ID, privateKey: appleKey(env.APPLE_LOGIN_PRIVATE_KEY)
        } : null,
        loginTest: readLoginTest(env, review, redirectUri, off),
        off,
        webRiskKey: env.WEB_RISK_API_KEY || null,
        // The app's check of scanned links. Off unless asked for. A missing key only switches it off:
        // printed codes must not stop for it. The app's 2,500 a day is at most 77,500 of Google's
        // 100,000 free a month, and the rest is for the daily check of the dynamic codes.
        linkCheck: env.LINK_CHECK === '1' && env.WEB_RISK_API_KEY
            ? linkLimits(positiveInteger('LINK_CHECK_DAILY', env.LINK_CHECK_DAILY || 2500)) : null
    };
}

module.exports = { loadConfig };
