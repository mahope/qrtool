'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./helpers/pages');

// URL list rules default to "immediate": every visit to the front page then downloads
// all the listed pages, whether or not the visitor opens one of them. "moderate" waits for
// a hover on desktop, but on phones Chrome may start it after a scroll that ends near a link.
// Only "conservative" waits for a press on every device.
for (const file of ['index.html', 'en/index.html']) {
    test(`${file} only preloads other pages when the visitor presses a link`, () => {
        const script = read(file).match(/<script type="speculationrules">([\s\S]*?)<\/script>/);
        assert.ok(script, 'the page has speculation rules');
        const rules = Object.values(JSON.parse(script[1])).flat();
        assert.ok(rules.length > 0);
        for (const rule of rules) assert.equal(rule.eagerness, 'conservative');
    });
}
