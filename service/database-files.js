'use strict';

// The files beside the database: the copy made before a migration, taking such a copy back, and when
// each of them is deleted. docs/dynamic-codes.md, "Migrations and the way back", has the whole story.
//
//   qrtool.db.v8-20261227T120000Z-<hash>.copy      made just before the database left version 8
//   qrtool.db.v8-20261227T120000Z-<hash>.restored  that copy has been taken back once; names only
//   qrtool.db.aside-<time of the copy>-<now>       the database that was in use until then
//   qrtool.db.lock                                 always empty; who uses the database is seen by its lock
//
// Nothing here logs what is in the database: only names of files, sizes, versions and numbers.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const HOUR = 60 * 60 * 1000;
// `compact` deletes the copies every night, before the volume is backed up. This is for when it does not run.
const COPY_KEEP_MS = 24 * HOUR;
const ASIDE_KEEP_MS = 7 * 24 * HOUR;
const MOST_COPIES = 3;
const SPARE_BYTES = 16 * 1024 * 1024;
const BUSY_MS = 5000;
const SIDES = ['-wal', '-shm', '-journal'];

const stampOf = ms => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
const timeOf = stamp => Date.parse(stamp.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z'));
const COPY = /^\.v(?<version>\d+)-(?<stamp>\d{8}T\d{6}Z)-(?<hash>[0-9a-f]{16})\.copy$/;
const ASIDE = /^\.aside-(?<copied>\d{8}T\d{6}Z)-(?<stamp>\d{8}T\d{6}Z)$/;

const isBusy = error => [5, 6].includes(error.errcode & 255);
// SQLite's own message can name a table; the general one for the number cannot name anything else either.
const reasonOf = error => (error.errcode ? `SQLite ${error.errcode}, ${error.errstr}` : error.message);

// The files beside the database whose names fit, oldest first.
function besides(file, pattern) {
    const base = path.basename(file);
    return fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(base))
        .map(name => ({ name, path: path.join(path.dirname(file), name), ...pattern.exec(name.slice(base.length))?.groups }))
        .filter(found => found.stamp).sort((a, b) => a.stamp.localeCompare(b.stamp));
}

function remove(file) {
    for (const name of [file, ...SIDES.map(side => file + side)]) fs.rmSync(name, { force: true });
}

function sync(file) {
    const handle = fs.openSync(file, 'r');
    try {
        fs.fsyncSync(handle);
    } finally {
        fs.closeSync(handle);
    }
}

function hashOf(file) {
    const hash = crypto.createHash('sha256');
    const part = Buffer.alloc(1024 * 1024);
    const handle = fs.openSync(file, 'r');
    try {
        for (let size; (size = fs.readSync(handle, part));) hash.update(part.subarray(0, size));
    } finally {
        fs.closeSync(handle);
    }
    return hash.digest('hex').slice(0, 16);
}

function needRoom(file, bytes) {
    const { bavail, bsize } = fs.statfsSync(path.dirname(file));
    const needed = bytes + SPARE_BYTES;
    if (bavail * bsize < needed) throw new Error(`the disk has ${bavail * bsize} bytes free and ${needed} are needed`);
}

const versionOf = db => db.prepare('PRAGMA user_version').get().user_version;

// Reads the whole database. Throws when it is damaged.
function examine(db) {
    if (db.prepare('PRAGMA integrity_check(1)').get().integrity_check !== 'ok') throw new Error('the integrity check failed');
    const rows = {};
    for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
        rows[name] = db.prepare(`SELECT count(*) AS n FROM "${name}"`).get().n;
    }
    return {
        version: versionOf(db), rows, total: Object.values(rows).reduce((sum, n) => sum + n, 0),
        orphans: db.prepare('PRAGMA foreign_key_check').all().length,
        schema: JSON.stringify(db.prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY type, name').all())
    };
}

function examineFile(file) {
    if (!fs.statSync(file).size) throw new Error('the file is empty');
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        const { page_count: pages } = db.prepare('PRAGMA page_count').get();
        const { page_size: size } = db.prepare('PRAGMA page_size').get();
        if (pages * size !== fs.statSync(file).size) throw new Error('the file does not have its full size');
        return examine(db);
    } finally {
        db.close();
    }
}

