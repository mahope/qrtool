'use strict';

// node probe.js config <folder of an edition>, node probe.js chosen <folder of the new edition>, or node probe.js free. Ends with 0 for yes and 3 for no. A process of its own, because the
// lock would be gone if the starter itself opened and closed the database.
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { isChosen } = require('./choice');

const [, , what, edition] = process.argv;
const file = process.env.DATABASE_PATH;

// As lockOut and take in one-writer.js. Not borrowed from an edition: one that cannot be loaded would look like a database in use.
function isFree() {
    const lock = new DatabaseSync(`${file}.writer`);
    lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE; ROLLBACK');
}

if (what === 'config') {
    try { require(path.join(edition, 'config')).loadConfig(process.env); } catch (error) { console.error(error.message); process.exit(3); }
    process.exit(0);
}
// Whether a person has chosen the way back instead of this one.
if (what === 'chosen') process.exit(isChosen(file, edition) ? 0 : 3);
try {
    isFree();
} catch (error) {
    // Only somebody else's lock means no. With a full disk or a broken file nobody else is there to go on.
    process.exit([5, 6].includes(error.errcode & 255) ? 3 : 0);
}
process.exit(0);
