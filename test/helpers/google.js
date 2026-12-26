'use strict';

// A stand-in for Google with its own keys, and the phone's way through a login with it.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startService } = require('./service');

const ID = '1234-abc.apps.googleusercontent.com';
const GMAIL = 'ida@gmail.com';
const VERIFIER = 'v'.repeat(43);
const s256 = text => crypto.createHash('sha256').update(text).digest('base64url');
const settled = () => new Promise(resolve => setImmediate(resolve));
const [googles, strangers] = [1, 2].map(() => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }));

function sign(claims, { key = googles.privateKey, kid = 'G1', alg = 'RS256' } = {}) {
    const text = [{ alg, kid }, claims].map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
    return `${text}.${crypto.sign('RSA-SHA256', Buffer.from(text), key).toString('base64url')}`;
}

// g.claims is what Google says about the person, g.signing how the token is signed, g.answer replaces the whole answer.
async function startWithGoogle(t, env = {}, options = {}) {
    const g = { claims: {}, calls: [], codes: new Map(), answer: null, signing: undefined };
    const s = await startService(t, env, {
        ...options,
        fetchGoogle: async (url, { body } = {}) => {
            if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
                if (g.keysDown) throw new Error('no route');
                return Response.json({ keys: [{ ...googles.publicKey.export({ format: 'jwk' }), kid: 'G1', use: 'sig', alg: 'RS256' }] });
            }
            const sent = Object.fromEntries(new URLSearchParams(body));
            g.calls.push({ url, sent });
            if (g.answer) return g.answer();
            const flow = g.codes.get(sent.code);
            g.codes.delete(sent.code);
            if (!flow || s256(sent.code_verifier) !== flow.code_challenge) return Response.json({ error: 'invalid_grant' }, { status: 400 });
            return Response.json({
                access_token: 'ya29.secret', id_token: sign({
                    iss: 'https://accounts.google.com', aud: ID, exp: s.time / 1000 + 3600, nonce: flow.nonce, sub: '1001', email: GMAIL, email_verified: true, ...g.claims
                }, g.signing)
            });
        }
    });
    return { s, g };
}

// The phone's login window: opens our address, and Google sends it back with a code.
async function open(s, g, { verifier = VERIFIER, lang = 'da' } = {}) {
    const began = await s.request(`/app/login/google?challenge=${s256(verifier)}&lang=${lang}`);
    assert.equal(began.status, 303);
    const asked = Object.fromEntries(new URL(began.location).searchParams);
    const code = crypto.randomUUID();
    g.codes.set(code, asked);
    return { cookie: began.headers.get('set-cookie').split(';')[0], asked, code, began };
}
const back = (s, { cookie, asked, code }, query = { state: asked.state, code }) => s.request(`/app/login/google/callback?${new URLSearchParams(query)}`, { cookie });
const resultOf = ({ status, location }) => {
    assert.equal(status, 303);
    assert.match(location, /^dk\.mahoje\.qrtool:\/login\?/);
    return Object.fromEntries(new URLSearchParams(location.split('?')[1]));
};
const fetchToken = (s, code, verifier = VERIFIER) => s.api('POST', '/login/handoff', { body: { code, verifier } });

module.exports = { GMAIL, ID, back, fetchToken, open, resultOf, s256, settled, startWithGoogle, strangers };
