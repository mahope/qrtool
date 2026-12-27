'use strict';

// A rehearsal of the migration in the next edition, so that a refusal is known before that edition is deployed. It
// runs in a process of its own once the service answers, on a copy that is deleted afterwards. The database is only
// read, which holds up no scan: in WAL a reader does not keep anybody from writing. Whatever happens here, the service
// goes on. The copy goes through the same openDatabase() as the real one, so it is the same checks and limits.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { NIGHT, examine, isNight, needRoomToMigrate, reasonOf, versionOf } = require('./database-files');
const { MIGRATIONS, openDatabase } = require('./db');

const REHEARSAL_MS = 60 * 1000;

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

// In the process of its own. Returns the sizes; throws the reason when the migration would be refused.
function rehearse(file, print) {
    const trial = `${file}.trial`;
    const { bavail, bsize } = fs.statfsSync(path.dirname(file));
    print(`the database is ${fs.statSync(file).size} bytes and the disk has ${bavail * bsize} free`);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        examine(db); // VACUUM INTO builds the indexes again, so the trial copy can be sound when the database is not
        // What the migration asks for, and the trial copy beside it.
        needRoomToMigrate(file, fs.statSync(file).size);
        db.prepare('VACUUM INTO ?').run(trial);
    } finally {
        db.close();
    }
    MIGRATIONS.push(NEXT);
    // Without the line that names the copy: it is not one to restore.
    openDatabase(trial, { log: line => line.includes(' copy ') || print(line.replace(/^database: /, '')) }).close();
}

if (require.main === module) {
    const [, , file] = process.argv;
    os.setPriority(10);
    clear(file);
    try {
        rehearse(file, console.log);
    } catch (error) {
        console.log(`refused: ${reasonOf(error)}`);
        process.exitCode = 1;
    } finally {
        clear(file);
    }
}

// Logs one line that ends the matter: PASSED or NOT PASSED. Returns a promise for the tests; the service does not wait.
function rehearseNext({ db, log, now = Date.now, limitMs = REHEARSAL_MS }) {
    const file = db.location();
    if (!file || versionOf(db) > MIGRATIONS.length) return Promise.resolve();
    const next = MIGRATIONS.length + 1;
    if (isNight(now())) {
        log(`database: rehearsal of version ${next}: NOT HELD ${NIGHT}. Restart the service after 06:00`);
        return Promise.resolve();
    }
    const started = performance.now();
    return new Promise(resolve => {
        execFile(process.execPath, [__filename, file], { env: {}, timeout: limitMs, killSignal: 'SIGKILL' }, (error, stdout) => {
            const lines = stdout.trim().split('\n').filter(Boolean);
            try {
                clear(file); // a process that was killed has not
            } catch (problem) {
                lines.push(`the trial copy could not be deleted (${reasonOf(problem)})`);
            }
            for (const line of lines) log(`database: rehearsal of version ${next}: ${line}`);
            if (error?.killed) log(`database: rehearsal of version ${next}: it did not finish in ${limitMs / 1000} seconds`);
            log(`database: rehearsal of version ${next}: ${error ? 'NOT PASSED. Do not deploy the next edition' : 'PASSED'} (${Math.round(performance.now() - started)} ms)`);
            resolve(!error);
        });
    });
}

module.exports = { NEXT, rehearse, rehearseNext };
