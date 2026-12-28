'use strict';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const LONGEST_PAUSE = 6 * HOUR;
const OVERDUE_MS = 24 * HOUR;
const PER_ROUND = 50;
const RIGHT = 'customer_information:customers:read_write';

// Deleting an account also deletes the customer at RevenueCat. The account goes first and
// waits for nobody: only its random app user id is kept, until RevenueCat says the
// customer is gone. This does not cancel anything in a store. store is the RevenueCat
// client, or null when purchases in the app are switched off, and then nothing happens here.
function createStoreDeletions({ db, config, store, log, now }) {
    const due = db.prepare('SELECT * FROM store_deletions WHERE next_at <= ? ORDER BY next_at LIMIT ?');
    const keep = db.prepare(`INSERT OR IGNORE INTO store_deletions (app_user_id, created_at, next_at)
        SELECT app_user_id, ?2, ?2 FROM accounts WHERE id = ?1 AND app_used = 1 AND app_user_id IS NOT ?3`);
    const oldest = db.prepare('SELECT min(created_at) AS at FROM store_deletions');
    let refused = false; // the key's fault, so waiting does not help

    // Call it in the transaction that deletes the account, before that. RevenueCat cannot
    // know an account that never used the app. The reviewers' account is no person's, and it gets
    // the same id at the next login, so a late deletion would take away its purchase.
    function add(accountId) {
        if (store) keep.run(accountId, now(), config.review?.appUserId ?? null);
    }

    // RevenueCat deletes later than it answers, so the customer is only gone when it is
    // not found. Until then it is asked again, with a longer pause each time.
    async function maintain() {
        if (!store?.canDelete) return;
        let failures = 0;
        for (const row of due.all(now(), PER_ROUND)) {
            try {
                const gone = await store.deleteCustomer(row.app_user_id);
                refused = false;
                failures = 0;
                if (gone) {
                    db.prepare('DELETE FROM store_deletions WHERE app_user_id = ?').run(row.app_user_id);
                    continue;
                }
            } catch (error) {
                refused = error.status === 401 || error.status === 403;
                log(`customer of a deleted account not deleted, tried again later: ${error.message}${refused ? ` (REVENUECAT_DELETE_KEY needs ${RIGHT})` : ''}`);
                failures++;
            }
            db.prepare('UPDATE store_deletions SET attempts = attempts + 1, next_at = ? WHERE app_user_id = ?')
                .run(now() + Math.min(5 * MINUTE * 2 ** row.attempts, LONGEST_PAUSE), row.app_user_id);
            if (refused || failures === 3) return; // the others would fail too
        }
    }

    // What a monitor outside the service needs to hear, or null.
    function problem() {
        const { at } = oldest.get();
        if (!store || at === null) return null;
        if (!store.canDelete) return 'REVENUECAT_DELETE_KEY is not set';
        if (refused) return 'REVENUECAT_DELETE_KEY was refused';
        return now() - at > OVERDUE_MS ? 'waiting for over a day' : null;
    }

    return { add, maintain, problem };
}

module.exports = { createStoreDeletions };