// Copies the database as it is now and reads the copy back. The caller holds the write lock, so no other
// process can change anything between the copy and the migration, or make a copy at the same time.
// VACUUM INTO takes nothing deleted along, and it reads what is still in the log (-wal).
function copyDatabase(file, before, now) {
    const { size } = fs.statSync(file);
    needRoom(file, 3 * size); // the copy, and a migration that rewrites everything
    const partial = `${file}.partial`;
    remove(partial); // from a process that was killed
    try {
        const reader = new DatabaseSync(file, { readOnly: true });
        try {
            reader.prepare('VACUUM INTO ?').run(partial);
        } finally {
            reader.close();
        }
        sync(partial);
        const copy = examineFile(partial);
        for (const part of ['version', 'schema', 'total', 'orphans']) {
            if (copy[part] !== before[part]) throw new Error(`the copy is not like the database (${part})`);
        }
        if (JSON.stringify(copy.rows) !== JSON.stringify(before.rows)) throw new Error('the copy is not like the database (rows)');
        const made = `${file}.v${before.version}-${stampOf(now)}-${hashOf(partial)}.copy`;
        fs.renameSync(partial, made);
        sync(path.dirname(file));
        // Tries that were killed after this point leave theirs. Not for ever, or they would fill the disk.
        for (const old of besides(file, COPY).filter(copied => copied.path !== made).slice(0, 1 - MOST_COPIES)) remove(old.path);
        return { path: made, name: path.basename(made), size: fs.statSync(made).size };
    } catch (error) {
        remove(partial);
        throw error;
    }
}

const markOf = (file, name) => path.join(path.dirname(file), name.replace(/\.copy$/, '.restored'));

function writeMark(mark, content) {
    fs.writeFileSync(`${mark}.new`, JSON.stringify(content), { flush: true });
    fs.renameSync(`${mark}.new`, mark);
    sync(path.dirname(mark));
}

const readMark = mark => (fs.existsSync(mark) ? JSON.parse(fs.readFileSync(mark, 'utf8')) : null);

function unfinished(file) {
    const base = path.basename(file);
    return fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(`${base}.v`) && name.endsWith('.restored'))
        .map(name => path.join(path.dirname(file), name)).find(mark => !readMark(mark).finished);
}

// From here on it only goes forward: a process that is killed is followed by one that does the rest. Until the
// rename at the end the old database is in its place, and after it the copy is.
function finish(file, mark) {
    const { aside } = readMark(mark);
    const ready = `${file}.restoring`;
    if (fs.existsSync(ready)) {
        // The log of one database must never be read into another. There only is one when the old one cannot be read.
        for (const side of SIDES) if (fs.existsSync(file + side)) fs.renameSync(file + side, path.join(path.dirname(file), aside) + side);
        fs.renameSync(ready, file);
        sync(path.dirname(file));
    }
    writeMark(mark, { aside, finished: true });
    return aside;
}

// SQLite deletes the log of a file it does not know, and the log can be all that is left to save.
function looksLikeDatabase(file) {
    const handle = fs.openSync(file, 'r');
    try {
        const start = Buffer.alloc(16);
        fs.readSync(handle, start);
        return start.toString('latin1') === 'SQLite format 3\0';
    } finally {
        fs.closeSync(handle);
    }
}

// What the two know that the other does not, in numbers: the first list for a person to work through.
function compare(file, copy) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        db.prepare('ATTACH ? AS copy').run(copy);
        return [['accounts', 'app_user_id'], ['codes', 'slug'], ['subscriptions', 'id'], ['withdrawals', 'key']].map(([table, key]) => {
            const only = (a, b) => db.prepare(`SELECT count(*) AS n FROM ${a}.${table} WHERE ${key} NOT IN (SELECT ${key} FROM ${b}.${table})`).get().n;
            return `${table} ${only('main', 'copy')}/${only('copy', 'main')}`;
        }).join(', ');
    } finally {
        db.close();
    }
}

