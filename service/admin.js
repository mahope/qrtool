#!/usr/bin/env node
'use strict';

// Run inside the container: node service/admin.js <command>
const fs = require('node:fs');
const net = require('node:net');
const readline = require('node:readline');

const { createAccounts } = require('./accounts');
const { createBilling } = require('./billing');
const { loadConfig } = require('./config');
const { claimDatabase, cleanFiles, setVersion, versionOf } = require('./database-files');
const { compact, openDatabase, transaction } = require('./db');
const { openAccount, parseEmail } = require('./logins');
const { createMailer } = require('./mailer');
const mails = require('./mails');
const { lockOut, socketOf, take } = require('./one-writer');
const { createRevenueCat } = require('./revenuecat');
const { withoutReviewMail } = require('./review');
const { forgetWarnings, within } = require('./safety');
const { createStoreDeletions } = require('./store-deletions');
const { strings } = require('./strings');
const { createStripe } = require('./stripe');

const USAGE = `Commands:
  reports                        open reports
  show <slug>                    one code with its reports and who to answer
  flag <slug> <reason>           show visitors a warning first
  block <slug> <reason>          stop the code and mail the owner the reason
  release <slug>                 lift a warning or a block for the current target
  handled <report id>            close a report without action
  withdrawals                    withdrawals from the contract that are not handled
  withdrawal <id>                who sent it and when
  withdrawal-handled <id>        close it, after the refund and the answer
  block-domain <domain>          refuse a domain and its subdomains
  unblock-domain <domain>
  domains                        list refused domains
  app-user <email>               the account's id for REVENUECAT_SANDBOX_USERS
  delete-account                 what deleting an account would do; the email is read from stdin
  delete-account --delete <id>   delete it, with the id that the line above printed
  free-access                    whether an account exists and has free access; the email is read from stdin
  free-access --on               give it free access: no subscription, no end and no maximum of codes
  free-access --create           the same, and make the account first if there is none
  free-access --off              end it; the printed codes still work
  allow-older                    let an edition without one-writer.js start again, until this one starts next
  compact                        rewrite the database file, so nothing deleted is left in it,
                                 and delete the copy from before a migration`;

// For a customer who cannot log in. It goes through the same accounts.deleteAccount as the
// page and the app, so the rules are the same. The email comes on stdin and is never shown,
// so it does not end up in a process list, a shell history or a log.
async function deleteAccount(db, options, { config, billing, store = null, print, log, input, now }) {
    const [flag, id, ...more] = options;
    if (options.length && (flag !== '--delete' || !/^\d+$/.test(id || '') || more.length)) {
        throw new Error('Use delete-account, or delete-account --delete <id>. The email is read from stdin, never given as an argument');
    }
    const email = parseEmail(await input());
    if (!email) throw new Error('Give the account\'s email on stdin');
    const account = db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
    if (!account) throw new Error('No account with that address');
    if (flag && Number(id) !== account.id) throw new Error(`Not deleted: the address belongs to account ${account.id}, not ${id}`);

    const day = ms => new Date(ms).toISOString().slice(0, 10);
    if (!flag) {
        const { codes, blocked } = db.prepare("SELECT count(*) AS codes, count(CASE WHEN state = 'blocked' THEN 1 END) AS blocked FROM codes WHERE account_id = ?").get(account.id);
        const { scans } = db.prepare('SELECT coalesce(sum(count), 0) AS scans FROM scans JOIN codes ON codes.id = code_id WHERE account_id = ?').get(account.id);
        const kept = db.prepare('SELECT count(*) AS total, count(CASE WHEN handled_at IS NULL THEN 1 END) AS open FROM withdrawals WHERE email = ?').get(email);
        const lost = billing.paidPeriodLost(account.id);
        const blocker = billing.deleteBlocker(account.id);
        print(`Account ${account.id}`);
        print(`Codes that stop working: ${codes} (${blocked} blocked), scans: ${scans}`);
        for (const sub of db.prepare('SELECT * FROM subscriptions WHERE account_id = ? ORDER BY id').all(account.id)) {
            print(`Subscription: ${sub.store || sub.source}, ${sub.status}${sub.cancels ? ', cancelled' : ''}${sub.ends_at ? `, period ends ${day(sub.ends_at)}` : ''}`);
        }
        if (billing.isFree(account.id)) print('Free access: on, and it ends with the account');
        if (lost) print(`Paid time that is lost: until ${day(lost.ends_at)}`);
        print(`Withdrawals that are kept: ${kept.total} (${kept.open} open)`);
        print(`Customer at Stripe: ${account.stripe_customer_id ? 'yes, deleted too if it has no subscriptions, invoices or payments, else kept with them' : 'no'}`);
        print(`Used in the app: ${account.app_used ? 'yes' : 'no'}`);
        if (db.prepare("SELECT 1 FROM identities WHERE account_id = ? AND provider = 'apple'").get(account.id)) print('Logs in with Apple: the service ends that access within 10 minutes, and /health/logins says if it cannot');
        print(blocker ? `Refused as it is now: ${strings.en[blocker]}` : 'Can be deleted, unless Stripe or RevenueCat has newer information: they are asked first');
        if (kept.open) {
            print('WARNING: handle the open withdrawal first (admin.js withdrawals). When the account is deleted, the link to the customer at Stripe and to the request to begin at once is lost, and the refund depends on both');
        }
        print('Nothing has been changed');
        return;
    }

    const storeDeletions = createStoreDeletions({ db, config, store, log, now });
    const accounts = createAccounts({ db, config, billing, safety: null, storeDeletions, now });
    let answer;
    try {
        answer = await accounts.deleteAccount(account, true);
    } catch (error) {
        throw new Error(`Not deleted: ${error.message}`, { cause: error });
    }
    if (answer.error) throw new Error(`Not deleted: ${strings.en[answer.error]}`);
    await billing.settled();
    if (answer.gone) throw new Error(`Account ${account.id} was deleted by somebody else meanwhile. This command deleted nothing`);
    print(`Account ${account.id} is deleted`);
    if (db.prepare('SELECT 1 FROM store_deletions WHERE app_user_id = ?').get(account.app_user_id)) {
        print('The service now deletes the customer at RevenueCat. /health/store-deletions says if it cannot');
    }
}

