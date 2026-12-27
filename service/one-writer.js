'use strict';

// At most one process writes in the database, also when two containers run at the same time. An older edition does not
// know the rule, so it is SQLite's own lock that keeps it out: while this process writes, no other can even read.
// docs/dynamic-codes.md, "One process writes", has the whole story.
//
//   qrtool.db.writer   always empty; its lock is held by the one process of this edition that has the database open
//
// While another process has the database, this one only reads: it opens the printed codes, counts the scans in memory
// and lets everything else wait. The system lets go of the locks when a process ends, however it ends. But they are also
// gone if this process opens and closes the database file with `fs`, so nothing in the service may do that.

const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { isMarked, setVersion, versionOf } = require('./database-files');
const { transaction } = require('./db');
const { HttpError } = require('./http');

const LOOK_MS = 100;
// The app gives up after 15 seconds of silence, and Stripe sends the customer back after 10.
const WAIT_MS = 8 * 1000;
const MOST_WAITING = 500;
// How long requests under way have to end before the nightly backup is let in, and how long the backup has.
const DRAIN_MS = 15 * 1000;
const LEND_MS = 20 * 1000;
// Maintenance can ask others about many codes. The backup waits for it, and customers do not.
const WORK_MS = 5 * 60 * 1000;
const PROBLEM_MS = 60 * 1000;
// When nobody asks for /health. Longer than Docker can take to call a container unhealthy: three checks 30 seconds apart that take 5
// seconds each, at most 115 seconds after the start. Until then Swarm can still go back to an edition that the mark would stop.
const MARK_MS = 3 * 60 * 1000;

const isBusy = error => [5, 6].includes(error.errcode & 255);

// One process of this edition at a time has the database open: with two of them waiting, neither would ever get it.
// Returns the lock, to be kept for as long as the database is open, or null when another process has it.
function lockOut(file) {
    if (file === ':memory:') return { close() {} };
    const lock = new DatabaseSync(`${file}.writer`);
    try {
        lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
        return lock;
    } catch (error) {
        lock.close();
        if (isBusy(error)) return null;
        throw error;
    }
}

// Shuts every other process out of the database. Returns false, and leaves this connection unable to write, when
// another has it open. Until the first call SQLite would let it write, so this is called before the service answers.
function take(db) {
    const { timeout } = db.prepare('PRAGMA busy_timeout').get();
    try {
        db.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; PRAGMA query_only = OFF');
        db.exec('BEGIN IMMEDIATE; COMMIT'); // the lock is taken here and kept
        return true;
    } catch (error) {
        letIn(db);
        if (isBusy(error)) return false;
        throw error;
    } finally {
        db.exec(`PRAGMA busy_timeout = ${timeout}`);
    }
}

// Lets other processes in. This connection can only read from then on.
function letIn(db) {
    db.exec('PRAGMA query_only = ON');
    if (db.isTransaction) db.exec('ROLLBACK');
    db.exec('PRAGMA locking_mode = NORMAL');
    db.prepare('SELECT count(*) FROM sqlite_schema').get(); // SQLite lets go of the lock at the next reading
}

// Keeps every edition that does not know the rule from starting, also when this process is gone. The older one that already runs
// does not look at the version again, and goes on. Throws when the database is busy for too long.
function shutOutOlder(db, log) {
    if (isMarked(db)) return;
    // Beside the older one this connection only reads. This is the one thing it writes, and nothing else can come in between.
    const reads = db.prepare('PRAGMA query_only').get().query_only;
    db.exec('PRAGMA query_only = OFF');
    try {
        transaction(db, () => setVersion(db, versionOf(db), true));
    } finally {
        if (reads) db.exec('PRAGMA query_only = ON');
    }
    log('database: marked, so an edition without one-writer.js can no longer start on it');
}

const isAlive = pid => {
    try {
        return process.kill(pid, 0);
    } catch (error) {
        return error.code === 'EPERM';
    }
};

