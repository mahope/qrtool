'use strict';

// scripts/verify-cmp.mjs checks Google's published consent message against the
// real Google chain. That run needs the network, an approved site and a visitor
// in the EEA, so it is not part of npm test. Here the script runs against a fake
// CMP (test/helpers/fake-cmp.js) to prove that its steps can pass and that they
// fail when consent is not saved, not kept after a reload or cannot be withdrawn.
// Skipped without a browser locally; under CI a missing browser fails the build.

const { describe, test } = require('node:test');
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
        // Only a missing browser may skip; a fault in the script must fail.
        if (process.env.CI || !/browserType\.launch/.test(err.message)) throw err;
        t.skip(`no usable browser: ${err.message.split('\n')[0]}`);
        return null;
    }
};

let ran = false;
describe('verify-cmp against a working CMP', { concurrency: 2 }, () => {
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
});

const withMode = (mode) => `localStorage.setItem('fake-cmp-mode', '${mode}');\n${stub}`;
const stepOk = (result, prefix) => result.steps.find((s) => s.name.startsWith(prefix))?.ok;
const APPEARS = 'Consent dialog appears';
const SAVED = '"Consent" is saved';
const STAYS_CLOSED = 'After reload the dialog stays closed';
const REOPENS = 'The button reopens the consent dialog';
const OFFERS_REFUSAL = 'Dialog offers "Do not consent"';
const CHANGED_SAVED = 'Changed choice ("Do not consent") is saved';
const CHANGED_KEPT = 'Changed choice is kept after reload';

// Each run has its own browser and profile, and spends most of its time waiting to see
// that a dialog stays away, so several can run at the same time.
describe('verify-cmp against other CMPs', { concurrency: 5 }, () => {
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

    // Each broken fake CMP must pass the step before the fault and fail the step that
    // covers it: [mode, test name, step that passes, step that fails].
    const NEGATIVE_CONTROLS = [
        ['consent-as-refusal', 'fails when "Consent" is not saved', APPEARS, SAVED],
        ['no-persist', 'fails when no choice survives a reload', SAVED, STAYS_CLOSED],
        ['forget-refusal', 'fails when "Do not consent" is not saved', STAYS_CLOSED, CHANGED_SAVED],
        ['refusal-in-memory', 'fails when "Do not consent" is lost on reload', CHANGED_SAVED, CHANGED_KEPT],
        ['no-reopen', 'fails when the button does not reopen the dialog', STAYS_CLOSED, REOPENS],
        ['no-refusal-button', 'fails when the dialog has no "Do not consent"', REOPENS, OFFERS_REFUSAL],
    ];
    for (const [mode, name, passes, fails] of NEGATIVE_CONTROLS) {
        test(`verify-cmp ${name} (negative control)`, { timeout: 120000 }, async (t) => {
            if (!ran) return t.skip('browser run did not happen');
            const result = await run(t, withMode(mode));
            const steps = JSON.stringify(result.steps, null, 2);
            assert.equal(stepOk(result, passes), true, steps);
            assert.equal(stepOk(result, fails), false, steps);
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
});
