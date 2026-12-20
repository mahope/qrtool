'use strict';

// scripts/verify-cmp.mjs checks Google's published consent message against the
// real Google chain. That run needs the network, an approved site and a visitor
// in the EEA, so it is not part of npm test. Here the script runs against a fake
// CMP (test/helpers/fake-cmp.js) to prove that its steps can pass and that they
// fail when consent withdrawal is missing.
// Skipped without a browser locally; under CI a missing browser fails the build.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const stub = `(${require('./helpers/fake-cmp.js').toString()})();`;
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'verify-cmp.mjs')));
const run = async (t, googleStub, page = '/privatlivspolitik') => {
    const { verifyCmp } = await load();
    try {
        return await verifyCmp({ page, timeout: 8000, googleStub, log: () => {} });
    } catch (err) {
        if (process.env.CI) throw err;
        t.skip(`no usable browser: ${err.message.split('\n')[0]}`);
        return null;
    }
};

let ran = false;
for (const page of ['/privatlivspolitik', '/en/privacy-policy']) {
    test(`verify-cmp passes every step against a working CMP on ${page}`, { timeout: 120000 }, async (t) => {
        const result = await run(t, stub, page);
        if (!result) return;
        ran = true;
        const failed = result.steps.filter((s) => !s.ok);
        assert.deepEqual(failed, [], JSON.stringify(result.steps, null, 2));
        assert.equal(result.steps.length, 8);
        assert.deepEqual(result.violations.filter((v) => v.disposition === 'enforce'), []);
    });
}

test('verify-cmp fails when the consent message cannot be reopened (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, `localStorage.setItem('fake-cmp-no-revocation', '1');\n${stub}`);
    const button = result.steps.find((s) => s.name.includes('button is shown'));
    assert.equal(button?.ok, false, JSON.stringify(result.steps, null, 2));
});

test('verify-cmp fails when no consent message is served (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, '/* adsbygoogle.js without a published message */');
    assert.equal(result.steps.length, 1);
    assert.equal(result.steps[0].ok, false);
});