// Lasting access for one account, without a subscription. Like delete-account, the email comes
// on stdin and is never shown. It changes nothing about how the account is opened: one made
// here has no way in but a login that shows whose the mailbox is.
async function freeAccess(db, options, { config, billing, print, input, now }) {
    const [flag, ...more] = options;
    if (more.length || ![undefined, '--on', '--create', '--off'].includes(flag)) {
        throw new Error('Use free-access, or free-access with --on, --create or --off. The email is read from stdin, never given as an argument');
    }
    const email = parseEmail(await input());
    if (!email) throw new Error('Give the account\'s email on stdin');
    const find = () => db.prepare('SELECT * FROM accounts WHERE email = ?').get(email);
    let account = find();
    if (flag === '--on' || flag === '--create') {
        // Their own purchases in the store's sandbox are what they come to try.
        if (email === config.review?.email) throw new Error('Nothing changed: this is the account for the stores\' reviewers, who must be able to buy');
        if (!account && flag === '--create') {
            account = openAccount(db, { email, lang: 'da' }, null, now);
            print('The account is made. It opens when the owner logs in with a mail to the address');
        }
        // Whoever made it at Google or Apple has not shown that the mailbox is theirs.
        if (account && db.prepare('SELECT 1 FROM unproven_emails WHERE account_id = ?').get(account.id)) {
            throw new Error('Nothing changed: nobody has shown that the address is theirs. Log in with a code by mail first');
        }
    }
    if (!account) throw new Error('No account with that address');
    if (flag) billing.setFree(account.id, flag !== '--off');

    const { codes } = db.prepare('SELECT count(*) AS codes FROM codes WHERE account_id = ?').get(account.id);
    print(`Account ${account.id}, made ${new Date(account.created_at).toISOString().slice(0, 10)}, codes: ${codes}`);
    print(`Free access: ${billing.isFree(account.id) ? 'on' : 'off'}`);
    const subs = ['stripe', 'store'].map(source => billing.unfinishedIn(account.id, source)).filter(Boolean);
    for (const sub of subs) print(`Subscription: ${sub.store || sub.source}, ${sub.status}${sub.cancels ? ', cancelled' : ', still charges: free access does not cancel it'}`);
    if (flag === '--off' && !billing.hasAccess(account.id)) print('The printed codes still work, but the owner cannot edit them or see scans. No mail is sent about it');
}

