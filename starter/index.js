'use strict';

// Process 1 of the container. Runs the new edition, then the way back when the new one cannot run, and only the printed codes when
// neither can. It never opens the database and never sees a request: it only keeps the port, so that nobody is refused while one child
// takes over from another. Prototype.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const usual = require('./times');

// Shorter in the trials: all of them by the same factor, or one by one.
const SCALE = Number(process.env.STARTER_SCALE || 1);
const [NEW_MS, BACK_MS, POLL_MS, QUIET_MS, SEEN_MS, LIVED_MS, DAY_MS, STOP_MS, PAUSE_MS] = ['NEW_MS', 'BACK_MS', 'POLL_MS', 'QUIET_MS', 'SEEN_MS', 'LIVED_MS', 'DAY_MS', 'STOP_MS', 'PAUSE_MS']
    .map(name => Number(process.env[`STARTER_${name}`] || usual[name] * SCALE));
const TRIES_MS = usual.TRIES_MS.map(ms => ms * SCALE);
const PAUSES = [5, 10, 20, 30];
const LONG = 45; // longer than SEEN_MS
const QUEUED_MS = 4000 * SCALE; // Dockers check waits 5 s for its answer, so it does not see a shorter silence
const DAILY = 5;
const ASK_MS = 5000;

const NEW = { name: 'the new edition', dir: process.env.EDITION_NEW || path.join(__dirname, '../service') };
const BACK = { name: 'the way back', dir: process.env.EDITION_BACK || path.join(__dirname, '../reserve/service') };
const CODES = { name: 'codes only', script: path.join(__dirname, 'codes-only.js') };
const port = Number(process.env.PORT || 3000);
const log = message => console.error(`${new Date().toISOString()} starter: ${message}`);
const clock = () => performance.now(); // 0 when this process began

// Bound but not listening: the first child does that. The port stays open for as long as this process has it.
function bind() {
    for (const [address, family] of [['::', 6], ['0.0.0.0', 4]]) {
        const handle = net._createServerHandle(address, port, family, -1, 0);
        if (typeof handle !== 'number') return handle;
    }
    throw new Error(`port ${port} cannot be used`);
}
const handle = bind();

let child = null;
let stopping = false;
let wasOk = false; // Docker has been told ok, so Swarm may already have stopped the one before
let answered = 0; // when somebody last had an answer
let since = 0; // and from when they had answers without a silence Docker could see
let seen = 0; // when a check of Dockers must last have gone well
// unbroken: it has answered since the last time this was called.
function serves(unbroken) {
    const now = clock();
    if (!unbroken && now - answered > QUEUED_MS) since = now;
    answered = now;
    if (now - since >= SEEN_MS) seen = now;
}

const health = () => new Promise(resolve => {
    const asking = http.get({ host: '127.0.0.1', port, path: '/health', agent: false, headers: { 'x-starter': '1' } }, answer => { answer.resume(); done(answer.statusCode); });
    const limit = setTimeout(() => { done(0); asking.destroy(); }, POLL_MS);
    const done = status => { clearTimeout(limit); resolve(status); };
    asking.on('error', () => done(0));
});

// Resolves when the child has ended, with how. by: it is killed if it has not answered before then. forMs: only for so long after it first answers.
function run(edition, { by, note = '', forMs = 0 }) {
    log(`runs ${edition.name}${note && `: ${note}`}`);
    const began = clock();
    const one = spawn(process.execPath, [...process.execArgv, edition.script || path.join(edition.dir, 'server.js')], {
        stdio: ['ignore', 'inherit', 'inherit', handle.fd, 'ipc'], env: { ...process.env, LISTEN_FD: '3', STARTER_NOTE: note }
    });
    child = one;
    one.on('message', what => { if (what === 'ok') wasOk = true; });
    let up = false;
    let silent = 0;
    let told = false;
    let hung = false;
    let next = null;
    let limit = null;
    const giveUp = () => {
        hung = true;
        log(`${edition.name} does not answer and is stopped`);
        one.kill('SIGKILL');
    };
    const first = setTimeout(giveUp, Math.max(0, by - clock()));
    const look = async () => {
        const asked = clock();
        const status = await health();
        if (child !== one || stopping || told || hung) return;
        if (status === 200) {
            clearTimeout(first);
            if (!up && forMs) limit = setTimeout(() => { told = true; one.kill('SIGTERM'); }, forMs);
            serves(up && !silent);
            up = true;
            silent = 0;
        } else {
            silent += 1;
            // One is enough when Docker may not have had a good answer for so long that it is about to kill them all.
            if (up && (silent >= 3 || clock() > seen + QUIET_MS)) return giveUp();
        }
        // From when the question was asked, so three silent ones take three times as long, not six.
        next = setTimeout(look, Math.max(0, asked + (up ? POLL_MS : Math.min(POLL_MS, 250)) - clock()));
    };
    look();
    return new Promise(resolve => {
        let over = false;
        const ended = how => {
            if (over) return;
            over = true;
            for (const timer of [first, next, limit]) clearTimeout(timer);
            child = null;
            if (up && !silent && !hung) serves(true);
            if (!told && !stopping) log(`${edition.name} ended with ${how} after ${Math.round(clock() - began)} ms`);
            resolve({ hung, up, lived: clock() - began, how: hung ? 'no answer' : how });
        };
        one.once('exit', (code, signal) => ended(signal || code));
        one.once('error', error => ended(error.code)); // it could not be started
    });
}

