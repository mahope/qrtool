'use strict';

const { parseEmail } = require('./email');
const { checkClaims, checkSignature, createKeys, post, problem, read } = require('./identity-token');

// https://accounts.google.com/.well-known/openid-configuration
const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const KEYS = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

// Whether the address is this person's now. Google only vouches for its own: a Gmail address, or
// one in a Workspace (hd). For others email_verified says that it was theirs once. Google does not say that
// hd is always the domain of the address, so another one costs a code by mail.
// https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
function trustOf({ email_verified: verified, hd }, email) {
    if (verified !== true) return 'none';
    const domain = email?.split('@').at(-1);
    return domain && [hd, 'gmail.com'].includes(domain) ? 'owner' : 'verified';
}

// Login with Google by the web server flow. Only the address and Google's id for the person are
// asked for, and no token from Google is kept.
function createGoogle({ clientId, clientSecret, redirectUri, now, fetch = globalThis.fetch }) {
    const keyOf = createKeys({ url: KEYS, now, fetch });

    // challenge is for Google's code (PKCE), and nothing to do with the app's.
    function authorizeUrl({ state, nonce, challenge, lang }) {
        const query = new URLSearchParams({
            client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email', state, nonce,
            code_challenge: challenge, code_challenge_method: 'S256', hl: lang,
            // The customer presses something every time, which Android's browser wants before it opens an app.
            prompt: 'select_account'
        });
        return `${AUTHORIZE}?${query}`;
    }

    // The token comes straight from Google over TLS, and its signature is checked as well:
    // https://developers.google.com/identity/openid-connect/openid-connect#validatinganidtoken
    async function identify({ code, verifier, nonce }) {
        const { status, body } = await post(fetch, TOKEN, {
            grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret
        });
        if (status !== 200) throw problem(`token endpoint: ${status}`, body?.error === 'invalid_grant');
        const token = read(body?.id_token);
        checkSignature(token, await keyOf(token.header));
        const { claims } = token;
        checkClaims(claims, { issuers: ISSUERS, audience: clientId, now: now() });
        if (claims.nonce !== nonce) throw problem('wrong nonce', true);
        const email = parseEmail(claims.email);
        return { provider: 'google', subject: claims.sub, email, trust: trustOf(claims, email), token: null };
    }

    return { authorizeUrl, identify };
}

module.exports = { createGoogle };
