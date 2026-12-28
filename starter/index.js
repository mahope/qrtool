'use strict';

// Process 1 of the container. Runs the new edition, then the way back when the new one cannot run, and only the printed codes when
// neither can. It never opens the database and never sees a request: it only keeps the port, so that nobody is refused while one child
// takes over from another. docs/dynamic-codes.md, "One image, two editions", has the whole story.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { fileOf } = require('./choice');
const { createDoorkeeper } = require('./doorkeeper');
const usual = require('./times');
const { createTurns } = require('./turns');

// Shorter in the trials: all of them by the same factor, or one by one.
const SCALE = Number(process.env.STARTER_SCALE || 1);
const [NEW_MS, BACK_MS, POLL_MS, MIGRATE_MS, QUIET_MS, SEEN_MS, LIVED_MS, DAY_MS, STOP_MS, PAUSE_MS, GIVEN_MS, TOLD_MS] = ['NEW_MS', 'BACK_MS', 'POLL_MS', 'MIGRATE_MS', 'QUIET_MS', 'SEEN_MS', 'LIVED_MS', 'DAY_MS', 'STOP_MS', 'PAUSE_MS', 'GIVEN_MS', 'TOLD_MS']
    .map(name => Number(process.env[`STARTER_${name}`] || usual[name] * SCALE));
const [TRIES_MS, RESTS_MS, REFUSE_MS] = [usual.TRIES_MS, usual.RESTS_MS, usual.REFUSE_MS].map(all => all.map(ms => ms * SCALE));
const PAUSES = [5, 10, 20, 30];
const LONG = 45; // longer than SEEN_MS
const QUEUED_MS = 4000 * SCALE; // Dockers check waits 5 s for its answer, so it does not see a shorter silence
const DAILY = 5;
const ASK_MS = 5000;
const DOOR_MS = 15_000 * SCALE; // a door that has been silent for so long is hanging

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

const turns = createTurns({ editions: [NEW, BACK], triesMs: TRIES_MS, restsMs: RESTS_MS, livedMs: LIVED_MS });

let child = null;
let stopping = false;
let current = null; // the edition it is
let chosen = false; // a person has chosen the way back, see choice.js
let switching = false; // the child is stopped because of that
let canBack = false;
let ready = false; // it answers the customers
let promised = null; // the timer of when this container has to have taken over the database that another one gives away
let leaving = false; // the child ends because another container takes over. Customers are at the door then
let told = () => {};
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

// Tells the child to stop, and does not wait for ever.
function tell(one) {
    one.kill('SIGTERM');
    const limit = setTimeout(() => { log('the child is killed'); one.kill('SIGKILL'); }, STOP_MS);
    one.once('exit', () => clearTimeout(limit));
}

// Without waiting for the disk: this process has to answer Docker's order to stop whatever the disk does.
const CHOICE = fileOf(process.env.DATABASE_PATH || '');
let choiceAt = null; // when the file was written, 0 without one
let looking = false;
function lookAtChoice() {
    if (looking) return;
    looking = true;
    fs.stat(CHOICE, async (error, found) => {
        const at = found ? found.mtimeMs : error.code === 'ENOENT' ? 0 : choiceAt;
        if (at !== choiceAt) {
            const said = at > 0 ? await answerTo('chosen', NEW.dir) : NO;
            // It could not say, on a slow machine for instance. Then it is asked again, or the choice would be lost.
            if (said !== YES && said !== NO) { looking = false; return; }
            const wanted = said === YES && canBack;
            const [asked, first] = [at > 0, choiceAt === null]; // the first time it is only what was there when this container began
            if (!stopping && !switching && !leaving && child && (wanted ? current !== BACK && !(first && chosen) : chosen || (asked && !first && current !== NEW))) {
                log(`a person has chosen ${wanted ? BACK.name : NEW.name}`);
                switching = true;
                tell(child);
            }
            chosen = wanted;
            choiceAt = at;
        }
        looking = false;
    });
}

// Swarm still has the container that was there before, and that one goes on when this one ends. So this one does not try anything else.
function giveUpPromise(why) {
    log(`${why}, so this container ends and the other one goes on`);
    child?.kill('SIGKILL');
    end(1);
}

