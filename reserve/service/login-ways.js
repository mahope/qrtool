'use strict';

const crypto = require('node:crypto');

// Which of a password, Google and Apple is switched on, and for whom. They are for everybody or, in the closed
// test, for one account (LOGIN_TEST_ACCOUNT and LOGIN_TEST_EMAIL_SHA256). config.js sees to that it is never both.
// The account is looked up every time, so a login that began before the test was closed does not end well after it.
function createLoginWays({ db, config, identities, isFree }) {
    const { loginTest: test } = config;
    const byId = db.prepare('SELECT id, email FROM accounts WHERE id = ?');
    const googleOf = db.prepare("SELECT subject FROM identities WHERE provider = 'google' AND account_id = ?");

    // Why the test is closed, or null. The number alone is not the account: SQLite uses it again when the newest account
    // is deleted, and the next owner could be given free access too. The address is what tells them apart.
    function whyClosed(account) {
        if (!account) return 'no such account';
        if (!crypto.timingSafeEqual(crypto.hash('sha256', account.email, 'buffer'), test.emailHash)) return 'not the original account';
        return isFree(account.id) ? null : 'no free access';
    }
    function tester() {
        const account = test && byId.get(test.account);
        return account && !whyClosed(account) ? account : null;
    }

    // Whether the way is there at all. In the test that is the same for everybody who asks, or it would tell who the tester is.
    function on(way) {
        if (!test) return way === 'password' ? config.passwordLogin : identities.on(way);
        return (way === 'password' || (way === 'google' && Boolean(test.google))) && Boolean(tester());
    }

    // Whether this account may get in that way, or have it added.
    const allows = (way, accountId) => on(way) && (!test || tester().id === accountId);

    // Whether a password can be chosen by whoever asks. In the test only by the tester, logged in: nothing is done for an
    // address alone, not even the tester's, so there is nothing a stranger could see, count or measure.
    const mayChoose = (account, email) => on('password') && (!test || (account?.id === tester().id && account.email === email));

    // Whether a person Google or Apple has named may go on. In the test only the one whose id is on the tester's account,
    // or whose verified address is the account's when no Google is on it yet.
    function admits(identity) {
        if (!on(identity.provider)) return false;
        if (!test) return true;
        const { id, email } = tester();
        const owner = identities.find(identity);
        if (identity.trust === 'none' || (owner && owner.id !== id)) return false;
        return Boolean(owner) || (identity.email === email && !googleOf.get(id));
    }

    // For the log when the service starts.
    const note = () => (tester() ? `the closed login test is open for 1 account: password${test.google ? ', Google' : ''}. Everybody else logs in as before`
        : `the closed login test is closed: ${whyClosed(byId.get(test.account))}`);

    return { admits, allows, mayChoose, note, on };
}

module.exports = { createLoginWays };
