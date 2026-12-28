'use strict';

// A real process in a test. Whoever waits for it hears at once, with everything it said, when it dies instead. Waiting for
// more output, or for an answer, would otherwise go on until the test is stopped, and the reason would not be in the log.
const { once } = require('node:events');
const net = require('node:net');

const LIMIT_MS = 30_000;

// Below the ports the system gives to connections and to listen(0): 32768 and up on Linux, 49152 and up elsewhere. One of
// those can be taken at any moment by another test, and stays taken for a minute after an ordinary connection has closed.
const FIRST_PORT = 10_000;
const LAST_PORT = 32_000;

async function freePort() {
    for (let tries = 0; tries < 50; tries++) {
        const port = FIRST_PORT + Math.floor(Math.random() * (LAST_PORT - FIRST_PORT));
        const probe = net.createServer();
        const free = await new Promise(resolve => {
            probe.once('error', () => resolve(false));
            probe.listen(port, () => resolve(true)); // on every address, as the service does
        });
        if (!free) continue;
        probe.close();
        await once(probe, 'close');
        return port;
    }
    throw new Error('no free port was found');
}

// Call it right after spawn. The process is killed when the test ends.
function follow(t, child) {
    const one = { child, log: '' };
    let dead = null;
    for (const stream of [child.stdout, child.stderr]) stream?.on('data', data => { one.log += data; });
    child.once('error', error => { dead ??= error.message; });
    child.once('close', (code, signal) => { dead ??= signal || `code ${code}`; });
    const closed = new Promise(resolve => { child.once('close', (code, signal) => resolve([code, signal])); });
    t.after(() => child.kill('SIGKILL'));

    // Waits until what() is true.
    one.until = async (what, waitingFor, limitMs = LIMIT_MS) => {
        for (const end = performance.now() + limitMs; !(await what());) {
            if (dead) throw new Error(`the process ended (${dead}) before ${waitingFor}. It said:\n${one.log}`);
            if (performance.now() > end) throw new Error(`the process runs, but after ${limitMs / 1000} seconds not yet ${waitingFor}. It said:\n${one.log}`);
            await new Promise(resolve => { setTimeout(resolve, 10); });
        }
    };
    one.says = (pattern, limitMs) => one.until(() => pattern.test(one.log), pattern, limitMs);
    // [code, signal] when it has ended, also when that was before the call.
    one.ended = async (limitMs = LIMIT_MS) => {
        let timer;
        const late = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`the process had not ended after ${limitMs / 1000} seconds. It said:\n${one.log}`)), limitMs);
        });
        try { return await Promise.race([closed, late]); } finally { clearTimeout(timer); }
    };
    return one;
}

module.exports = { follow, freePort };
