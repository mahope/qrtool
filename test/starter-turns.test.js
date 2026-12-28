'use strict';

// Which edition the starter runs, hour after hour, when both can break in every way: starter/index.js and turns.js as they are, on a clock of
// their own (helpers/starter-clock.js). At the end the faults that starter/check.js cannot see are put in, one at a time: each has to be found here.
const assert = require('node:assert/strict');
const test = require('node:test');
const { simulate } = require('./helpers/starter-clock');

const HOUR = 3600;
const WELL = { start: 0.2, lives: Infinity };
const HANGS = { start: 0.1, lives: 0, end: 'hang' };
const DIES = { start: 0.1, lives: 0, end: 'die' };
const slow = start => ({ start, lives: Infinity });
const after = (lives, end) => ({ start: 0.2, lives, end });
const first = (n, one, then) => nth => (nth <= n ? one : then);
// Each of them: what an edition does, or a function of how many times it has been started.
const world = (ofNew, ofBack, more) => ({ edition: (who, nth, now) => { const does = who === 'new' ? ofNew : ofBack; return typeof does === 'function' ? does(nth, now) : does; }, ...more });

async function holds(course, options) {
    const { name, seconds = HOUR, sale = 0, codes = 0, open = Infinity, check = () => {} } = course;
    const got = await simulate(course.world, seconds, options);
    const said = `${name}: sale ${Math.round(100 * got.sale)} %, codes ${Math.round(100 * got.codes)} %, first sale after ${got.firstSale} s, starts ${JSON.stringify(got.counts)}`;
    assert.equal(got.two, 0, `two at once: ${said}`);
    assert.equal(got.killedIn, 0, `Docker kills it: ${said}`);
    assert.ok(got.closed <= 50, `nobody was answered for ${got.closed} s: ${said}`);
    assert.ok(got.sale >= sale, said);
    assert.ok(got.codes >= codes, said);
    assert.ok((got.firstSale ?? Infinity) <= open || open === Infinity, said);
    check(got, said);
    return got;
}

const slowStart = [
    { name: 'both need 9 s, after two deaths each', seconds: 900, world: world(first(2, DIES, slow(9)), first(2, DIES, slow(9))), open: 75, sale: 0.9 },
    { name: 'both need 20 s, after two deaths each', seconds: 900, world: world(first(2, DIES, slow(20)), first(2, DIES, slow(20))), open: 150, sale: 0.8 },
    { name: 'both need 31 s', seconds: 1200, world: world(slow(31), slow(31)), open: 150, sale: 0.85 },
    { name: 'both need 44 s', seconds: 1200, world: world(slow(44), slow(44)), open: 160, sale: 0.85 }
];
const otherTurn = [
    { name: 'the new one hangs once, the way back every minute', world: world(first(1, HANGS, WELL), after(60, 'hang')), sale: 0.97 },
    { name: 'the way back hangs once, the new one every minute', world: world(after(60, 'hang'), first(1, HANGS, WELL)), sale: 0.94 },
    { name: 'the new one hangs once, the way back dies every minute', world: world(first(1, HANGS, WELL), after(60, 'die')), sale: 0.97 },
    { name: 'the way back hangs once, the new one dies every minute', world: world(after(60, 'die'), first(1, HANGS, WELL)), sale: 0.94 },
    { name: 'the new one hangs once, both are well', world: world(first(1, HANGS, WELL), WELL), sale: 0.99, check: ({ counts }, said) => assert.deepEqual(counts, { new: 1, back: 1, codes: 0 }, said) }
];
const leftAlone = [
    ...[[20, 'die', 0.8, 0.95], [60, 'die', 0.88, 0.96], [300, 'die', 0.93, 0.97], [60, 'hang', 0.62, 0.74], [300, 'hang', 0.84, 0.91]].flatMap(([lives, end, sale, codes]) => [
        { name: `the new one never answers, the way back ${end}s every ${lives} s`, seconds: 4 * HOUR, world: world(HANGS, after(lives, end)), sale, codes },
        { name: `the way back never answers, the new one ${end}s every ${lives} s`, seconds: 4 * HOUR, world: world(after(lives, end), HANGS), sale, codes }
    ]),
    { name: 'the new one hangs five times and is then well, the way back hangs every minute', seconds: 2 * HOUR, world: world(first(5, HANGS, WELL), after(60, 'hang')), sale: 0.85, check: ({ last }) => assert.equal(last, 'new') }
];
// What stopped both has gone after so many minutes: then the sale is to open, and not wait for the end of a rest.
const until = (minutes, one) => (nth, now) => (now < minutes * 60 ? one : WELL);
const comesBack = [20, 60].flatMap(minutes => [
    { name: `the new one hangs for ${minutes} minutes, the way back dies at every start`, world: world(until(minutes, HANGS), DIES) },
    { name: `the way back hangs for ${minutes} minutes, the new one dies at every start`, world: world(DIES, until(minutes, HANGS)) }
].map(one => ({ ...one, seconds: 2 * HOUR, open: minutes * 60 + 240, codes: 0.7 })));
// How often the new one is started is what these are about: too few, and a passing fault costs the new edition; too many, and customers wait.
const news = n => ({ counts }, said) => assert.equal(counts.new, n, said);
const chances = [
    { name: 'it says nothing for 12 seconds, once', world: world({ ...WELL, pauses: [300, 12] }, WELL), sale: 0.99, check: ({ counts }, said) => assert.deepEqual(counts, { new: 1, back: 0, codes: 0 }, said) },
    { name: 'it hangs after 20 minutes, and is then well', world: world(first(1, after(1200, 'hang'), WELL), WELL), sale: 0.98, check: ({ last, counts }, said) => assert.deepEqual([last, counts.new, counts.back], ['new', 2, 0], said) },
    { name: 'it hangs every 20 minutes', seconds: 4 * HOUR, world: world(after(1200, 'hang'), WELL), sale: 0.99, check: news(2) },
    { name: 'it dies every 20 minutes', seconds: 4 * HOUR, world: world(after(1200, 'die'), WELL), sale: 0.99, check: news(5) }
];
// What an edition did before it answered, or ran well, is not held against it for ever.
const forgiven = [
    { name: 'both need 25 s, the new one hangs every minute, the way back dies every 12', seconds: 6 * HOUR, world: world({ ...after(60, 'hang'), start: 25 }, { ...after(700, 'die'), start: 25 }), sale: 0.75, codes: 0.86 },
    { name: 'the new one hangs three times and then every 12 minutes, the way back always dies', seconds: 6 * HOUR, world: world(first(3, HANGS, after(700, 'hang')), DIES), sale: 0.92 }
];
const noneRuns = [
    { name: 'neither ever answers', world: world(HANGS, HANGS), codes: 0.72 },
    { name: 'both die at once', world: world(DIES, DIES), codes: 0.98 }
];

