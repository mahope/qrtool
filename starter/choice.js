'use strict';

// A person can choose the way back without a deployment, see choose.js. The choice is a file beside the database, so that it holds when the
// container is started again, and it names the new edition it is about, so that it ends by itself when another one is deployed.
// When the new one is chosen the file says so and is not only gone: the starter has to see that somebody asked, also when the way back runs
// without having been chosen.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const fileOf = database => `${database}.way-back`;

// What is in the folder of an edition, as one short name.
function nameOf(dir) {
    const hash = crypto.createHash('sha256');
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(one => one.isFile()).map(one => path.relative(dir, path.join(one.parentPath, one.name))).sort();
    for (const name of files) hash.update(`${name}\0${crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex')}\n`);
    return hash.digest('hex').slice(0, 16);
}

// Whole or not at all, also when the disk is full.
function write(database, text) {
    const made = `${fileOf(database)}.new`;
    fs.writeFileSync(made, `${text}\n`, { flush: true });
    fs.renameSync(made, fileOf(database));
}

function isChosen(database, dir) {
    try {
        return fs.readFileSync(fileOf(database), 'utf8').trim() === nameOf(dir);
    } catch {
        return false;
    }
}

module.exports = { fileOf, isChosen, nameOf, write };
