'use strict';

const { DatabaseSync } = require('node:sqlite');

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

const BUSY_MS = 5000;

function transaction(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = fn();
        db.exec('COMMIT');
        return result;
    } catch (error) {
        db.exec('ROLLBACK');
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

function openDatabase(file) {
    const db = new DatabaseSync(file);
    // The admin CLI opens the same file while the service runs. Without secure_delete a
    // deleted email stays in the file, and in every backup, until its place is used again.
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;`);
    transaction(db, () => {
        const { user_version: version } = db.prepare('PRAGMA user_version').get();
        if (version > MIGRATIONS.length) throw new Error(`Database is at version ${version}, newer than this code`);
        for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
        db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    });
    return db;
}

module.exports = { MIGRATIONS, compact, emptyLog, openDatabase, transaction, withoutSync };
