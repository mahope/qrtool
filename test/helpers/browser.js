'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

// Opens the browser for a test. Without a usable one the test is skipped locally
// (returns null); under CI it fails.
async function launchForTest(t) {
    try {
        const { launchBrowser } = await import(pathToFileURL(path.join(__dirname, '..', '..', 'scripts', 'quality', 'browser.mjs')));
        return await launchBrowser();
    } catch (err) {
        if (process.env.CI) throw err;
        t.skip(`no usable browser: ${err.message.split('\n')[0]}`);
        return null;
    }
}

module.exports = { launchForTest };
