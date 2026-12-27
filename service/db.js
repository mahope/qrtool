'use strict';

const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { Worker } = require('node:worker_threads');

const { NIGHT, copyDatabase, examine, isNight, reasonOf, remove, versionOf } = require('./database-files');

// Each entry runs once, in order, inside a transaction. Append, never edit.
const MIGRATIONS = [`
CREATE TABLE accounts (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    lang TEXT NOT NULL,
    stripe_customer_id TEXT UNIQUE,
    pause_mail_due INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE login_tokens (
    hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    lang TEXT NOT NULL,
    expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE sessions (
    hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE subscriptions (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    plan TEXT,
    ends_at INTEGER,
    cancels INTEGER NOT NULL
) STRICT;
CREATE INDEX subscriptions_account ON subscriptions(account_id);
CREATE TABLE codes (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    target TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'flagged', 'blocked')),
    state_by TEXT CHECK (state_by IN ('auto', 'admin')),
    state_reason TEXT,
    checked_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX codes_account ON codes(account_id);
CREATE TABLE retired_slugs (slug TEXT PRIMARY KEY) STRICT;
CREATE TABLE scans (
    code_id INTEGER NOT NULL REFERENCES codes(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (code_id, day)
) STRICT, WITHOUT ROWID;
CREATE TABLE reports (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL,
    reason TEXT NOT NULL,
    details TEXT NOT NULL,
    contact TEXT,
    created_at INTEGER NOT NULL,
    handled_at INTEGER
) STRICT;
CREATE TABLE blocked_domains (domain TEXT PRIMARY KEY) STRICT;
CREATE TABLE stripe_events (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL) STRICT;
`, `
-- The target a person released; the daily check leaves it alone.
ALTER TABLE codes ADD COLUMN released_target TEXT;
ALTER TABLE retired_slugs ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0;
`, `
-- The only name RevenueCat knows an account by: a random UUID (version 4).
ALTER TABLE accounts ADD COLUMN app_user_id TEXT;
UPDATE accounts SET app_user_id = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2)
    || '-' || substr('89AB', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)));
CREATE UNIQUE INDEX accounts_app_user ON accounts(app_user_id);
-- 1 once the app has logged in; before that RevenueCat cannot know the account.
ALTER TABLE accounts ADD COLUMN app_used INTEGER NOT NULL DEFAULT 0;
-- 1 from the moment an event arrives until its new state is read and mailed.
ALTER TABLE accounts ADD COLUMN store_sync_due INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subscriptions ADD COLUMN source TEXT NOT NULL DEFAULT 'stripe' CHECK (source IN ('stripe', 'store'));
ALTER TABLE subscriptions ADD COLUMN store TEXT;
ALTER TABLE subscriptions ADD COLUMN manage_url TEXT;
ALTER TABLE subscriptions ADD COLUMN synced_at INTEGER;
CREATE TABLE login_codes (
    hash TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    email TEXT NOT NULL,
    lang TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE api_tokens (
    hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
) STRICT;
`, `
-- Withdrawals from the contract. Not tied to an account: anybody can send one, and the
-- statement must outlive the account.
CREATE TABLE withdrawals (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    receipt_to TEXT NOT NULL,
    lang TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    receipt_sent INTEGER NOT NULL DEFAULT 0,
    notice_sent INTEGER NOT NULL DEFAULT 0,
    handled_at INTEGER
) STRICT;
`, `
-- When the customer last asked for the subscription to begin at once, in which words and for
-- which plan. Null until then.
ALTER TABLE accounts ADD COLUMN start_requested_at INTEGER;
ALTER TABLE accounts ADD COLUMN start_request TEXT;
ALTER TABLE accounts ADD COLUMN start_plan TEXT;
`, `
-- Deleted accounts whose customer RevenueCat still has, by the random id alone.
CREATE TABLE store_deletions (
    app_user_id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL
) STRICT;
`, `
-- Login in the app with a password, Google or Apple. Only new tables, and only when they are not there,
-- so that the version before can run on this database and this one again after it (DEPLOYMENT.md).
CREATE TABLE IF NOT EXISTS passwords (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;
-- Who the account is at Google or Apple. token is Apple's, for ending the access when the account is deleted.
CREATE TABLE IF NOT EXISTS identities (
    provider TEXT NOT NULL CHECK (provider IN ('google', 'apple')),
    subject TEXT NOT NULL,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    token TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (provider, subject)
) STRICT;
CREATE INDEX IF NOT EXISTS identities_account ON identities(account_id);
-- What the account gets when a mailed code is used: a new password or an identity.
CREATE TABLE IF NOT EXISTS login_additions (
    login TEXT PRIMARY KEY REFERENCES login_codes(hash) ON DELETE CASCADE,
    password TEXT,
    provider TEXT,
    subject TEXT,
    token TEXT
) STRICT;
-- Accounts made with Google or Apple whose email nobody has shown they can read. See logins.js.
CREATE TABLE IF NOT EXISTS unproven_emails (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE
) STRICT;
-- Someone Google or Apple has just named, until the app fetches the result (challenge), or
-- until a mailed code shows that the email is theirs too (without challenge).
CREATE TABLE IF NOT EXISTS login_handoffs (
    hash TEXT PRIMARY KEY,
    challenge TEXT,
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    email TEXT,
    trust TEXT NOT NULL,
    token TEXT,
    lang TEXT NOT NULL,
    expires_at INTEGER NOT NULL
) STRICT;
-- Apple's tokens from deleted accounts, until Apple has ended the access.
CREATE TABLE IF NOT EXISTS apple_revocations (
    id INTEGER PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL
) STRICT;
`, `
-- Accounts with lasting access and no subscription, set by hand with admin.js free-access.
CREATE TABLE IF NOT EXISTS free_access (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
) STRICT;
`, `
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
`];