const ask = (...what) => new Promise(resolve => {
    const one = spawn(process.execPath, [path.join(__dirname, 'probe.js'), ...what], { stdio: ['ignore', 'inherit', 'inherit'], timeout: ASK_MS, killSignal: 'SIGKILL' });
    one.once('exit', code => resolve(code === 0));
    one.once('error', () => resolve(false));
});

function end(code) {
    log('ended');
    process.exit(code);
}

// No edition can read the variables, and nobody else serves the customers. The first time this container ends, so that Swarm can go back to
// the variables from before. If they are the same the next time there is nothing to go back to, and the codes are opened.
function endOnce() {
    const file = `${process.env.DATABASE_PATH}.variables`;
    try {
        if (Date.now() - fs.statSync(file).mtimeMs < 15 * 60 * 1000) return;
    } catch { /* it is the first time */ }
    try {
        fs.writeFileSync(file, '');
        fs.utimesSync(file, new Date(), new Date());
    } catch { return; } // it could not be remembered, so it would happen every time
    log('no edition can read the variables, so this container ends once');
    end(1);
}

// Returns why the new edition is given up.
async function runNew(notes) {
    const deaths = [];
    let hungAt = null;
    for (;;) {
        const { hung, how, lived } = await run(NEW, { by: seen + NEW_MS, note: notes.join('; ') });
        if (stopping) return '';
        const now = clock();
        while (deaths.length && now - deaths[0] > DAY_MS) deaths.shift();
        deaths.push(now);
        const lately = deaths.filter(at => now - at < LIVED_MS).length;
        const why = `the new edition died ${deaths.length} times in a day, last with ${how}`;
        // One pause of the machine is not to put the customers on the way back until the next deployment. But only once a day, and only
        // after a long good time: one that hangs again takes the time the others need before Docker kills them all.
        const pardoned = hung && lived > LIVED_MS && (hungAt === null || now - hungAt > DAY_MS);
        if (hung) hungAt = now;
        if ((hung && !pardoned) || lately >= 2 || deaths.length >= DAILY || now - seen > NEW_MS) return why;
        if (deaths.length >= 2) notes = [why, ...notes.slice(-1)].filter(Boolean);
    }
}

async function main() {
    const [canNew, canBack] = await Promise.all([ask('config', NEW.dir), ask('config', BACK.dir)]);
    const notes = [];
    if (!canBack) {
        log('the way back cannot read the variables');
        if (!await ask('free')) return end(1); // another container serves the customers, and goes on
        if (!canNew) endOnce();
        notes.push('the way back cannot read the variables');
    }
    const why = await runNew(notes);
    if (stopping) return end(0);
    // Swarm has not been told ok, and somebody else has the database: then that one goes on, and this deployment fails.
    if (!wasOk && !await ask('free')) {
        log('another container has the database and goes on');
        return end(1);
    }
    const note = `this container runs something else because ${why}`;
    let edition = BACK;
    let kept = false; // it was tried once more after it broke
    let failed = 0;
    let step = -1;
    let by = Math.max(seen + BACK_MS, clock() + QUEUED_MS); // Docker does not see a start as quick as that, whatever came before
    for (;;) {
        const began = clock();
        const given = by - began;
        let one = {};
        for (let quick = 0; !one.hung && quick < 2 && clock() < by; quick += 1) {
            one = await run(edition, { by, note });
            if (stopping) return end(0);
            if (seen > began) by = Math.max(by, seen + NEW_MS);
        }
        const last = TRIES_MS.length - 1;
        const late = one.hung && !one.up; // it did not get through in the time it had
        const well = one.lived > LIVED_MS;
        // More time only for that. One that dies does not need it, and the codes would be closed longer.
        if (late) do step = Math.min(step + 1, last); while (TRIES_MS[step] <= given && step < last);
        else step = well ? 0 : Math.max(step, 0);
        failed = seen > began ? 0 : failed + 1;
        // One that ran well for long is tried once more. Otherwise, and if it breaks again, it is the other ones turn: what stopped that
        // one may have gone. Nobody is moved while the one that runs is well.
        kept = well && !kept;
        if (!kept) edition = edition === BACK ? NEW : BACK;
        // The codes are open three times as long as such a try closed them, and long enough for Docker to see it before it could be too late.
        let pause = Math.max(PAUSES[Math.min(Math.max(failed - 1, 0), PAUSES.length - 1)] * PAUSE_MS, late ? 3 * (clock() - began) : 0);
        if (clock() + pause + TRIES_MS[step] > seen + QUIET_MS) pause = Math.max(pause, LONG * PAUSE_MS);
        await run(CODES, { by: clock() + ASK_MS, note, forMs: pause });
        if (stopping) return end(0);
        by = Math.min(clock() + TRIES_MS[step], seen + QUIET_MS);
    }
}

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    if (!child) return end(0);
    child.kill('SIGTERM');
    setTimeout(() => { log('the child is killed'); child?.kill('SIGKILL'); }, STOP_MS);
});
main();
