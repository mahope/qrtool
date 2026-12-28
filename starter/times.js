'use strict';

// How long the starter waits, in one place, because the numbers depend on each other, on the health check in service/Dockerfile.guarded and
// on how long a migration may take. test/starter-times.test.js holds them together.
//
// Docker calls the container unhealthy after three failed checks in a row, 30 seconds apart, and Swarm then kills all of it. So when an
// edition hangs, the others have to have had their turn before that.
const S = 1000;
const MIN = 60 * S;

module.exports = {
    NEW_MS: 30 * S, // since somebody last answered: then the new edition is given up. A migration may take 25 seconds
    BACK_MS: 48 * S, // and then the way back too, so that the last resort can open the printed codes
    POLL_MS: 5 * S, // between two looks at the one that runs, and how long an answer may take. Three silent ones in a row and it is stopped
    // When both have been given up they are tried again, longer each time one hangs until its time is over. The printed codes are closed
    // while an edition is tried, so not longer than this.
    TRIES_MS: [8 * S, 15 * S, 30 * S, 45 * S],
    // One that has not answered in its last tries is left alone for this long, while the other one can run: none after the first, and so on.
    RESTS_MS: [0, MIN, 2 * MIN, 5 * MIN, 15 * MIN, 60 * MIN],
    MIGRATE_MS: 28 * S, // from when an edition says that it migrates the database. It ends itself after 25 seconds
    QUIET_MS: 50 * S, // the longest nobody may answer, from when Docker must last have had an answer
    SEEN_MS: 36 * S, // answering for so long means that Docker has asked and been told ok
    LIVED_MS: 10 * MIN, // one that ran for so long was well
    DAY_MS: 24 * 60 * MIN,
    STOP_MS: 9 * S, // Docker kills everything after 10
    PAUSE_MS: S // the printed codes are open for 5 of these before the editions are tried again, and for longer when that fails
};
