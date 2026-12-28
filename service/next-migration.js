'use strict';

// A rehearsal of the migration in the next edition, so that a refusal is known before that edition is deployed. It
// runs in a process of its own once the service answers, on a copy that is deleted afterwards. The database is only
// read, which holds up no scan: in WAL a reader does not keep anybody from writing. Whatever happens here, the service
// goes on. The copy goes through the same openDatabase() as the real one, so it is the same checks and limits.
// This process has the database alone (one-writer.js), so it makes the copy itself, page for page, faults and all.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');
const { Worker } = require('node:worker_threads');
const { NIGHT, examine, isNight, needRoomToMigrate, reasonOf, rehearsed, versionOf } = require('./database-files');
const { MIGRATIONS, openDatabase } = require('./db');

const REHEARSAL_MS = 60 * 1000;
const TRIES = 20;
const PAUSE_MS = 100;

// Migration 9 as it is in the next edition (service/db.js there). test/service-step.test.js holds it to that with a hash.
const NEXT = `
-- Which addresses a code got its warnings for: the warning can outlive a change of address, and an
-- address can come back after a release. The trigger holds for everybody who sets a warning.
-- Can run twice, like the one above.
CREATE TABLE IF NOT EXISTS warnings (
    code_id INTEGER NOT NULL REFERENCES codes(id) ON DELETE CASCADE,
    target TEXT NOT NULL,
    state_by TEXT NOT NULL,
    state_reason TEXT,
    PRIMARY KEY (code_id, target)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS warning_given AFTER UPDATE OF state, state_by, state_reason ON codes WHEN NEW.state = 'flagged'
BEGIN
    INSERT OR REPLACE INTO warnings (code_id, target, state_by, state_reason) VALUES (NEW.id, NEW.target, NEW.state_by, NEW.state_reason);
END;
INSERT INTO warnings (code_id, target, state_by, state_reason) SELECT id, target, state_by, state_reason FROM codes
    WHERE state = 'flagged' AND state_by IS NOT NULL AND id NOT IN (SELECT code_id FROM warnings);
`;

function clear(file) {
    const start = `${path.basename(file)}.trial`;
    for (const name of fs.readdirSync(path.dirname(file))) if (name.startsWith(start)) fs.rmSync(path.join(path.dirname(file), name), { force: true });
}

// In the process of its own, on a copy of the database. Throws the reason when the migration would be refused.
function rehearse(trial, print) {
    const db = new DatabaseSync(trial, { readOnly: true });
    try {
        examine(db); // the migration builds the indexes again in its own copy, so one that does not fit its table is found here
    } finally {
        db.close();
    }
    MIGRATIONS.push(NEXT);
    // Without the line that names the copy: it is not one to restore.
    openDatabase(trial, { log: line => line.includes(' copy ') || print(line.replace(/^database: /, '')) }).close();
}

// The service ends this process when it stops itself. When the service is killed nobody does, nor holds this to its limit, so it looks for itself.
// In a thread, because the other one is busy in SQLite. It is orphaned when it has another parent than the one that started it.
function endWith(parent) {
    new Worker(`
        const parent = require('node:worker_threads').workerData;
        setInterval(() => { if (process.ppid !== parent) process.kill(process.pid, 'SIGKILL'); }, 200);`, { eval: true, workerData: parent }).unref();
}

if (require.main === module) {
    os.setPriority(10);
    endWith(Number(process.argv[3]));
    try {
        rehearse(process.argv[2], console.log);
    } catch (error) {
        console.log(`refused: ${reasonOf(error)}`);
        process.exitCode = 1;
    }
}

// SQLite refuses to copy while this same connection is in a transaction, as when a customer or maintenance saves something,
// and Node then gives the error the number 0. That says nothing about the copy, so it is made again. Any other error is
// a refusal at once, and so is this one when it goes on: NOT PASSED is never held back, only given a little later.
async function copyTo(db, trial, signal) {
    for (let tries = 1; ; tries++) {
        signal?.throwIfAborted();
        try {
            return await backup(db, trial, { progress: () => signal?.throwIfAborted() });
        } catch (error) {
            if (signal?.aborted || error.errcode !== 0) throw error;
            if (tries === TRIES) throw new Error(`the database was being written to at all of ${TRIES} tries to copy it`, { cause: error });
        }
        clear(db.location());
        await new Promise(resolve => { setTimeout(resolve, PAUSE_MS); });
    }
}

// Logs one line that ends the matter: PASSED or NOT PASSED, or NOT HELD. The promise is for the tests, and for a service that stops: when signal
// says so, it is over once the process has ended and the copy is deleted.
async function rehearseNext({ db, log, now = Date.now, limitMs = REHEARSAL_MS, signal }) {
    const file = db.location();
    if (!file || versionOf(db) > MIGRATIONS.length) return undefined;
    const say = text => log(`database: rehearsal of version ${MIGRATIONS.length + 1}: ${text}`);
    if (isNight(now())) return say(`NOT HELD ${NIGHT}. Restart the service after 06:00`);
    const started = performance.now();
    const trial = `${file}.trial`;
    let passed = false;
    rehearsed.add(file);
    try {
        clear(file);
        const { size } = fs.statSync(file);
        const { bavail, bsize } = fs.statfsSync(path.dirname(file));
        say(`the database is ${size} bytes and the disk has ${bavail * bsize} free`);
        needRoomToMigrate(file, size); // what the migration asks for, and the trial copy beside it
        db.exec('PRAGMA shrink_memory'); // or a page this process has in memory would hide one that is damaged on the disk
        await copyTo(db, trial, signal);
        signal?.throwIfAborted();
        passed = await new Promise(resolve => {
            // Not the signal option of execFile: that does not wait until the process has ended.
            const end = () => child.kill('SIGKILL');
            const child = execFile(process.execPath, [__filename, trial, String(process.pid)], { env: {}, timeout: limitMs, killSignal: 'SIGKILL' }, (error, stdout) => {
                signal?.removeEventListener('abort', end);
                if (signal?.aborted) return resolve(false);
                for (const line of stdout.trim().split('\n').filter(Boolean)) say(line);
                if (error?.killed) say(`it did not finish in ${limitMs / 1000} seconds`);
                // A copy that is gone or empty is migrated too, as a new database, and without that line.
                const checked = /^version 8 to 9 .* [1-9]\d* rows before .* all checks passed$/m.test(stdout);
                if (!error && !checked) say('refused: the copy was empty or gone, so nothing was checked');
                resolve(!error && checked);
            });
            signal?.addEventListener('abort', end);
        });
    } catch (error) {
        if (!signal?.aborted) say(`refused: ${reasonOf(error)}`);
    }
    try {
        clear(file);
    } catch (problem) {
        say(`the trial copy could not be deleted (${reasonOf(problem)})`);
    }
    rehearsed.delete(file);
    if (signal?.aborted && !passed) return say('NOT HELD to the end, because the service was told to stop');
    say(`${passed ? 'PASSED' : 'NOT PASSED. Do not deploy the next edition'} (${Math.round(performance.now() - started)} ms)`);
    return passed;
}

module.exports = { NEXT, rehearseNext };
