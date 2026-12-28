'use strict';

// How long the starter waits. Docker calls the container unhealthy, and Swarm then kills it with everything in it, so all three have to
// have had their turn before that. test/starter-times.test.js holds these against HEALTHCHECK in service/Dockerfile.guarded.
module.exports = {
    // From when the customers last had an answer: until then the new edition may try, then the way back, and then only the codes are left.
    // The first is longer than a migration may take (MIGRATION_KILL_MS in service/db.js).
    NEW_MS: 30 * 1000,
    BACK_MS: 48 * 1000,
    POLL_MS: 5 * 1000, // three silent answers in a row, of at most this long, is a process that hangs
    // For an edition that is tried again after both were given up: one that only starts slowly is to get through in the end. Nobody is
    // answered meanwhile, so a scan can wait this long.
    TRIES_MS: [8 * 1000, 15 * 1000, 30 * 1000, 45 * 1000],
    // Docker kills after three bad checks in a row, 60 seconds apart at the least. Nobody may be without an answer for this long, counted
    // from when a check must have gone well: every stretch of SEEN_MS with answers has one in it.
    QUIET_MS: 50 * 1000,
    SEEN_MS: 36 * 1000,
    LIVED_MS: 10 * 60 * 1000, // two deaths within this, and the way back runs instead
    DAY_MS: 24 * 60 * 60 * 1000, // or five within this
    STOP_MS: 9 * 1000, // Docker kills everything after 10
    PAUSE_MS: 1000 // times 5, 10, 20, 30 or 45, between the tries
};
