'use strict';

// Nothing is migrated or restored at night (isNight in service/database-files.js), so tests that run then act as if it
// were five hours later. TEST_START sets another time to begin at. Loaded with -r, or by require, in every process.
// The times of files move along, as they do with a real clock. Without that a file made this moment looked five hours old,
// and between 02:00 and 02:30 the service took the copy of its own rehearsal for one a killed process had left.
const fs = require('node:fs');
const { isNight } = require('../../service/database-files');

const real = Date.now;
const start = process.env.TEST_START ? Date.parse(process.env.TEST_START) : real() + (isNight(real()) ? 5 * 3600e3 : 0);
const ahead = start - real();
if (!Date.now.moved) {
    Date.now = () => real() + ahead;
    Date.now.moved = true;
    const { statSync, utimesSync } = fs;
    fs.statSync = (...args) => {
        const stats = statSync(...args);
        if (typeof stats?.mtimeMs === 'number') for (const time of ['atimeMs', 'mtimeMs', 'ctimeMs', 'birthtimeMs']) stats[time] += ahead;
        return stats;
    };
    // In seconds, as the tests give them.
    fs.utimesSync = (file, atime, mtime) => utimesSync(file, atime - ahead / 1000, mtime - ahead / 1000);
}
