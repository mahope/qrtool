'use strict';

const crypto = require('node:crypto');

const { parseEmail } = require('./email');
const { checkClaims, checkSignature, post, problem, read } = require('./identity-token');

// https://appleid.apple.com/.well-known/openid-configuration
const ISSUER = 'https://appleid.apple.com';
const KEYS_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
// The mailboxes Apple runs itself, and the relays for a hidden address. For others Apple only says
// that the address was the person's when they gave it.
const OWN = /@(icloud\.com|me\.com|mac\.com|privaterelay\.appleid\.com|private\.icloud\.com)$/;

function trustOf({ email_verified: verified }, email) {
    if (verified !== true && verified !== 'true') return 'none';
    return OWN.test(email) ? 'owner' : 'verified';
}

// Login with Apple from the button in the iPhone app, and the end of Apple's access when an account is
// deleted. privateKey signs what Apple calls the client secret, new for every call.
function createApple({ teamId, keyId, privateKey, bundleId, now, fetch = globalThis.fetch }) {
    let keys = new Map();
    let keysAt = -Infinity;

    // https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret
    function clientSecret() {
        const seconds = Math.floor(now() / 1000);
        const text = [{ alg: 'ES256', kid: keyId }, { iss: teamId, iat: seconds, exp: seconds + 300, aud: ISSUER, sub: bundleId }]
            .map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
        return `${text}.${crypto.sign('sha256', Buffer.from(text), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    }

    const call = (path, fields) => post(fetch, `${ISSUER}/auth/${path}`, { client_id: bundleId, client_secret: clientSecret(), ...fields });

    // Apple changes its keys now and then, so an unknown one is looked up, but not again and again
    // for a stranger who makes them up.
    async function keyOf({ kid }) {
        const age = now() - keysAt;
        if (age > KEYS_MS || (!keys.has(kid) && age > RETRY_MS)) {
            let found;
            try {
                const response = await fetch(`${ISSUER}/auth/keys`, { redirect: 'error', signal: AbortSignal.timeout(10000) });
                found = (await response.json()).keys.map(key => [key.kid, key]);
            } catch {
                throw problem('no keys');
            }
            keys = new Map(found);
            keysAt = now();
        }
        return keys.get(kid);
    }

    // https://developer.apple.com/documentation/signinwithapple/verifying-a-user
    // The app gives Apple the SHA-256 of nonce (hex) and sends nonce itself here.
    async function identify({ authorizationCode, identityToken, nonce }) {
        const token = read(identityToken, true);
        checkSignature(token, await keyOf(token.header));
        const expected = { issuers: [ISSUER], audience: bundleId, now: now() };
        if (token.claims.exp * 1000 <= now()) throw problem('expired', true);
        checkClaims(token.claims, expected);
        if (nonce.length < 32 || token.claims.nonce !== crypto.createHash('sha256').update(nonce).digest('hex')) throw problem('wrong nonce', true);

        // The code works once, so what was caught from an earlier login cannot be used again.
        const { status, body } = await call('token', { grant_type: 'authorization_code', code: authorizationCode });
        if (status !== 200) throw problem(`token endpoint: ${status}`, body?.error === 'invalid_grant');
        const { claims } = read(body?.id_token);
        checkClaims(claims, expected);
        if (claims.sub !== token.claims.sub) throw problem('code and token are not the same person\'s', true);
        if (typeof body.refresh_token !== 'string') throw problem('no refresh token');
        const email = parseEmail(claims.email);
        return { provider: 'apple', subject: claims.sub, email, trust: trustOf(claims, email), token: body.refresh_token };
    }

    // Also right when the access has ended already: Apple answers 200 then too.
    // https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens
    async function revoke(token) {
        const { status } = await call('revoke', { token, token_type_hint: 'refresh_token' });
        if (status !== 200) throw problem(`revoke endpoint: ${status}`);
    }

    return { identify, revoke };
}

module.exports = { createApple };