const door = createDoorkeeper({
    spawn, fd: handle.fd, clock, log, refuseMs: REFUSE_MS, finishMs: STOP_MS, isFree: () => ask('free'),
    may: () => (child && ready && !stopping && !switching ? null : 'it is not ready for that now'),
    leave: address => {
        if (!child || stopping) return;
        const one = child;
        leaving = true;
        if (current === CODES) return tell(one);
        one.send({ leave: address }, () => {});
        const kill = why => () => { log(`the child is killed: ${why}`); one.kill('SIGKILL'); };
        const limits = [setTimeout(kill('it does not end'), STOP_MS), setTimeout(kill('it does not answer'), TOLD_MS)];
        told = () => clearTimeout(limits[1]);
        one.once('exit', () => limits.forEach(clearTimeout));
    },
    told: () => told(),
    given: () => {
        log('the other container gives the database away');
        promised ??= setTimeout(() => giveUpPromise('the database was not taken over in time'), GIVEN_MS);
    },
    cannot: why => giveUpPromise(why)
});

// Resolves when the child has ended, with how. by: it is killed if it has not answered before then. forMs: only for so long after it first answers.
function run(edition, { by, note = '', forMs = 0 }) {
    log(`runs ${edition.name}${note && `: ${note}`}`);
    const began = clock();
    const one = spawn(process.execPath, [...process.execArgv, edition.script || path.join(edition.dir, 'server.js')], {
        stdio: ['ignore', 'inherit', 'inherit', handle.fd, 'ipc'], env: { ...process.env, LISTEN_FD: '3', STARTER_NOTE: note }
    });
    child = one;
    current = edition;
    ready = false;
    let up = false;
    let silent = 0;
    let told = false;
    let hung = false;
    let migratesUntil = 0; // it cannot answer meanwhile
    let next = null;
    let limit = null;
    const giveUp = () => {
        hung = true;
        log(`${edition.name} does not answer and is stopped`);
        one.kill('SIGKILL');
    };
    let first = setTimeout(giveUp, Math.max(0, by - clock()));
    one.on('message', what => {
        if (what === 'ok') wasOk = true;
        if (typeof what === 'object') door.edition(what);
        if (what !== 'migrates' || hung) return;
        // It gets the time a migration may take, now or, when Docker would not wait for that, at its next try. Killing it before it is
        // done leaves the database as it was.
        turns.needs(edition, MIGRATE_MS);
        const until = clock() + MIGRATE_MS;
        clearTimeout(first);
        if (until > seen + QUIET_MS) {
            log(`${edition.name} has too little time left to migrate the database`);
            return giveUp();
        }
        log(`${edition.name} migrates the database`);
        if (promised && !wasOk) {
            clearTimeout(promised);
            promised = setTimeout(() => giveUpPromise('the database was not taken over in time'), MIGRATE_MS);
        }
        migratesUntil = until;
        by = Math.max(by, until);
        first = setTimeout(giveUp, by - clock());
    });
    const look = async () => {
        lookAtChoice();
        const asked = clock();
        const status = await health();
        if (child !== one || stopping || switching || leaving || told || hung) return;
        ready = status === 200;
        if (ready) clearTimeout(promised);
        if (status === 202) door.wait(); // the edition is there, and another container has the database
        if (ready || status === 202) {
            clearTimeout(first);
            if (!up && forMs) limit = setTimeout(() => { told = true; tell(one); }, forMs);
            serves(up && !silent);
            up = true;
            silent = 0;
        } else if (clock() > migratesUntil) {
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
            ready = false;
            if (promised && !wasOk && !stopping) giveUpPromise(`${edition.name} ended with ${how}`);
            if (up && !silent && !hung) serves(true);
            if (!told && !stopping && !switching && !leaving) log(`${edition.name} ended with ${how} after ${Math.round(clock() - began)} ms`);
            resolve({ hung, answered: up, livedMs: clock() - began, how: hung ? 'no answer' : how });
        };
        one.once('exit', (code, signal) => ended(signal || code));
        one.once('error', error => ended(error.code)); // it could not be started
    });
}

