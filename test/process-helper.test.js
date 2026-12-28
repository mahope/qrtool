'use strict';

// Tests that start the real service wait for what it says. If it dies instead, that has to be told at once, with its words.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { follow, freePort } = require('./helpers/process');
const { ENV } = require('./helpers/service');

const node = (t, script) => follow(t, spawn(process.execPath, ['-e', script]));

test('process: a service whose port is taken fails the test at once, with its own words', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-process-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const port = await freePort();
    const other = net.createServer().listen(port);
    t.after(() => other.close());
    await once(other, 'listening');
    const one = follow(t, spawn(process.execPath, ['service/server.js'], {
        cwd: path.join(__dirname, '..'), env: { PATH: process.env.PATH, ...ENV, WEB_RISK_API_KEY: '', DATABASE_PATH: path.join(dir, 'db'), PORT: String(port) }
    }));
    const from = performance.now();
    await assert.rejects(one.says(/listening on/), /the process ended \(code 1\) before .*listening on[^]*EADDRINUSE/);
    assert.ok(performance.now() - from < 10_000);
});

test('process: what it said before it ended counts, and an end before the call is seen', async t => {
    const one = node(t, 'console.log("open"); process.exitCode = 3');
    assert.deepEqual(await one.ended(), [3, null]);
    await one.says(/open/);
    assert.deepEqual(await one.ended(), [3, null]);
    await assert.rejects(one.says(/more/), /ended \(code 3\)[^]*open/);
});

test('process: one that is killed, or lives and says nothing more, is told apart', async t => {
    const one = node(t, 'console.error("half way"); setInterval(() => {}, 1000)');
    await one.says(/half way/);
    await assert.rejects(one.says(/done/, 100), /the process runs, but after 0.1 seconds not yet \/done\/[^]*half way/);
    await assert.rejects(one.ended(100), /had not ended after 0.1 seconds[^]*half way/);
    one.child.kill('SIGKILL');
    await assert.rejects(one.says(/done/), /ended \(SIGKILL\)[^]*half way/);
});

test('process: the port is not one the system gives to others', async () => {
    for (let i = 0; i < 50; i++) {
        const port = await freePort();
        assert.ok(port >= 10_000 && port < 32_768, String(port));
    }
});

// The whole class: a test that starts a process and waits for one more piece of output waits for ever when it has died.
test('process: no test waits for output without seeing the process die, or gives the service a port of its own choice', () => {
    const files = fs.readdirSync(__dirname).filter(name => name.endsWith('.test.js') && name !== path.basename(__filename));
    assert.ok(files.length > 20);
    for (const name of files) {
        const text = fs.readFileSync(path.join(__dirname, name), 'utf8');
        assert.doesNotMatch(text, /while \(.*await once\(.*'data'\)/, name);
        assert.doesNotMatch(text, /PORT: '?\d/, name);
        if (/'service\/server\.js'/.test(text)) assert.match(text, /follow\(t, /, name);
    }
});