async function run(db, [command, subject, ...rest], { config, send, print, now = Date.now, ...services }) {
    const reason = rest.join(' ').trim();
    const closeReports = slug => db.prepare('UPDATE reports SET handled_at = ? WHERE slug = ? AND handled_at IS NULL').run(now(), slug);
    const lookup = slug => db.prepare('SELECT codes.*, accounts.email, accounts.lang FROM codes JOIN accounts ON accounts.id = codes.account_id WHERE slug = ?').get(slug || '');
    const find = slug => {
        const code = lookup(slug);
        if (!code) throw new Error(`No code with slug ${slug}`);
        return code;
    };
    const setState = (code, state, why) => db.prepare('UPDATE codes SET state = ?, state_by = ?, state_reason = ?, released_target = ? WHERE id = ?')
        .run(state, state === 'active' ? null : 'admin', why, state === 'active' ? code.target : null, code.id);
    const receiptProblem = w => ({ 0: 'receipt not sent', 2: 'receipt refused by the mail server' })[w.receipt_sent];
    const domain = () => {
        const value = String(subject || '').toLowerCase();
        if (!/^([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(value)) throw new Error('Give a domain such as example.com');
        return value;
    };

    switch (command) {
        case 'reports':
            for (const r of db.prepare('SELECT * FROM reports WHERE handled_at IS NULL ORDER BY id').all()) {
                print(`#${r.id} ${new Date(r.created_at).toISOString().slice(0, 10)} ${r.slug} ${r.reason}: ${r.details || '-'}`);
            }
            return;
        case 'show': {
            // The owner's address is not needed to judge a code, so it is not printed.
            const retired = db.prepare('SELECT * FROM retired_slugs WHERE slug = ?').get(subject || '');
            const code = retired || find(subject);
            if (retired) print(`${code.slug} deleted${code.blocked ? ', was blocked' : ''}`);
            else print(`${code.slug} ${code.state}${code.state_reason ? ` (${code.state_by}: ${code.state_reason})` : ''}\n${code.target}`);
            for (const r of db.prepare('SELECT * FROM reports WHERE slug = ? ORDER BY id').all(code.slug)) {
                print(`#${r.id} ${r.reason}${r.handled_at ? ' (handled)' : ''}: ${r.details || '-'}${r.contact ? ` (reply to ${r.contact})` : ''}`);
            }
            return;
        }
        case 'flag': {
            if (!reason) throw new Error('Give a reason');
            const code = find(subject);
            setState(code, 'flagged', reason);
            closeReports(code.slug);
            print(`${code.slug} now shows a warning`);
            return;
        }
        case 'block': {
            if (!reason) throw new Error('Give a reason: the owner receives it');
            const code = find(subject);
            setState(code, 'blocked', reason);
            closeReports(code.slug);
            print(`${code.slug} is blocked`);
            await send(code.email, mails.codeBlocked({ lang: code.lang, code, reason, url: `${config.baseUrl}/konto`, config }));
            print('The owner has been mailed');
            return;
        }
        case 'release': {
            const code = find(subject);
            transaction(db, () => {
                setState(code, 'active', null);
                forgetWarnings(db, code.id, code.target);
            });
            closeReports(code.slug);
            print(`${code.slug} redirects again`);
            return;
        }
        case 'handled': {
            const { changes } = db.prepare('UPDATE reports SET handled_at = ? WHERE id = ? AND handled_at IS NULL').run(now(), Number(subject));
            if (!changes) throw new Error(`No open report ${subject}`);
            print(`Report ${subject} closed`);
            return;
        }
        case 'withdrawals':
            for (const w of db.prepare('SELECT * FROM withdrawals WHERE handled_at IS NULL ORDER BY id').all()) {
                const days = Math.floor((now() - w.created_at) / 86400000);
                const notes = [days && `open for ${days} days`, receiptProblem(w), !w.notice_sent && 'notice not sent'].filter(Boolean).join(', ');
                print(`#${w.id} ${new Date(w.created_at).toISOString()}${notes && ` ${notes}`}`);
            }
            return;
        case 'withdrawal': {
            const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(Number(subject));
            if (!w) throw new Error(`No withdrawal ${subject}`);
            // One made after the withdrawal is not the account it was about.
            const account = db.prepare('SELECT * FROM accounts WHERE email = ? AND created_at <= ?').get(w.email, w.created_at);
            const { stripe_customer_id: customer, start_requested_at: start, start_plan: plan } = account || {};
            const about = value => (account ? value : 'unknown, the account is deleted or never existed');
            print(`#${w.id} ${new Date(w.created_at).toISOString()}${w.handled_at ? ' (handled)' : ''}\nName: ${w.name}\nAccount: ${w.email}\nReply to: ${w.receipt_to}\nLanguage: ${w.lang}\nStripe: ${about(customer || '-')}\nAsked to begin at once: ${about(start ? `${new Date(start).toISOString()} (${plan})` : 'no')}\nReceipt: ${({ 0: 'not sent', 1: 'sent', 2: 'refused by the mail server' })[w.receipt_sent]}`);
            if (!account) print('Search for the account\'s address in Stripe to find the customer. Whether they asked to begin at once is in the first receipt they got');
            return;
        }
        case 'withdrawal-handled': {
            const { changes } = db.prepare('UPDATE withdrawals SET handled_at = ? WHERE id = ? AND handled_at IS NULL').run(now(), Number(subject));
            if (!changes) throw new Error(`No open withdrawal ${subject}`);
            print(`Withdrawal ${subject} closed`);
            if (db.prepare('SELECT receipt_sent FROM withdrawals WHERE id = ?').get(Number(subject)).receipt_sent !== 1) {
                print('The receipt was never sent and is not tried again. The law requires one: send the customer what they wrote and the time');
            }
            return;
        }
        case 'block-domain':
            // One step for the running service: a save in between would trust a release that is about to end.
            transaction(db, () => {
                db.prepare('INSERT OR IGNORE INTO blocked_domains VALUES (?)').run(domain());
                // Existing codes are flagged by the next check instead of in a day.
                db.exec("UPDATE codes SET checked_at = NULL WHERE state = 'active'");
                // This decision is newer than any release of a target on the domain.
                for (const code of db.prepare('SELECT id, released_target FROM codes WHERE released_target IS NOT NULL').all()) {
                    if (within(new URL(code.released_target).hostname.replace(/\.$/, ''), domain())) {
                        db.prepare('UPDATE codes SET released_target = NULL WHERE id = ?').run(code.id);
                    }
                }
            });
            print(`${domain()} is refused; existing codes are checked within 10 minutes`);
            return;
        case 'unblock-domain':
            db.prepare('DELETE FROM blocked_domains WHERE domain = ?').run(domain());
            print(`${domain()} is allowed`);
            return;
        case 'domains':
            for (const row of db.prepare('SELECT domain FROM blocked_domains ORDER BY domain').all()) print(row.domain);
            return;
        case 'app-user': {
            const account = db.prepare('SELECT app_user_id FROM accounts WHERE email = ?').get(String(subject || '').toLowerCase());
            if (!account) throw new Error('No account with that address');
            print(account.app_user_id);
            return;
        }
        case 'free-access':
            await freeAccess(db, [subject, ...rest].filter(value => value !== undefined), { config, print, now, ...services });
            return;
        case 'compact': {
            cleanFiles(db, { now: now(), night: true });
            if (!compact(db)) throw new Error('The database is rewritten, but its log was in use and can still hold deleted data. Run this again');
            print('Nothing deleted is left in the database or its log');
            return;
        }
        case 'allow-older':
            transaction(db, () => setVersion(db, versionOf(db), false));
            print('An edition without one-writer.js can start when this one has stopped. Nothing keeps two of them apart, so run only one');
            return;
        case 'delete-account':
            await deleteAccount(db, [subject, ...rest].filter(value => value !== undefined), { config, print, now, ...services });
            return;
        default:
            throw new Error(USAGE);
    }
}

// The first line, so it is enough to type the address and press Enter.
async function readLine() {
    const lines = readline.createInterface({ input: process.stdin });
    for await (const line of lines) {
        process.stdin.destroy(); // a terminal keeps it open, and the process would wait for it
        return line;
    }
    return '';
}

// A mail server can repeat the address in its answer, which ends up in an error.
const withoutAddresses = text => String(text).replace(/[^\s<>@]+@[^\s<>@]+/g, '[address]');

const MANY_MS = 30 * 1000;

function servicesOf(db, config, log) {
    const send = withoutReviewMail(createMailer({ smtpUrl: config.mail.smtpUrl, dir: config.mail.dir, from: config.mail.from }), config.review);
    const store = config.revenuecat && createRevenueCat(config.revenuecat);
    return { config, send, store, log, billing: createBilling({ db, config, send, log, now: Date.now, store, stripe: createStripe(config.stripe) }) };
}

// Only the service has the database open (one-writer.js), so it runs the commands. One line of JSON is one message:
//   to the service      { argv, parent } first, and { line } when it has asked for it
//   from the service    { print }, { log } and { ask: true }, and last { done: true } or { error }
function serve({ db, config, writer, log, now = Date.now, services = servicesOf }) {
    const socket = socketOf(config.databasePath);
    if (config.databasePath === ':memory:') return { close() {} };
    async function talk(connection) {
        const say = message => { if (!connection.destroyed) connection.write(`${JSON.stringify(message)}\n`); };
        connection.on('error', () => {}); // whoever asked has gone; the command is finished all the same
        const lines = readline.createInterface({ input: connection })[Symbol.asyncIterator]();
        const next = async () => {
            const { value, done } = await lines.next();
            return done ? {} : JSON.parse(value);
        };
        const { argv, parent } = await next();
        if (!Array.isArray(argv)) return connection.destroy();
        try {
            const leave = await writer.enter({ ms: MANY_MS }).catch(() => { throw new Error('Another process has the database, so nothing was done. Run this again when it has stopped'); });
            try {
                const tell = line => say({ log: withoutAddresses(line) });
                const input = async () => {
                    say({ ask: true });
                    return (await next()).line ?? '';
                };
                await run(db, argv, { ...services(db, config, tell), now, input, print: line => say({ print: line }) });
            } finally {
                leave();
            }
            // The nightly backup comes right after this command, in a process of its own.
            if (argv[0] === 'compact') await writer.lend(parent);
            say({ done: true });
        } catch (error) {
            say({ error: withoutAddresses(error.message) });
        }
        return connection.end();
    }
    const server = net.createServer(connection => { talk(connection).catch(error => { log(`admin: ${error.message}`); connection.destroy(); }); });
    server.on('error', error => log(`admin.js cannot reach the service: ${error.message}`));
    fs.rmSync(socket, { force: true }); // left by a process that was killed; a live one would have the lock
    server.listen(socket, () => fs.chmodSync(socket, 0o600));
    return server;
}

// Resolves to false when no service answers.
function ask(file, argv) {
    return new Promise((resolve, reject) => {
        const connection = net.connect(socketOf(file));
        let ended = false;
        connection.on('error', error => (['ENOENT', 'ECONNREFUSED'].includes(error.code) ? resolve(false) : reject(error)));
        connection.on('connect', () => connection.write(`${JSON.stringify({ argv, parent: process.ppid })}\n`));
        connection.on('close', () => (ended ? resolve(true) : reject(new Error('The service stopped before the command had ended. See what was done before running it again'))));
        readline.createInterface({ input: connection }).on('error', () => {}).on('line', async text => {
            const message = JSON.parse(text);
            if ('print' in message) console.log(message.print);
            if ('log' in message) console.error(message.log);
            if (message.ask) connection.write(`${JSON.stringify({ line: await readLine() })}\n`);
            if ('error' in message) {
                console.error(message.error);
                process.exitCode = 1;
            }
            if (message.done || 'error' in message) ended = true;
        });
    });
}

async function main(argv) {
    const config = loadConfig(process.env);
    if (await ask(config.databasePath, argv)) return;
    // No service: this process has the database to itself, or does nothing.
    const lock = lockOut(config.databasePath);
    if (!lock) throw new Error('The service is starting. Run this again in a moment');
    const claim = claimDatabase(config.databasePath);
    const db = openDatabase(config.databasePath);
    try {
        if (!take(db)) throw new Error('Another process has the database, so nothing was done. Run this again when it has stopped');
        await run(db, argv, { ...servicesOf(db, config, line => console.error(withoutAddresses(line))), input: readLine, print: console.log });
    } finally {
        db.close();
        claim?.close();
        lock.close();
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).catch(error => {
        console.error(withoutAddresses(error.message));
        process.exitCode = 1;
    });
}

module.exports = { run, serve };