// Everything that can be refused is refused before anything is changed.
function begin(file, name, { runsOn, log, now }) {
    const copy = path.join(path.dirname(file), name);
    const { version, stamp, hash } = COPY.exec(name.slice(path.basename(file).length)).groups;
    if (!fs.existsSync(copy)) throw new Error('there is no such copy');
    if (!runsOn.includes(Number(version))) throw new Error(`it is at version ${version}, and this edition runs on ${runsOn.join(' and ')}`);
    if (hashOf(copy) !== hash) throw new Error('the copy is damaged: its content is not what its name says');
    const facts = examineFile(copy);
    if (facts.version !== Number(version)) throw new Error('the copy is damaged: another version than its name says');

    const ready = `${file}.restoring`;
    remove(ready);
    needRoom(file, 2 * fs.statSync(copy).size);
    try {
        fs.copyFileSync(copy, ready);
        if (hashOf(ready) !== hash) throw new Error('the copy could not be copied');
        // Somebody who was logged out since the copy was made, such as a thief, must not be let in again.
        const db = new DatabaseSync(ready);
        try {
            db.exec(`PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; BEGIN; DELETE FROM sessions; DELETE FROM api_tokens; DELETE FROM login_tokens;
                DELETE FROM login_codes; DELETE FROM login_handoffs; COMMIT`);
        } finally {
            db.close();
        }
        examineFile(ready);
        sync(ready);
    } catch (error) {
        remove(ready);
        throw error;
    }

    // Moves the log into the file, so that there is one file to set aside, and shows if another process uses it.
    let readable = false;
    if (fs.existsSync(file) && looksLikeDatabase(file)) {
        const db = new DatabaseSync(file);
        try {
            db.exec('PRAGMA journal_mode = DELETE');
            readable = true;
        } catch (error) {
            if (isBusy(error)) {
                remove(ready);
                throw error;
            }
        } finally {
            db.close();
        }
    }
    let difference = 'the old database cannot be read';
    try {
        if (readable) difference = `only in the old database/only in the copy: ${compare(file, copy)}`;
    } catch (error) {
        difference = `the old database cannot be compared: ${reasonOf(error)}`;
    }
    // The old database gets its second name first, so that nothing after the mark needs more than a rename.
    const mark = markOf(file, name);
    const old = `${file}.aside-${stamp}-${stampOf(now)}`;
    try {
        // Left by one that was killed in this same second.
        if (fs.existsSync(old) && fs.statSync(old).ino === fs.statSync(file).ino) fs.rmSync(old);
        if (fs.existsSync(file)) fs.linkSync(file, old);
        writeMark(mark, { aside: path.basename(old), finished: false });
    } catch (error) {
        if (fs.existsSync(mark)) throw error; // it has begun, and the next start does the rest
        for (const made of [ready, `${mark}.new`]) fs.rmSync(made, { force: true });
        // Never one that holds another database.
        if (error.code !== 'EEXIST') fs.rmSync(old, { force: true });
        throw error;
    }
    const aside = finish(file, mark);
    log(`database: restored from ${name}, version ${version}, ${facts.total} rows. The old one is ${aside}`);
    log(`database: ${difference}`);
}