test('starter: an edition that needs long to start is let through in the end', async () => { for (const one of slowStart) await holds(one); });
test('starter: when the one that runs breaks again and again, the other one gets its turn', async () => { for (const one of otherTurn) await holds(one); });
test('starter: one that does not answer is left alone while the other one can run', async () => { for (const one of leftAlone) await holds(one); });
test('starter: one that dies at once does not keep out the one that is left alone', async () => { for (const one of comesBack) await holds(one); });
test('starter: one bad moment does not cost the new edition its place, and many do', async () => { for (const one of chances) await holds(one); });
test('starter: an edition that answers again starts from the beginning', async () => { for (const one of forgiven) await holds(one); });
test('starter: the printed codes are open when neither can run', async () => { for (const one of noneRuns) await holds(one); });

test('starter: hours where everything goes wrong at random, and Docker never has a reason to kill it', async () => {
    for (let seed = 1; seed <= 60; seed++) {
        const slowest = 5 + seed % 50;
        const edition = (who, nth, now, random) => {
            const x = random();
            if (x < 0.25) return DIES;
            if (x < 0.5) return HANGS;
            return { start: random() * slowest, lives: random() * [30, 60, 300, 1500][seed % 4], end: random() < 0.5 ? 'die' : 'hang' };
        };
        await holds({ name: `seed ${seed}`, world: { edition, codes: 0.5 } }, { seed });
    }
});

// ---------------------------------------------------------------- a migration, which may take 25 seconds and answers nobody meanwhile

const migrates = (at, takes) => ({ start: at + takes, lives: Infinity, migrates: at });
test('starter: a migration of 25 seconds is not cut off at the first start', async () => {
    const { counts, firstSale } = await holds({ name: 'at the first start', world: world(migrates(3, 25.5), WELL), sale: 0.99 });
    assert.deepEqual(counts, { new: 1, back: 0, codes: 0 });
    assert.ok(firstSale < 30);
});
test('starter: nor at a new try, where an edition otherwise gets 8 or 15 seconds', async () => {
    // Both have died twice. The new one can now migrate, and says so when it begins.
    const got = await holds({ name: 'at a new try', world: world(first(2, DIES, migrates(1, 25.5)), DIES), sale: 0.9, open: 180 });
    assert.equal(got.last, 'new');
    const plain = await simulate(world(first(2, DIES, { ...migrates(1, 25.5), migrates: undefined }), DIES), HOUR);
    assert.ok(plain.starts.filter(({ who }) => who === 'new').length > got.starts.filter(({ who }) => who === 'new').length, 'without the word it is cut off first');
});
test('starter: one that hangs while it migrates is stopped, and the way back takes over in time', async () => {
    const { counts, last } = await holds({ name: 'hangs in it', world: world({ ...HANGS, migrates: 2 }, WELL), sale: 0.98 });
    assert.deepEqual(counts, { new: 1, back: 1, codes: 0 });
    assert.equal(last, 'back');
});

