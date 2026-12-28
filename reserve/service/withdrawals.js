'use strict';

const { createLimiter } = require('./http');
const mails = require('./mails');
const { parseEmail } = require('./logins');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const KEEP_MS = 365 * DAY;
const OVERDUE_MS = 10 * DAY; // the refund is due 14 days after the withdrawal
const MAILS_PER_ROUND = 10; // a mail server that hangs must not hold up the rest of the maintenance
const STRANGERS_PER_HOUR = 50; // receipts to addresses that have no account
// In receipt_sent and notice_sent, where 0 is waiting.
const SENT = 1;
const REFUSED = 2;
const KEY = /^[0-9a-f-]{36}$/;

// The withdrawal function that section 20 a of the Danish Consumer Contracts Act requires
// of anyone who sells to consumers online (docs/dynamic-codes.md). It takes the statement,
// answers with a receipt and tells the operator. It never cancels or refunds anything, and
// it never says whether an address is a customer's: the page is open to everybody.
function createWithdrawals({ db, config, send, log, now }) {
    const strangers = createLimiter(now); // one key, so nobody can fill it
    const byKey = db.prepare('SELECT * FROM withdrawals WHERE key = ?');
    const byId = db.prepare('SELECT * FROM withdrawals WHERE id = ?');
    const accountOf = db.prepare('SELECT stripe_customer_id FROM accounts WHERE email = ?');
    const waiting = db.prepare('SELECT * FROM withdrawals WHERE (receipt_sent = 0 OR notice_sent = 0) AND handled_at IS NULL ORDER BY id');
    const oldest = db.prepare(`SELECT MIN(created_at) AS opened, MIN(CASE WHEN receipt_sent = 0 OR notice_sent = 0 THEN created_at END) AS unsent
        FROM withdrawals WHERE handled_at IS NULL`);
    const onTheWay = new Set(); // mails being sent now
    const notNoted = new Map(); // mails that are done with, but the database could not be told
    let tried = new Map(); // id -> when its mails were last tried

    // Stricter than for a login: the address is shown in a mail to somebody else.
    function plainEmail(input) {
        const email = parseEmail(input);
        return email && !/[/?=&%#]/.test(email) && email.indexOf('@') <= 64 ? email : null;
    }

    // { values } or { error, field }. The name goes into a mail to an address nobody has
    // proved is theirs, so it cannot hold a link, a telephone number or a long text.
    function read(data) {
        const name = String(data.name || '').normalize('NFKC').replace(/[\p{C}\s]+/gu, ' ').trim().replace(/([.。])(?=\S)/g, '$1 ');
        if (!name || name.length > 80 || /[<>@/\\:]/.test(name) || /(\p{Nd}.*){5}/u.test(name)) return { error: 'withdrawNameInvalid', field: 'name' };
        const email = plainEmail(data.email);
        if (!email) return { error: 'withdrawEmailInvalid', field: 'email' };
        const receiptTo = String(data.receipt || '').trim() ? plainEmail(data.receipt) : email;
        if (!receiptTo) return { error: 'withdrawReceiptInvalid', field: 'receipt' };
        return { values: { name, email, receiptTo } };
    }

    async function mailOnce(row, column, to, mail) {
        const job = `${row.id} ${column}`;
        if (onTheWay.has(job)) return;
        onTheWay.add(job);
        try {
            if (!notNoted.has(job)) {
                try {
                    await send(to, mail);
                } catch (error) {
                    // Anybody can type an address that does not exist, so it must not keep the alarm on.
                    // Our own address refusing the notice is another matter.
                    if (error.refused && column === 'receipt_sent') {
                        log(`withdrawal ${row.id}: the mail server refused the address for the receipt, which is not tried again: ${error.message}`);
                        notNoted.set(job, REFUSED);
                    } else {
                        log(`withdrawal ${row.id}: mail not sent, tried again later: ${error.message}`);
                        return;
                    }
                }
                if (!notNoted.has(job)) notNoted.set(job, SENT);
            }
            try {
                db.prepare(`UPDATE withdrawals SET ${column} = ? WHERE id = ?`).run(notNoted.get(job), row.id);
                notNoted.delete(job);
            } catch (error) {
                log(`withdrawal ${row.id}: mail done, but not noted: ${error.message}`);
            }
        } finally {
            onTheWay.delete(job);
        }
    }

    // Read again here: a mail may have been sent since the caller found the row.
    async function deliver(id) {
        const row = byId.get(id);
        tried.set(id, now());
        // Past the limit the receipt waits for the next round. The withdrawal itself counts.
        const mayReceipt = () => accountOf.get(row.receipt_to) || strangers.take('receipts', STRANGERS_PER_HOUR);
        await Promise.all([
            row.receipt_sent || (mayReceipt() && mailOnce(row, 'receipt_sent', row.receipt_to, mails.withdrawalReceipt({ lang: row.lang, withdrawal: row, config }))),
            row.notice_sent || mailOnce(row, 'notice_sent', config.mail.abuse,
                mails.withdrawalNotice({ withdrawal: row, customer: accountOf.get(row.email)?.stripe_customer_id, config }))
        ]);
    }

    async function submit({ name, email, receiptTo }, lang, key) {
        const { changes } = db.prepare('INSERT OR IGNORE INTO withdrawals (key, name, email, receipt_to, lang, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(key, name, email, receiptTo, lang, now());
        const row = byKey.get(key);
        if (changes) await deliver(row.id);
        return row;
    }

    // Tries until the mails are sent or somebody has closed the case: every round for a day, then once an hour.
    async function maintain() {
        db.prepare('DELETE FROM withdrawals WHERE created_at <= ?').run(now() - KEEP_MS);
        const rows = waiting.all();
        tried = new Map(rows.filter(row => tried.has(row.id)).map(row => [row.id, tried.get(row.id)]));
        const last = row => tried.get(row.id) ?? 0;
        const due = rows.filter(row => now() - row.created_at < DAY || now() - last(row) >= HOUR).sort((a, b) => last(a) - last(b));
        for (const row of due.slice(0, MAILS_PER_ROUND)) {
            const days = Math.floor((now() - row.created_at) / DAY);
            if (days) log(`withdrawal ${row.id}: has waited ${days} days for ${[!row.receipt_sent && 'the receipt', !row.notice_sent && 'the notice'].filter(Boolean).join(' and ')}`);
            await deliver(row.id);
        }
    }

    // What a monitor outside the service needs to hear, or null.
    function problem() {
        const { opened, unsent } = oldest.get();
        if (unsent !== null && now() - unsent > HOUR) return 'mail waiting';
        if (opened !== null && now() - opened > OVERDUE_MS) return 'open for over 10 days';
        return null;
    }

    return {
        // The key comes from the confirmation page, so pressing the button twice is one withdrawal.
        find: key => byKey.get(key),
        isKey: key => KEY.test(key || ''), maintain, problem, read, submit
    };
}

module.exports = { createWithdrawals };
