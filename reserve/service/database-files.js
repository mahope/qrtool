'use strict';

// The files beside the database: the copy made before a migration, taking such a copy back, and when
// each of them is deleted. docs/dynamic-codes.md, "Migrations and the way back", has the whole story.
//
//   qrtool.db.v8-20261227T120000Z-<hash>.copy      made just before the database left version 8
//   qrtool.db.v8-20261227T120000Z-<hash>.begun     that copy is being taken back, and the next start does the rest
//   qrtool.db.v8-20261227T120000Z-<hash>.restored  it has been taken back, once
//   qrtool.db.aside-20261227T130000Z               the database that was in use until then
//   qrtool.db.refused                              values of RESTORE_DATABASE_COPY that are not tried again
//   qrtool.db.lock                                 always empty; who uses the database is seen by its lock
//
// Nothing here logs what is in the database: only names of files, sizes, versions and numbers.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const HOUR = 60 * 60 * 1000;
// How far ahead the time in RESTORE_DATABASE_COPY may be. It ends the matter when a refusal cannot be written down.
const AHEAD_MS = 2 * HOUR;
const MOST_COPIES = 3;
// Nobody needs longer to make one: a migration is stopped after 25 seconds and a rehearsal after 60.
const MAKING_MS = 5 * 60 * 1000;
const SPARE_BYTES = 16 * 1024 * 1024;
const BUSY_MS = 5000;
const SIDES = ['-wal', '-shm', '-journal'];

