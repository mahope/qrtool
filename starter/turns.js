'use strict';

// Which edition is tried next when both have been given up, and for how long. Decides only: no process, no file and no clock of its own, so
// that test/starter-turns.test.js can play hours of it in a second. index.js does what it says.
//
// Four things have to be true at once:
//   - one that ran well for long is tried once more, and otherwise it is the turn of the other one: what stopped that one may have gone
//   - one that needs long to start gets longer each time, or it would never be let through
//   - that is counted for each of them: one that is quick does not have to wait for the slow one
//   - one that does not answer is left alone for a while, as long as the other one can run: each try closes the sale and the printed codes
function createTurns({ editions, triesMs, restsMs, livedMs }) {
    const about = new Map(editions.map(edition => [edition, { step: 0, misses: 0, restsUntil: 0, needsMs: 0, sound: false }]));
    const otherOf = edition => editions.find(one => one !== edition);
    let kept = false; // it was tried once more after it broke

    // It had this long, and did not answer.
    function missed(edition, givenMs, now) {
        const own = about.get(edition);
        own.misses += 1;
        own.restsUntil = now + restsMs[Math.min(own.misses, restsMs.length) - 1];
        // A little more than it had, or a few milliseconds on the clock would give it the same again.
        const longer = triesMs.findIndex(ms => ms > givenMs * 1.1);
        own.step = Math.max(own.step, longer < 0 ? triesMs.length - 1 : longer);
    }

    // The edition whose turn it is after this one has ended.
    function after(edition, { answered, hung, livedMs: lived }, givenMs, now) {
        const own = about.get(edition);
        const well = lived > livedMs;
        own.sound = answered;
        if (answered) own.misses = 0;
        if (well) own.step = 0;
        if (hung && !answered) missed(edition, givenMs, now);
        // Nobody is moved while the one that runs is well.
        kept = well && !kept;
        if (kept) return edition;
        // The other one is only left alone while this one can run. One that dies without ever answering would keep it out for up to an hour.
        const other = otherOf(edition);
        const rests = about.get(other).misses > 0 && about.get(other).restsUntil > now;
        return rests && own.sound ? edition : other;
    }

    // Whether it answered the last time it ran.
    const isSound = edition => about.get(edition).sound;
    function limitMs(edition) {
        const { sound, step, misses, needsMs } = about.get(edition);
        const other = about.get(otherOf(edition));
        let use = step;
        // It may have been that once: a short look first, while the other one can run.
        if (misses === 1 && other.sound) use = 0;
        // When neither answers it is more likely the machine that is slow, and what one has needed the other one needs too.
        else if (!sound && !other.sound) use = Math.max(step, other.step);
        return Math.max(triesMs[use], needsMs);
    }

    return { after, isSound, limitMs, missed, needs: (edition, ms) => { about.get(edition).needsMs = ms; } };
}

module.exports = { createTurns };