// onTake: called every time this process begins to write.
function createWriter({ db, log, onTake = () => {}, waitMs = WAIT_MS, drainMs = DRAIN_MS, lendMs = LEND_MS, workMs = WORK_MS, problemMs = PROBLEM_MS, markMs = MARK_MS, mostWaiting = MOST_WAITING }) {
    const counted = new Map(); // `${slug} ${day}` -> scans that are not in the database yet
    const waiting = new Set(); // functions that take an error or nothing
    let state = 'reads'; // or 'writes', 'drains', 'lent', 'stopped'
    let holds = false; // whether this process has the database alone. It keeps it while requests end, also after a stop
    let since = performance.now(); // when this process last could write
    let active = 0; // requests and work under way that may write
    let drained = () => {};
    let timer = null;
    let working = null; // maintenance under way
    let lending = false;
    let marked = false;
    let reserve = null;

    // Before the first /health that says ok, because Swarm tells the older one to stop at that: from then on no new one can
    // take its place. Not sooner: if this process dies while it starts, the older one goes on or comes back, and has to be able to
    // start. That is also so when this one has the database alone: until the mark is there, the lock keeps others out.
    // Once, so that `admin.js allow-older` is not undone by the next /health.
    function mark() {
        if (marked) return;
        shutOutOlder(db, log);
        marked = true;
        clearTimeout(reserve);
    }

    function markLater() {
        reserve = setTimeout(() => {
            try {
                mark();
            } catch (error) {
                log(`database: not marked yet: ${error.message}`);
                markLater();
            }
        }, markMs).unref();
    }

    // Slugs, not ids: the owner may have deleted the code meanwhile, and an id is used again.
    function writeCounts() {
        if (!counted.size || !holds) return;
        const add = db.prepare('INSERT INTO scans (code_id, day, count) SELECT id, ?, ? FROM codes WHERE slug = ? ON CONFLICT DO UPDATE SET count = count + excluded.count');
        try {
            transaction(db, () => {
                for (const [key, count] of counted) add.run(key.split(' ')[1], count, key.split(' ')[0]);
            });
            log(`database: ${total()} scans that were counted meanwhile are saved`);
            counted.clear();
        } catch (error) {
            log(`scans not saved yet: ${error.message}`); // the next maintenance tries again
        }
    }
    const total = () => [...counted.values()].reduce((sum, count) => sum + count, 0);

    function begin() {
        if (!marked && !reserve) markLater();
        state = 'writes';
        holds = true;
        log('database: this process has it alone and writes');
        writeCounts();
        onTake();
        for (const go of waiting) go();
    }

    function look() {
        timer = null;
        if (state !== 'reads') return;
        if (take(db)) begin();
        else timer = setTimeout(look, LOOK_MS);
    }

    // Before the first request, so that a process that is alone starts as it always has.
    function start() {
        if (take(db)) return begin();
        log('database: another process has it open. Until it has gone, this one opens the printed codes and lets everything else wait');
        timer = setTimeout(look, LOOK_MS);
    }

    function leave() {
        active -= 1;
        if (!active) drained();
    }

    // Resolves when the caller may write, with the function it must call when it is done. Nothing has happened to a
    // request that is refused here, so it can be sent again.
    async function enter({ ms = waitMs, res = null } = {}) {
        if (state !== 'writes') {
            const busy = () => new HttpError(503, 'waitedTooLong');
            if (state === 'stopped' || waiting.size >= mostWaiting) throw busy();
            await new Promise((resolve, reject) => {
                const go = error => {
                    clearTimeout(limit);
                    res?.off('close', gone);
                    waiting.delete(go);
                    if (error) return reject(error);
                    active += 1; // here, not after the await: the backup may be let in before that
                    return resolve();
                };
                const gone = () => go(busy()); // nobody is there to see what came of it
                const limit = setTimeout(gone, ms);
                res?.once('close', gone);
                waiting.add(go);
            });
        } else {
            active += 1;
        }
        let left = false;
        return () => {
            if (!left) leave();
            left = true;
        };
    }

    // Runs maintenance, one at a time and never while the backup is on its way in.
    async function work(fn) {
        if (working || lending || state !== 'writes') return;
        const leave = await enter();
        working = fn().finally(() => {
            working = null;
            leave();
        });
        await working;
    }

    // Lets the nightly backup read, which is a process of its own that begins right after `compact`. Resolves when it
    // can. until: the process that runs both; when it has ended, so has the backup.
    async function lend(until) {
        // Given directly to `docker exec` the command has no shell, and its parent is 0. No backup comes after it then.
        if (!Number.isInteger(until) || until <= 1 || !isAlive(until)) return;
        if (lending || state !== 'writes') throw new Error('The database cannot be read by the backup now. Run this again');
        mark(); // the lock is let go of
        lending = true;
        try {
            await giveAway(until);
        } finally {
            lending = false;
        }
    }

    async function giveAway(until) {
        if (working) await Promise.race([working.catch(() => {}), new Promise(resolve => { setTimeout(resolve, workMs).unref(); })]);
        if (state !== 'writes') return;
        state = 'drains';
        const ended = await new Promise(resolve => {
            const limit = setTimeout(() => resolve(false), drainMs);
            drained = () => { clearTimeout(limit); resolve(true); };
            if (!active) drained();
        });
        drained = () => {};
        if (state !== 'drains') return; // told to stop meanwhile
        if (!ended) {
            begin();
            throw new Error('A request took too long to end, so the database is not free to be read. A backup now fails. Run this again');
        }
        letIn(db);
        holds = false;
        state = 'lent';
        const lentAt = performance.now();
        log('database: free to be read by the backup');
        const back = () => {
            timer = null;
            if (state !== 'lent') return;
            if (isAlive(until) && performance.now() - lentAt < lendMs) timer = setTimeout(back, LOOK_MS);
            else {
                state = 'reads';
                since = performance.now();
                look();
            }
        };
        timer = setTimeout(back, LOOK_MS);
    }

    function count(slug, day) {
        const key = `${slug} ${day}`;
        counted.set(key, (counted.get(key) || 0) + 1);
    }

    // From here only the printed codes are opened, until the requests under way have ended.
    function stop() {
        state = 'stopped';
        clearTimeout(timer);
        clearTimeout(reserve);
        for (const go of waiting) go(new HttpError(503, 'waitedTooLong'));
        saveScans();
    }

    // Right before the database is closed, when nobody is answered any more.
    function end() {
        saveScans();
        if (counted.size) log(`database: ${total()} scans are not saved, because this process never got to write`);
    }

    function saveScans() {
        holds ||= take(db); // the other one may have gone since we last looked
        writeCounts();
    }

    // What a monitor outside the service needs to hear, or null.
    const problem = () => (state === 'reads' && performance.now() - since > problemMs
        ? 'database: another process has it, so nobody can log in, buy or change anything. The printed codes work' : null);

    return { count, end, enter, lend, mark, problem, start, stop, work, writeCounts, writes: () => holds };
}

// For a database that no other process uses, as in the tests.
const alone = { count() {}, enter: async () => () => {}, mark() {}, problem: () => null, writes: () => true };

// Where the service listens for admin.js: in the container's own folder for temporary files.
const socketOf = file => path.join(os.tmpdir(), `qrtool-${crypto.createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 16)}.sock`);

module.exports = { MARK_MS, alone, createWriter, lockOut, shutOutOlder, socketOf, take };
