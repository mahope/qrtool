'use strict';

// Nothing is migrated or restored at night (isNight in service/database-files.js), so tests that run then act as if it
// were five hours later. TEST_START sets another time to begin at. Loaded with -r, or by require, in every process.
const { isNight } = require('../../service/database-files');

const real = Date.now;
const start = process.env.TEST_START ? Date.parse(process.env.TEST_START) : real() + (isNight(real()) ? 5 * 3600e3 : 0);
const ahead = start - real();
if (!Date.now.moved) {
    Date.now = () => real() + ahead;
    Date.now.moved = true;
}
