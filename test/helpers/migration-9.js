'use strict';

// Migration 9 as it is in the next edition (service/db.js there), so that the tests can run this one on its database.
module.exports = `
-- Which addresses a code got its warnings for: the warning can outlive a change of address, and an
-- address can come back after a release. The trigger holds for everybody who sets a warning.
-- Can run twice, like the one above.
CREATE TABLE IF NOT EXISTS warnings (
    code_id INTEGER NOT NULL REFERENCES codes(id) ON DELETE CASCADE,
    target TEXT NOT NULL,
    state_by TEXT NOT NULL,
    state_reason TEXT,
    PRIMARY KEY (code_id, target)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS warning_given AFTER UPDATE OF state, state_by, state_reason ON codes WHEN NEW.state = 'flagged'
BEGIN
    INSERT OR REPLACE INTO warnings (code_id, target, state_by, state_reason) VALUES (NEW.id, NEW.target, NEW.state_by, NEW.state_reason);
END;
INSERT INTO warnings (code_id, target, state_by, state_reason) SELECT id, target, state_by, state_reason FROM codes
    WHERE state = 'flagged' AND state_by IS NOT NULL AND id NOT IN (SELECT code_id FROM warnings);
`;
