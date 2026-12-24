'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');

test('shared typography scales with the root text-size preference', () => {
    assert.doesNotMatch(css, /font-size:\s*\d+(?:\.\d+)?px/);
    assert.match(css, /body\s*\{\s*font-size: 0\.9375rem;/);
});

test('there is one page heading size, and it scales between phone and desktop', () => {
    const headings = [...css.matchAll(/^\s*h1\s*\{([^}]+)\}/gm)].filter(m => /font-size/.test(m[1]));
    assert.equal(headings.length, 1);
    assert.match(headings[0][1], /font-size: clamp\([\d.]+rem, [^)]*vw[^)]*, [\d.]+rem\);/);
});

test('yellow is kept to the logo and the one main button', () => {
    const users = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, , body]) => /var\(--mark\)/.test(body)).map(([, selectors]) => selectors.trim());
    assert.ok(users.length > 0);
    for (const selectors of users) assert.match(selectors, /btn-primary|logo/, `${selectors} uses --mark`);
});

test('no shadows, gradients or uppercase labels', () => {
    assert.doesNotMatch(css, /box-shadow:\s*(?!\s|none|(?:inset )?0 0 0 )|text-shadow|text-transform:\s*uppercase/);
    for (const [, body] of css.matchAll(/background[^:;{}]*:([^;}]*gradient[^;}]*)/g)) {
        // Transparency is shown as a checkerboard
        assert.match(body, /conic-gradient/, body);
    }
});

test('policy pages keep the shared body font', () => {
    for (const file of ['privatlivspolitik.html', 'cookiepolitik.html', 'en/privacy-policy.html', 'en/cookie-policy.html', 'vilkaar.html', 'en/terms.html', 'slet-konto.html', 'en/delete-account.html']) {
        const html = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        assert.doesNotMatch(html, /body\s*\{[^}]*font-family:/, file);
        assert.match(html, /href="\/style.css/);
    }
});

test('transition timing is defined without a custom-property cycle', () => {
    const value = css.match(/--transition:\s*([^;]+);/)[1];
    assert.match(value, /^0\.2s ease$/);
    assert.match(css, /transition: transform var\(--transition\), opacity var\(--transition\);/);
});

test('the enlarged code always lies on white paper, also in the dark theme', () => {
    const code = css.match(/\.lightbox-content svg[^{]*\{([^}]+)\}/)[1];
    assert.match(code, /background: var\(--paper\);/);
});
