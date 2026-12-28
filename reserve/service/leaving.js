'use strict';

// Another container takes over, and the door of this one (starter/door.js) holds the customers meanwhile. It cannot read the database, so
// it is told where the printed codes go. Whatever goes wrong here, the service still ends.
const net = require('node:net');

const GIVE_UP_MS = 1000;

function tellCodes(db, door, log) {
    return new Promise(resolve => {
        const limit = setTimeout(resolve, GIVE_UP_MS);
        const done = error => {
            if (error) log(`the door has not been told the codes: ${error.code || error.name}`);
            clearTimeout(limit);
            resolve();
        };
        try {
            const codes = db.prepare('SELECT slug, target, state FROM codes').all().map(({ slug, target, state }) => [slug, target, state]);
            const retired = db.prepare('SELECT slug, blocked FROM retired_slugs').all().map(({ slug, blocked }) => [slug, blocked]);
            // It answers when it has them.
            net.connect(door).on('error', done).on('close', () => done()).on('data', () => {}).end(`${JSON.stringify({ v: 1, ask: 'codes', codes, retired })}\n`);
        } catch (error) {
            done(error);
        }
    });
}

module.exports = { tellCodes };
