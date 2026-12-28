'use strict';

const crypto = require('node:crypto');

const KEYS_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;

// `visitor` marks what a visitor can cause, such as a code that was used before. Everything else
// is ours or theirs to fix, and counts for the monitor. A message never holds what was sent or answered.
const problem = (message, visitor = false) => Object.assign(new Error(message), { visitor });

// The header and claims of an identity token (JWT) from Google or Apple. Nothing is checked yet.
function read(token, fromVisitor = false) {
    const parts = String(token).split('.');
    try {
        const [header, claims] = parts.slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));
        if (parts.length === 3 && header && claims && typeof claims.sub === 'string' && claims.sub) return { header, claims, signed: parts.slice(0, 2).join('.'), signature: parts[2] };
    } catch {
        // Not a token. The error would quote it.
    }
    throw problem('unreadable identity token', fromVisitor);
}

// key is a public key as the provider publishes it (JWK).
function checkSignature({ header, signed, signature }, key) {
    const right = header.alg === 'RS256' && key?.kty === 'RSA'
        && crypto.verify('RSA-SHA256', Buffer.from(signed), crypto.createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url'));
    if (!right) throw problem('wrong signature', true);
}

// Finds the provider's public key for a token. They change now and then, so an unknown one is looked up, but not
// again and again for a stranger who makes them up.
function createKeys({ url, now, fetch }) {
    let keys = new Map();
    let keysAt = -Infinity;
    return async function keyOf({ kid }) {
        const age = now() - keysAt;
        if (age > KEYS_MS || (!keys.has(kid) && age > RETRY_MS)) {
            let found;
            try {
                const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
                found = (await response.json()).keys.map(key => [key.kid, key]);
            } catch {
                throw problem('no keys');
            }
            keys = new Map(found);
            keysAt = now();
        }
        return keys.get(kid);
    };
}

function checkClaims({ iss, aud, exp }, { issuers, audience, now }, fromVisitor = false) {
    if (!issuers.includes(iss)) throw problem('wrong iss', fromVisitor);
    if (aud !== audience) throw Object.assign(problem('wrong aud', fromVisitor), { otherApp: true });
    if (!(exp * 1000 > now)) throw problem('expired', fromVisitor);
}

// Posts a form and returns { status, body }, with body null when it is not JSON.
async function post(fetch, url, fields) {
    try {
        const response = await fetch(url, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(fields).toString()
        });
        return { status: response.status, body: await response.json().catch(() => null) };
    } catch {
        throw problem('no answer');
    }
}

module.exports = { checkClaims, checkSignature, createKeys, post, problem, read };