// Newer versions this edition can run on as they are. Only for an edition made to be the step before a migration and
// the way back from it (DEPLOYMENT.md); empty here.
const ALSO_RUNS_ON = [];
// When migration 9 is refused, this edition goes on at version 8, or no printed code would work until a person had
// deployed another. There is no table `warnings` then, and warningsOf() in safety.js is the only one that reads it.
const STAYS_ON = [8];

const BUSY_MS = 5000;
// Refused above this. Nothing is served meanwhile, and Swarm watches a new container for 30 seconds.
const MIGRATION_LIMIT_MS = 20 * 1000;
const MIGRATION_KILL_MS = 25 * 1000;
const HUNG_MS = 60 * 60 * 1000;

function transaction(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = fn();
        db.exec('COMMIT');
        return result;
    } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK'); // SQLite has done it itself when the disk is full
        throw error;
    }
}

// For writes that may be lost if the whole server stops hard (power failure, kernel
// crash, forced reset), such as a scan count: they skip the wait for the disk, which
// costs far more than the write. The file cannot be damaged by it (WAL), and every
// other commit still waits. fn must be synchronous and must not run inside a
// transaction, where SQLite does not allow the change.
function withoutSync(db, fn) {
    db.exec('PRAGMA synchronous = NORMAL');
    try {
        return fn();
    } finally {
        db.exec('PRAGMA synchronous = FULL');
    }
}

// The log beside the database (-wal) keeps old pages until they are written over, and the
// file backup of the volume takes it along. Emptied without waiting: when another process
// is reading, this returns false and the next call does it.
function emptyLog(db) {
    db.exec('PRAGMA busy_timeout = 0');
    try {
        return db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy === 0;
    } finally {
        db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    }
}

// Rewrites the whole file with only what is in it now. secure_delete misses the copies
// SQLite leaves behind when it moves rows between pages; this does not.
function compact(db) {
    db.exec('VACUUM');
    return emptyLog(db);
}

