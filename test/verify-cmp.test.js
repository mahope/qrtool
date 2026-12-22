'use strict';

// scripts/verify-cmp.mjs checks Google's published consent message against the
// real Google chain. That run needs the network, an approved site and a visitor
// in the EEA, so it is not part of npm test. Here the script runs against a fake
// CMP (test/helpers/fake-cmp.js) to prove that its steps can pass and that they
// fail when consent is not saved, not kept after a reload or cannot be withdrawn.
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

const withMode = (mode) => `localStorage.setItem('fake-cmp-mode', '${mode}');\n${stub}`;
const stepOk = (result, prefix) => result.steps.find((s) => s.name.startsWith(prefix))?.ok;
const SAVED = '"Consent" is saved';
const STAYS_CLOSED = 'After reload the dialog stays closed';
const REOPENS = 'The button reopens the consent dialog';
const OFFERS_REFUSAL = 'Dialog offers "Do not consent"';
const CHANGED_SAVED = 'Changed choice ("Do not consent") is saved';
const CHANGED_KEPT = 'Changed choice is kept after reload';

test('verify-cmp waits for the saved choice when the CMP saves it late', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, withMode('slow-save'));
    assert.deepEqual(result.steps.filter((s) => !s.ok), [], JSON.stringify(result.steps, null, 2));
    assert.equal(result.steps.length, 8);
});

test('verify-cmp listens before the click, so a one-off choice event is not missed', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, withMode('event-once'));
    assert.deepEqual(result.steps.filter((s) => !s.ok), [], JSON.stringify(result.steps, null, 2));
    assert.equal(result.steps.length, 8);
});

test('verify-cmp fails when "Consent" is not saved (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, withMode('consent-as-refusal'));
    const steps = JSON.stringify(result.steps, null, 2);
    assert.equal(result.steps[0].ok, true, steps);
    assert.equal(stepOk(result, SAVED), false, steps);
});

test('verify-cmp fails when no choice survives a reload (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, withMode('no-persist'));
    const steps = JSON.stringify(result.steps, null, 2);
    assert.equal(stepOk(result, SAVED), true, steps);
    assert.equal(stepOk(result, STAYS_CLOSED), false, steps);
});

test('verify-cmp fails when "Do not consent" is not saved (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, withMode('forget-refusal'));
    const steps = JSON.stringify(result.steps, null, 2);
    assert.equal(stepOk(result, STAYS_CLOSED), true, steps);
    assert.equal(stepOk(result, CHANGED_SAVED), false, steps);
});

test('verify-cmp fails when "Do not consent" is lost on reload (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, withMode('refusal-in-memory'));
    const steps = JSON.stringify(result.steps, null, 2);
    assert.equal(stepOk(result, CHANGED_SAVED), true, steps);
    assert.equal(stepOk(result, CHANGED_KEPT), false, steps);
});

test('verify-cmp fails when the consent message cannot be reopened (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, `localStorage.setItem('fake-cmp-no-revocation', '1');\n${stub}`);
    const button = result.steps.find((s) => s.name.includes('button is shown'));
    assert.equal(button?.ok, false, JSON.stringify(result.steps, null, 2));
});

test('verify-cmp fails when the button does not reopen the dialog (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, withMode('no-reopen'));
    const steps = JSON.stringify(result.steps, null, 2);
    assert.equal(stepOk(result, STAYS_CLOSED), true, steps);
    assert.equal(stepOk(result, REOPENS), false, steps);
});

test('verify-cmp fails when the dialog has no "Do not consent" (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, withMode('no-refusal-button'));
    const steps = JSON.stringify(result.steps, null, 2);
    assert.equal(stepOk(result, REOPENS), true, steps);
    assert.equal(stepOk(result, OFFERS_REFUSAL), false, steps);
});

test('verify-cmp fails when no consent message is served (negative control)', { timeout: 120000 }, async (t) => {
    if (!ran) return t.skip('browser run did not happen');
    const result = await run(t, '/* adsbygoogle.js without a published message */');
    assert.equal(result.steps.length, 1);
    assert.equal(result.steps[0].ok, false);
});
