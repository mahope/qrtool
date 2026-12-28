'use strict';

// Docker kills a container it calls unhealthy, with the way back and the last resort in it. They have to have had their turn before that.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const times = require('../starter/times');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const check = /^HEALTHCHECK (.*?) CMD/m.exec(read('service/Dockerfile.guarded'))[1];
const seconds = name => Number(new RegExp(`--${name}=(\\d+)s`).exec(check)[1]) * 1000;
const retries = Number(/--retries=(\d+)/.exec(check)[1]);
const ROOM_MS = 10 * 1000; // for the last one to start, on a slow machine

test('starter: all three have had their turn before Docker can call the container unhealthy', () => {
    // The soonest: the first check that counts comes right when the start period is over, or right after the last good answer.
    const between = (retries - 1) * seconds('interval');
    assert.ok(times.BACK_MS + ROOM_MS <= seconds('start-period') + between, 'when it hangs at the start');
    assert.ok(times.BACK_MS + ROOM_MS <= between, 'when it hangs later');
    // A process that has answered and then hangs is seen after this long at most, and the way back needs time after it.
    assert.ok(4 * times.POLL_MS <= times.NEW_MS);
    assert.ok(times.BACK_MS - times.NEW_MS >= 15 * 1000);
});

test('starter: while only the codes work, Docker cannot call the container unhealthy either', () => {
    const interval = seconds('interval');
    assert.ok(times.QUIET_MS + ROOM_MS <= (retries - 1) * interval);
    assert.ok(Math.max(...times.TRIES_MS) < times.QUIET_MS);
    assert.ok(times.SEEN_MS > interval + seconds('timeout'), 'a bad check delays the next one');
    assert.ok(45 * times.PAUSE_MS > times.SEEN_MS);
});

test('starter: the build ends by itself', () => assert.match(read('service/Dockerfile.guarded'), /^RUN timeout -s KILL \d+ node starter\/check\.js \|\| exit 1$/m));

test('starter: a migration is not cut off, also not at a new try', () => {
    const longest = /MIGRATION_KILL_MS = (\d+) \* 1000/.exec(read('service/db.js'))[1] * 1000;
    // It ends itself first, so that the reason is in the log.
    assert.ok(times.MIGRATE_MS >= longest + 2000);
    // At the first start there is time left for what comes before the migration.
    assert.ok(times.NEW_MS >= times.MIGRATE_MS + 2000);
    // And Docker waits for it after the codes have been open.
    assert.ok(times.QUIET_MS >= times.MIGRATE_MS + 4 * times.POLL_MS);
});

test('starter: one that does not answer gets longer, and is left alone longer, each time', () => {
    for (const all of [times.TRIES_MS, times.RESTS_MS]) assert.deepEqual(all, [...new Set(all)].sort((a, b) => a - b));
    assert.equal(times.RESTS_MS[0], 0);
    // The sale is closed while it is tried, at most this part of the time in the end.
    assert.ok(Math.max(...times.TRIES_MS) / Math.max(...times.RESTS_MS) < 0.02);
});

test('starter: it ends before Docker kills it', () => assert.ok(times.STOP_MS < 10 * 1000));

test('handover: a customer who waits hears before the app and Stripe give up, and a container that is promised the database has time for it', () => {
    const door = read('starter/door.js');
    const names = /const \[(.*)\] = \[(.*)\]\.map\(ms => ms \* SCALE\);/.exec(door);
    const ms = Object.fromEntries(names[1].split(', ').map((name, i) => [name, Number(names[2].split(', ')[i].replace('_', ''))]));
    assert.ok(ms.HOLD_MS <= 10_000); // the app waits 15 seconds, and Stripe 10 for a customer who has paid
    assert.ok(ms.FINISH_MS < times.STOP_MS);
    // The old one may use all of STOP_MS to end, and then the new edition opens the database.
    assert.ok(times.GIVEN_MS >= times.STOP_MS + 8000);
    // And Docker has not called the new one unhealthy by then, nor when a migration comes on top.
    assert.ok(times.GIVEN_MS + times.MIGRATE_MS < seconds('start-period') + (retries - 1) * seconds('interval'));
    assert.ok(ms.OLD_MS > times.GIVEN_MS + times.MIGRATE_MS);
});
