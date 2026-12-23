'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { FLOWS, mutantsOf } = require('../scripts/mutate-service.js');

test('mutation script: it puts in one fault per match and leaves comments and imports alone', () => {
    const source = [
        "const a = require('a' || 'b');",
        '// a && b',
        'if (a >= 1 && !b) go(); // c || d',
        "    'SELECT id FROM codes WHERE id = ? AND flagged = 0 ORDER BY id DESC'",
        '    await syncStore(id);'
    ].join('\n');

    assert.deepEqual(mutantsOf(source).map(m => [m.line, m.to]), [
        [3, 'if (a >= 1 || !b) go(); // c || d'],
        [3, 'if (a > 1 && !b) go(); // c || d'],
        [3, 'if (!a >= 1 && !b) go(); // c || d'],
        [4, "    'SELECT id FROM codes WHERE id = ? OR flagged = 0 ORDER BY id DESC'"],
        [4, "    'SELECT id FROM codes WHERE id = ? AND flagged = 1 ORDER BY id DESC'"],
        [4, "    'SELECT id FROM codes WHERE id = ? AND flagged = 0 ORDER BY id ASC'"],
        [5, '    ;']
    ]);
});

// A renamed or emptied file would silently drop out of the measurement.
test('mutation script: every file it measures exists and gives faults', () => {
    for (const file of Object.keys(FLOWS)) {
        const source = fs.readFileSync(path.join(__dirname, '..', 'service', file), 'utf8');
        assert.notEqual(mutantsOf(source).length, 0, file);
    }
});