// Ends the process when a migration hangs. SQLite and the disk are waited for, so nothing in this thread can: a limit
// that is only looked at between two calls is no limit on a disk that has stopped answering. Killing it before the
// COMMIT is safe, the next start finds the database as it was. The file `.hung` tells that start not to try at once.
// Returns a function that calls it off, and that never returns when it is too late for that.
function watch(file, ms, seconds) {
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(`
        const fs = require('node:fs');
        const { flag, file, ms, seconds } = require('node:worker_threads').workerData;
        if (Atomics.wait(flag, 0, 0, ms) === 'timed-out' && Atomics.compareExchange(flag, 0, 0, 2) === 0) {
            const kill = () => process.kill(process.pid, 'SIGKILL');
            fs.writeSync(2, 'database: migration stopped after ' + seconds + ' seconds, the database is as it was\\n');
            setTimeout(kill, 1000);
            fs.writeFile(file + '.hung', '', kill);
        }`, { eval: true, workerData: { flag, file, ms: Math.max(ms, 1), seconds } });
    worker.unref();
    return () => {
        if (Atomics.compareExchange(flag, 0, 0, 1) === 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
        Atomics.notify(flag, 0);
    };
}

// Brings the database to the newest version. One with customers in it is checked and copied first, and checked again
// before the COMMIT. Whatever goes wrong until then leaves it at the version it had. All of it holds the write lock, so
// another process waits and then finds the work done.
// limitMs: refused when the first reading shows that it would take longer, or when it has. killMs: see watch().
function migrate(db, file, { log, now, limitMs, killMs }) {
    const started = performance.now();
    const spent = () => performance.now() - started;
    const inTime = () => {
        if (spent() > limitMs) throw new Error(`it took more than ${limitMs / 1000} seconds`);
    };
    let from;
    let copy = null;
    let before = null;
    let after = null;
    let callOff = () => {};
    try {
        transaction(db, () => {
            from = versionOf(db);
            if (from === MIGRATIONS.length || ALSO_RUNS_ON.includes(from)) return;
            if (from > MIGRATIONS.length) throw new Error(`Database is at version ${from}, newer than this code`);
            if (from > 0 && file !== ':memory:') {
                const hung = fs.statSync(`${file}.hung`, { throwIfNoEntry: false });
                if (hung && Date.now() - hung.mtimeMs < HUNG_MS) throw new Error('it hung less than an hour ago and is not tried again yet');
                fs.rmSync(`${file}.hung`, { force: true });
                callOff = watch(file, killMs - spent(), killMs / 1000);
                const reading = performance.now();
                before = examine(db);
                const took = performance.now() - reading;
                // The copy, reading the copy and reading the result: at least three times more.
                if (4 * took > limitMs) throw new Error(`reading it took ${Math.ceil(took)} ms, so all of it would take more than ${limitMs / 1000} seconds`);
                copy = copyDatabase(file, before, now());
                inTime();
            }
            for (const sql of MIGRATIONS.slice(from)) db.exec(sql);
            db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
            if (!before) return;
            inTime();
            after = examine(db);
            if (after.version !== MIGRATIONS.length) throw new Error('the version was not set');
            if (after.orphans > before.orphans) throw new Error(`${after.orphans - before.orphans} rows lost what they belong to`);
            const lost = Object.keys(before.rows).filter(table => !(after.rows[table] >= before.rows[table]));
            if (lost.length) throw new Error(`rows are missing in ${lost.join(', ')}`);
            inTime();
            callOff();
        });
    } catch (error) {
        callOff();
        if (!(from > 0 && from < MIGRATIONS.length) || file === ':memory:') throw error;
        // The database is as the copy, so the copy is of no use, and every new try would leave one more.
        if (copy && versionOf(db) === from) remove(copy.path);
        throw new Error(`Migration ${from} to ${MIGRATIONS.length} not done, the database is as it was: ${reasonOf(error)}`);
    }
    if (after) {
        log(`database: version ${from} to ${after.version} in ${Math.round(performance.now() - started)} ms, ${before.total} rows before and ${after.total} after, all checks passed`);
        log(`database: copy from before it ${copy.name}, ${copy.size} bytes, checked`);
    }
}

// stay: when the migration is refused, or it is night, use the database at the version it has. For the service.
// migrate: false leaves that to the service, for the admin CLI: its log would not be seen.
function openDatabase(file, { stay = false, migrate: mayMigrate = true, log = () => {}, now = Date.now, limitMs = MIGRATION_LIMIT_MS, killMs = MIGRATION_KILL_MS } = {}) {
    const db = new DatabaseSync(file);
    // The admin CLI opens the same file while the service runs. Without secure_delete a
    // deleted email stays in the file, and in every backup, until its place is used again.
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;`);
    try {
        const canStay = STAYS_ON.includes(versionOf(db));
        if (canStay && !mayMigrate) return db;
        if (canStay && stay && isNight(now())) {
            log(`database: not migrated ${NIGHT}. The service goes on at version ${versionOf(db)}, and nothing was changed. Restart it after 06:00`);
            return db;
        }
        migrate(db, file, { log, now, limitMs, killMs });
    } catch (error) {
        let version = null;
        try {
            version = stay && versionOf(db);
        } catch { /* it cannot be read at all */ }
        if (!STAYS_ON.includes(version)) {
            db.close();
            throw error;
        }
        log(`database: ${error.message}. The service goes on at version ${version}, and nothing was changed. Deploy the edition from before this one`);
    }
    return db;
}

module.exports = { MIGRATIONS, STAYS_ON, RUNS_ON: [MIGRATIONS.length, ...ALSO_RUNS_ON], compact, emptyLog, openDatabase, transaction, withoutSync };