// Called once, before the service opens the database, and kept by the caller for as long as the process runs: the lock
// tells a restore in another process that this one uses the database. The system lets go of it when the process
// ends, however it ends.
// copy: the name of the one copy to take back, from RESTORE_DATABASE_COPY. It works once: the mark beside it stays.
function claimDatabase(file, { copy = null, runsOn = [], log = () => {}, now = Date.now() } = {}) {
    if (file === ':memory:') return null;
    const base = path.basename(file);
    const lock = new DatabaseSync(`${file}.lock`);
    lock.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    const used = () => Boolean(copy && fs.existsSync(markOf(file, copy)) && readMark(markOf(file, copy)).finished);
    if (copy && !(copy.startsWith(base) && COPY.test(copy.slice(base.length)))) {
        log('database: NOT restored, RESTORE_DATABASE_COPY is not the name of a copy. The database is as it was');
        copy = null;
    }
    let restored = false;
    if (unfinished(file) || (copy && !used())) {
        try {
            lock.exec('BEGIN EXCLUSIVE');
        } catch (error) {
            // Another one may just have done it. If not, stop: waiting for a later start would restore at a time nobody expects.
            if (!isBusy(error) || unfinished(file) || !used()) throw new Error(`database: not restored, another process uses it (${reasonOf(error)}). Stop the service first`);
        }
        try {
            const mark = unfinished(file);
            if (mark) log(`database: finished a restore that was cut off. The old one is ${finish(file, mark)}`);
            if (lock.isTransaction && copy && !used()) begin(file, copy, { runsOn, log, now });
            restored = lock.isTransaction;
        } catch (error) {
            if (isBusy(error)) throw new Error('database: not restored, another process uses it. Stop the service first');
            // The printed codes come first: the service goes on with the database it has.
            if (unfinished(file)) throw error;
            log(`database: NOT restored, ${reasonOf(error)}. The database is as it was`);
        } finally {
            if (lock.isTransaction) lock.exec('COMMIT');
        }
    }
    if (copy && !restored && used()) {
        log(`database: ${copy} has been restored once and is not used again. Remove RESTORE_DATABASE_COPY`);
    }
    lock.exec('BEGIN');
    lock.prepare('SELECT count(*) FROM sqlite_schema').get(); // takes the shared lock
    return lock;
}

// What the start says about the files, so that the name to restore can be read in the log.
function listFiles(file) {
    if (file === ':memory:') return [];
    return [...besides(file, COPY).map(({ name }) => `database: ${name} can be restored until tonight`),
        ...besides(file, ASIDE).map(({ name, stamp }) => `database: ${name} is deleted ${new Date(timeOf(stamp) + ASIDE_KEEP_MS).toISOString().slice(0, 10)}`)];
}

// Takes the accounts out of a database set aside that have been deleted since: the ones the copy had and `db` has not.
function forgetDeleted(aside, copiedAt, db) {
    const kept = new Set(db.prepare('SELECT app_user_id FROM accounts').all().map(account => account.app_user_id));
    const old = new DatabaseSync(aside);
    try {
        old.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON');
        const gone = old.prepare('SELECT id, app_user_id FROM accounts WHERE created_at < ?').all(copiedAt).filter(account => !kept.has(account.app_user_id));
        for (const { id } of gone) old.prepare('DELETE FROM accounts WHERE id = ?').run(id);
        if (gone.length) old.exec('VACUUM');
    } finally {
        old.close();
    }
}

// Every 10 minutes, and with night = true from `compact`, which runs just before the nightly backups. The site promises
// that what is deleted is out of the backups after 30 days, and they are kept for 30 days, so no copy may last
// a night. Returns what a person must look at.
function cleanFiles(db, { now, night = false }) {
    const file = db.location();
    if (!file) return []; // in memory
    const problems = [];
    for (const { path: copy, stamp } of besides(file, COPY)) if (night || now - timeOf(stamp) > COPY_KEEP_MS) remove(copy);
    if (night) {
        for (const left of [`${file}.partial`, !unfinished(file) && `${file}.restoring`]) {
            // Not one that is being made.
            if (left && fs.existsSync(left) && now - fs.statSync(left).mtimeMs > HOUR) remove(left);
        }
    }
    for (const { name, path: aside, stamp, copied } of besides(file, ASIDE)) {
        if (fs.statSync(aside).ino === fs.statSync(file).ino) {
            // A restore was cut off before it began: this is only a second name of the database in use.
            if (night && !unfinished(file)) fs.rmSync(aside);
        } else if (now - timeOf(stamp) > ASIDE_KEEP_MS) {
            remove(aside);
        } else if (night) {
            try {
                forgetDeleted(aside, timeOf(copied), db);
            } catch (error) {
                problems.push(`${name} cannot be cleaned of deleted accounts (${reasonOf(error)}): delete it within 30 days of the first deletion, and the backups that hold it`);
            }
        }
    }
    return problems;
}

module.exports = { claimDatabase, cleanFiles, copyDatabase, examine, listFiles, reasonOf, remove, versionOf };