const stampOf = ms => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
const timeOf = stamp => Date.parse(stamp.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z'));
const COPY = /^\.v(?<version>\d+)-(?<stamp>\d{8}T\d{6}Z)-(?<hash>[0-9a-f]{16})\.copy$/;
const ASIDE = /^\.aside-(?<stamp>\d{8}T\d{6}Z)$/;

// The night a time belongs to: a new one begins at 02:30 in Copenhagen. The service cleans up every 10 minutes, so
// that is done before `compact` at 03:20 and the backup at 03:35.
const COPENHAGEN = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen', dateStyle: 'short', timeStyle: 'medium' });
const localOf = ms => Date.parse(`${COPENHAGEN.format(ms).replace(' ', 'T')}Z`);
// No copy is made and nothing is restored then: it would be in the backup of the volume, which is kept for 30 days. It
// has room for 03:35 in UTC too, which is 04:35 or 05:35 in Copenhagen.
const isNight = ms => [2, 3, 4, 5].includes(new Date(localOf(ms)).getUTCHours());
const NIGHT = 'between 02:00 and 06:00 in Copenhagen, when the backups are taken';
const nightOf = ms => Math.floor((localOf(ms) - 2.5 * HOUR) / (24 * HOUR));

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

// The copy, and a migration that rewrites everything. extra: what the caller needs beside that.
const needRoomToMigrate = (file, extra = 0) => needRoom(file, 3 * fs.statSync(file).size + extra);

// Added to the version in the file by editions with one-writer.js. An older one refuses a version above its own when it
// starts, so none can start again, whatever Dokploy is set to. Nothing in the database is changed: 1008 is version 8.
const MARK = 1000;
const written = db => db.prepare('PRAGMA user_version').get().user_version;
const isMarked = db => written(db) > MARK;
const versionOf = db => written(db) - (isMarked(db) ? MARK : 0);
const setVersion = (db, version, marked = isMarked(db)) => db.exec(`PRAGMA user_version = ${version + (marked ? MARK : 0)}`);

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
    needRoomToMigrate(file);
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

const markOf = (file, name, end) => path.join(path.dirname(file), name.replace(/\.copy$/, end));

function unfinished(file) {
    const base = path.basename(file);
    const name = fs.readdirSync(path.dirname(file)).find(one => one.startsWith(`${base}.v`) && one.endsWith('.begun'));
    return name && path.join(path.dirname(file), name);
}

// From here on it only goes forward: a process that is killed is followed by one that does the rest. Until the
// rename of the copy the old database is in its place, and after it the copy is. Only renames, which a full disk allows.
function finish(file, begun) {
    const aside = fs.readFileSync(begun, 'utf8');
    const ready = `${file}.restoring`;
    if (fs.existsSync(ready)) {
        // The log of one database must never be read into another. There only is one when the old one cannot be read.
        for (const side of SIDES) if (fs.existsSync(file + side)) fs.renameSync(file + side, path.join(path.dirname(file), aside) + side);
        fs.renameSync(ready, file);
        sync(path.dirname(file));
    }
    fs.renameSync(begun, begun.replace(/\.begun$/, '.restored'));
    try {
        sync(path.dirname(file));
    } catch { /* it is done, and if the name is lost in a power failure, the next start only gives it again */ }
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
    const { version, hash } = COPY.exec(name.slice(path.basename(file).length)).groups;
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
    // The old database gets its second name first, so that nothing after `.begun` needs more than a rename.
    const begun = markOf(file, name, '.begun');
    const old = `${file}.aside-${stampOf(now)}`;
    try {
        // Left by one that was killed in this same second.
        if (fs.existsSync(old) && fs.statSync(old).ino === fs.statSync(file).ino) fs.rmSync(old);
        if (fs.existsSync(file)) fs.linkSync(file, old);
        fs.writeFileSync(`${begun}.new`, path.basename(old), { flush: true });
        fs.renameSync(`${begun}.new`, begun);
        sync(path.dirname(file));
    } catch (error) {
        if (fs.existsSync(begun)) throw error; // it has begun, and the next start does the rest
        for (const made of [ready, `${begun}.new`]) fs.rmSync(made, { force: true });
        // Never one that holds another database.
        if (error.code !== 'EEXIST') fs.rmSync(old, { force: true });
        throw error;
    }
    const aside = finish(file, begun);
    log(`database: restored from ${name}, version ${version}, ${facts.total} rows. The old one is ${aside}`);
    log(`database: ${difference}`);
}

// RESTORE_DATABASE_COPY is <name of the copy>@<until when it may be tried>, such as ….copy@2026-12-27T14:30Z.
function readRestore(file, value) {
    const base = path.basename(file);
    const [, copy, time] = /^(.*)@(\d{4}-\d\d-\d\dT\d\d:\d\dZ)$/.exec(value) ?? [];
    const until = Date.parse(time);
    return copy?.startsWith(base) && COPY.test(copy.slice(base.length)) && until ? { copy, time, until } : {};
}

// A refusal is final for this value: a restart in the afternoon must not put this morning's copy back. Another try takes
// a new time, set by a person. A process that was killed has refused nothing, so the next start tries again until the time.
const refusedOf = file => (fs.existsSync(`${file}.refused`) ? fs.readFileSync(`${file}.refused`, 'utf8').split('\n') : []);

// Called once, before the service opens the database, and kept by the caller for as long as the process runs: the lock
// tells a restore in another process that this one uses the database. The system lets go of it when the process
// ends, however it ends.
// restore: the value of RESTORE_DATABASE_COPY. A copy is taken back once: the mark beside it stays.
function claimDatabase(file, { restore = null, runsOn = [], log = () => {}, now = Date.now() } = {}) {
    if (file === ':memory:') return null;
    const lock = new DatabaseSync(`${file}.lock`);
    lock.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    const { copy, time, until } = restore ? readRestore(file, restore) : {};
    const used = () => Boolean(copy && fs.existsSync(markOf(file, copy, '.restored')));
    const REMOVE = 'Remove RESTORE_DATABASE_COPY';
    const DONE = `database: ${copy} has been restored once and is not used again. ${REMOVE}`;
    const refuse = why => {
        log(`database: NOT restored, ${why}. The database is as it was. This is not tried again: for a new try, set a new time. ${REMOVE}`);
        try {
            fs.appendFileSync(`${file}.refused`, `${restore}\n`, { flush: true });
        } catch (error) {
            log(`database: that was not remembered (${reasonOf(error)}), so a restart tries again until ${time}. ${REMOVE} now`);
        }
    };
    let wanted = false;
    if (restore && !copy) log(`database: NOT restored, RESTORE_DATABASE_COPY is not the name of a copy and a time, <copy>@2026-12-27T14:30Z. ${REMOVE}`);
    else if (used()) log(DONE);
    else if (copy && refusedOf(file).includes(restore)) log(`database: NOT restored, this value was refused before and is not tried again. ${REMOVE}`);
    else if (copy && until <= now) log(`database: NOT restored, the time in RESTORE_DATABASE_COPY has passed. ${REMOVE}`);
    else if (copy && until > now + AHEAD_MS) refuse('the time in RESTORE_DATABASE_COPY is more than 2 hours ahead');
    else if (copy && isNight(now)) refuse(`nothing is restored ${NIGHT}`);
    else wanted = Boolean(copy);
    if (unfinished(file) || wanted) {
        // This start stops. The system starts the service again, so the restore happens as soon as the other process is
        // gone, which is what a person who has just set the variable wants. After the time it no longer does.
        const inUse = error => new Error(`database: not restored yet, another process uses it (${reasonOf(error)}). The next start tries again${wanted ? ` until ${time}` : ''}`);
        try {
            lock.exec('BEGIN EXCLUSIVE');
        } catch (error) {
            if (!isBusy(error) || unfinished(file) || !used()) throw inUse(error); // or another one has just done it
        }
        try {
            const begun = unfinished(file);
            if (begun) log(`database: finished a restore that was cut off. The old one is ${finish(file, begun)}`);
            if (wanted && used()) log(DONE);
            else if (wanted) begin(file, copy, { runsOn, log, now });
        } catch (error) {
            if (isBusy(error)) throw inUse(error);
            // The printed codes come first: the service goes on with the database it has.
            if (unfinished(file)) throw error;
            refuse(reasonOf(error));
        } finally {
            if (lock.isTransaction) lock.exec('COMMIT');
        }
    }
    lock.exec('BEGIN');
    lock.prepare('SELECT count(*) FROM sqlite_schema').get(); // takes the shared lock
    return lock;
}

// What the start says about the files, so that the name to restore can be read in the log.
function listFiles(file, runsOn) {
    if (file === ':memory:') return [];
    return [...besides(file, COPY).map(({ name, version }) => `database: ${name} can be restored ${runsOn.includes(Number(version))
        ? 'by this edition, until 02:30 tonight' : `until 02:30 tonight, but not by this edition: only by one that runs on version ${version}`}`),
    ...besides(file, ASIDE).map(({ name }) => `database: ${name} is deleted at 02:30 tonight`)];
}

// The copy a rehearsal is using now. The clock of the server can jump, and the copy then looks old.
const rehearsed = new Set();

// Every 10 minutes, and with night = true from `compact`. The site promises that what is deleted is out of the backups
// after 30 days, and they are kept for 30 days, so neither a copy nor a database set aside may be there when the volume
// is backed up at night. Either way is enough: this does not depend on `compact`, nor `compact` on the service.
function cleanFiles(db, { now, night = false }) {
    const file = db.location();
    if (!file || unfinished(file)) return; // in memory, or a restore needs them
    const old = ms => night || nightOf(ms) < nightOf(now);
    for (const { path: one, stamp } of [...besides(file, COPY), ...besides(file, ASIDE)]) if (old(timeOf(stamp))) remove(one);
    // What a killed process left, but not what is being made.
    const base = path.basename(file);
    for (const name of fs.readdirSync(path.dirname(file)).filter(one => ['.partial', '.restoring', '.trial'].some(part => one.startsWith(base + part)))) {
        if (rehearsed.has(file) && name.startsWith(`${base}.trial`)) continue;
        const left = path.join(path.dirname(file), name);
        const { mtimeMs } = fs.statSync(left, { throwIfNoEntry: false }) ?? {};
        if (mtimeMs && old(mtimeMs) && now - mtimeMs > MAKING_MS) fs.rmSync(left, { force: true });
    }
}

module.exports = { NIGHT, claimDatabase, cleanFiles, copyDatabase, examine, isNight, isMarked, listFiles, needRoomToMigrate, reasonOf, rehearsed, remove, setVersion, versionOf };
