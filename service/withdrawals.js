'use strict';

const mails = require('./mails');
const { parseEmail } = require('./logins');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_MS = 365 * DAY;
const RETRY_MS = 7 * DAY; // how long a mail that failed is tried again
const KEY = /^[0-9a-f-]{36}$/;

// The withdrawal function that section 20 a of the Danish Consumer Contracts Act requires
// of anyone who sells to consumers online (docs/dynamic-codes.md). It takes the statement,
// answers with a receipt and tells the operator. It never cancels or refunds anything, and
// it never says whether an address is a customer's: the page is open to everybody.
function createWithdrawals({ db, config, send, log, now }) {
    const byKey = db.prepare('SELECT * FROM withdrawals WHERE key = ?');
    const customer = db.prepare('SELECT stripe_customer_id FROM accounts WHERE email = ?');

    // { values } or { error, field }. The name goes into a mail to an address nobody has
    // proved is theirs, so it cannot hold a link.
    function read(data) {
        const name = String(data.name || '').replace(/[\p{C}\s]+/gu, ' ').trim().replace(/\.(?=\S)/g, '. ');
        if (!name || name.length > 100 || /[<>@/\\:]/.test(name)) return { error: 'withdrawNameInvalid', field: 'name' };
        const email = parseEmail(data.email);
        if (!email) return { error: 'emailInvalid', field: 'email' };
        const receiptTo = String(data.receipt || '').trim() ? parseEmail(data.receipt) : email;
        if (!receiptTo) return { error: 'emailInvalid', field: 'receipt' };
        return { values: { name, email, receiptTo } };
    }

    async function trySend(row, column, to, mail) {
        try {
            await send(to, mail);
            db.prepare(`UPDATE withdrawals SET ${column} = 1 WHERE id = ?`).run(row.id);
        } catch (error) {
            log(`withdrawal ${row.id}: mail not sent, tried again within 10 minutes: ${error.message}`);
        }
    }

    async function deliver(row) {
        await Promise.all([
            row.receipt_sent || trySend(row, 'receipt_sent', row.receipt_to, mails.withdrawalReceipt({ lang: row.lang, withdrawal: row, config })),
            row.notice_sent || trySend(row, 'notice_sent', config.mail.abuse,
                mails.withdrawalNotice({ withdrawal: row, customer: customer.get(row.email)?.stripe_customer_id, config }))
        ]);
    }

    // The key comes from the confirmation page, so pressing the button twice is one withdrawal.
    async function submit({ name, email, receiptTo }, lang, key) {
        const { changes } = db.prepare('INSERT OR IGNORE INTO withdrawals (key, name, email, receipt_to, lang, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(key, name, email, receiptTo, lang, now());
        const row = byKey.get(key);
        if (changes) await deliver(row);
        return row;
    }

    async function maintain() {
        db.prepare('DELETE FROM withdrawals WHERE created_at <= ?').run(now() - KEEP_MS);
        const late = db.prepare('SELECT * FROM withdrawals WHERE (receipt_sent = 0 OR notice_sent = 0) AND created_at > ?').all(now() - RETRY_MS);
        for (const row of late) await deliver(row);
    }

    return { isKey: key => KEY.test(key || ''), maintain, read, submit };
}

module.exports = { createWithdrawals };
