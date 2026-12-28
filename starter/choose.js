#!/usr/bin/env node
'use strict';

// Run inside the container, when the new edition runs but does not do what it should, and a deployment would take too long:
//   node starter/choose.js way-back    the way back takes over within seconds, and stays until another edition is deployed
//   node starter/choose.js new         the new edition takes over again
//   node starter/choose.js             which of them is chosen
// Requests under way are finished first, as when the container is stopped. Meanwhile the others wait. /health/withdrawals answers 503 for as long as the way back is chosen.
const fs = require('node:fs');
const path = require('node:path');
const { fileOf, isChosen, nameOf } = require('./choice');

const NEW = process.env.EDITION_NEW || path.join(__dirname, '../service');
const BACK = process.env.EDITION_BACK || path.join(__dirname, '../reserve/service');

function main(what) {
    const database = process.env.DATABASE_PATH;
    if (!database) throw new Error('DATABASE_PATH is not set');
    if (what === undefined) return isChosen(database, NEW) ? 'the way back is chosen' : 'the new edition is chosen';
    if (what === 'new') {
        fs.rmSync(fileOf(database), { force: true });
        return 'The new edition is chosen. It takes over within seconds, see the log';
    }
    if (what !== 'way-back') throw new Error('Use choose.js way-back, choose.js new, or choose.js alone to see which');
    try {
        require(path.join(BACK, 'config')).loadConfig(process.env);
    } catch (error) {
        throw new Error(`Nothing is changed: the way back cannot read the variables (${error.message})`, { cause: error });
    }
    const made = `${fileOf(database)}.new`;
    fs.writeFileSync(made, `${nameOf(NEW)}\n`, { flush: true });
    fs.renameSync(made, fileOf(database));
    return 'The way back is chosen. It takes over within seconds, see the log, and stays until another edition is deployed';
}

try {
    console.log(main(process.argv[2]));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