// ---------------------------------------------------------------- a person chooses

test('starter: a person can choose the way back and the new one again, and nobody waits long', async () => {
    const { starts, closed, sale } = await holds({ name: 'chosen', world: world(WELL, WELL, { choices: [[1000, true], [2000, false]] }), sale: 0.99 });
    assert.deepEqual(starts.map(({ who }) => who), ['new', 'back', 'new']);
    assert.ok(starts[1].at - 1000 < 6 && starts[2].at - 2000 < 6);
    assert.ok(closed < 1 && sale > 0.99);
});
test('starter: a person can have the new one tried again when something else has taken over by itself', async () => {
    const asked = 1000;
    for (const [name, ofBack] of [['the way back', WELL], ['only the codes, most of the time', DIES]]) {
        const { starts, last } = await holds({ name, world: world((nth, now) => (now < asked ? DIES : WELL), ofBack, { choices: [[asked, false]] }), seconds: asked + 100 });
        assert.equal(last, 'new', name);
        assert.ok(starts.at(-1).at - asked < 6, name);
    }
    // While it runs there is nothing to do.
    const { counts } = await holds({ name: 'it runs', world: world(WELL, WELL, { choices: [[asked, false]] }), sale: 0.99 });
    assert.deepEqual(counts, { new: 1, back: 0, codes: 0 });
});
test('starter: a choice is not lost when the machine is too slow to say what it is', async () => {
    for (const second of [0, 1000]) {
        const { starts, last } = await holds({ name: 'slow', world: world(WELL, WELL, { choices: [[second, true]], unsure: 3 }), sale: 0.98 });
        assert.equal(last, 'back');
        assert.ok(starts.at(-1).at - second < 45);
    }
});
test('starter: the choice is still there after a restart, and the sale stays open when the way back then breaks', async () => {
    const got = await holds({ name: 'a restart', world: world(WELL, nth => (nth === 1 ? after(700, 'die') : DIES), { choices: [[0, true]] }), sale: 0.97 });
    assert.deepEqual(got.starts.slice(0, 1).map(({ who }) => who), ['back']);
    assert.equal(got.last, 'new');
});

// ---------------------------------------------------------------- the faults

const put = (file, from, to) => ({ [file]: source => source.replace(from, to) });
// Three more can be put in without any course showing it, because something else catches them: the limit Docker sets for a new try (the codes have
// been open for so long before it), the short first look, and that a migration is remembered for the next try (it asks for its time each time).
const FAULTS = [
    ['the way back is not first', put('index.js', 'let edition = BACK;', 'let edition = NEW;'), slowStart.concat(otherTurn)],
    ['the way back never has a turn again', put('turns.js', 'return rests && own.sound ? edition : other;', 'return editions[0];'), otherTurn],
    ['the other one never has a turn', put('turns.js', 'return rests && own.sound ? edition : other;', 'return edition;'), otherTurn],
    ['a new try has no time limit', put('index.js', 'by = Math.min(clock() + limit, seen + QUIET_MS);', 'by = Infinity;'), noneRuns],
    ['the time for a try does not grow', put('turns.js', 'own.step = Math.max(', 'own.step = 0 * Math.max('), slowStart],
    ['whoever does not answer is not left alone', put('turns.js', 'about.get(other).restsUntil > now', 'false'), leftAlone],
    ['one that dies at once keeps the other one out', put('turns.js', 'rests && own.sound ?', 'rests ?'), comesBack],
    ['one silent answer is enough', put('index.js', 'silent >= 3', 'silent >= 1'), chances],
    ['no second chance after a long good time', put('index.js', 'const pardoned = hung &&', 'const pardoned = false && hung &&'), chances],
    ['a second chance every time', put('index.js', '(hungAt === null || now - hungAt > DAY_MS)', 'true'), chances],
    ['it is never forgotten that it did not answer', put('turns.js', 'if (answered) own.misses = 0;', ''), forgiven],
    ['it is never forgotten how long it needed', put('turns.js', 'if (well) own.step = 0;', ''), forgiven],
    ['it may die for ever', put('index.js', '|| deaths.length >= DAILY', ''), chances],
    ['one that broke stays, however often', put('turns.js', 'kept = well && !kept;', 'kept = true;'), otherTurn],
    ['the codes are not open for long enough between two tries', put('index.js', 'pause = Math.max(pause, LONG * PAUSE_MS);', 'pause += 0;'), slowStart]
];
for (const [name, change, courses] of FAULTS) test(`starter: the courses find the fault "${name}"`, async () => {
    const found = [];
    for (const course of courses) await holds(course, { change }).catch(error => { if (error.code !== 'ERR_ASSERTION') throw error; found.push(course.name); });
    assert.notDeepEqual(found, []);
});