const [YES, NO] = [0, 3];
const answerTo = (...what) => new Promise(resolve => {
    const one = spawn(process.execPath, [path.join(__dirname, 'probe.js'), ...what], { stdio: ['ignore', 'inherit', 'inherit'], timeout: ASK_MS, killSignal: 'SIGKILL' });
    one.once('exit', resolve); // null when it was killed
    one.once('error', () => resolve(null));
});
const ask = async (...what) => await answerTo(...what) === YES;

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

// Returns why the new edition is given up, or null when it is told to stop.
async function runNew(notes) {
    const deaths = [];
    let hungAt = null;
    for (;;) {
        const by = Math.max(seen + NEW_MS, clock() + QUEUED_MS);
        const given = by - clock();
        const { hung, answered, how, livedMs: lived } = await run(NEW, { by, note: notes.join('; ') });
        if (stopping || switching || leaving) return null;
        if (hung && !answered) turns.missed(NEW, given, clock());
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

// Both have had their first chance, or a person has chosen: the way back, then the printed codes, and then whoever has the turn.
async function takeTurns(why) {
    const note = `this container runs something else because ${why}`;
    let edition = BACK;
    let failed = 0;
    let by = Math.max(seen + BACK_MS, clock() + QUEUED_MS); // Docker does not see a start as quick as that, whatever came before
    for (;;) {
        const began = clock();
        let one = {};
        let given = 0;
        for (let quick = 0; !one.hung && quick < 2 && clock() < by; quick += 1) {
            given = by - clock();
            one = await run(edition, { by, note });
            if (stopping || switching || leaving) return;
            if (seen > began) by = Math.max(by, seen + NEW_MS);
        }
        failed = seen > began ? 0 : failed + 1;
        edition = turns.after(edition, one, given, clock());
        const limit = turns.limitMs(edition);
        // The codes are open three times as long as a try closed them for nothing, unless the next one is known to answer.
        const closed = one.hung && !one.answered && !turns.isSound(edition) ? 3 * (clock() - began) : 0;
        let pause = Math.max(PAUSES[Math.min(Math.max(failed - 1, 0), PAUSES.length - 1)] * PAUSE_MS, closed);
        // And long enough for Docker to see it before it could be too late.
        if (clock() + pause + limit > seen + QUIET_MS) pause = Math.max(pause, LONG * PAUSE_MS);
        await run(CODES, { by: clock() + ASK_MS, note, forMs: pause });
        if (stopping || switching || leaving) return;
        by = Math.min(clock() + limit, seen + QUIET_MS);
    }
}

// The door has the customers, and passes them on to the other container. Resolves when the edition here is to run again.
async function away() {
    let heard = clock();
    const timer = setInterval(async () => {
        // Docker asks the door meanwhile, so to Docker this container goes on answering.
        if (await health() === 200) { serves(true); heard = clock(); }
        if (clock() - heard < DOOR_MS || stopping) return;
        log('the door does not answer and is stopped');
        heard = clock();
        door.restart();
    }, POLL_MS);
    await door.home();
    clearInterval(timer);
    leaving = false;
}

async function finish() {
    await door.finish();
    end(0);
}

async function main() {
    const [canNew, back, choice] = await Promise.all([ask('config', NEW.dir), ask('config', BACK.dir), ask('chosen', NEW.dir)]);
    canBack = back;
    chosen = choice && canBack;
    const notes = [];
    if (!canBack) {
        log('the way back cannot read the variables');
        if (!await ask('free')) return end(1); // another container serves the customers, and goes on
        if (!canNew) endOnce();
        notes.push('the way back cannot read the variables');
    }
    for (;;) {
        if (leaving) await away();
        if (stopping) return finish();
        switching = false;
        const why = chosen ? 'a person has chosen it' : await runNew(notes);
        if (stopping) return finish();
        if (switching || leaving) continue;
        // Swarm has not been told ok, and somebody else has the database: then that one goes on, and this deployment fails.
        if (!chosen && !wasOk && !await ask('free')) {
            log('another container has the database and goes on');
            return end(1);
        }
        await takeTurns(why);
    }
}

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    if (leaving) { if (!child) finish(); return; } // the child has been told
    if (!child) return void finish();
    tell(child);
});
main();
