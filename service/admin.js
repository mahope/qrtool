#!/usr/bin/env node
'use strict';

// Run inside the container: node service/admin.js <command>
const { loadConfig } = require('./config');
const { openDatabase } = require('./db');
const { createMailer } = require('./mailer');
const mails = require('./mails');

const USAGE = `Commands:
  reports                        open reports
  show <slug>                    one code with its reports
  flag <slug> <reason>           show visitors a warning first
  block <slug> <reason>          stop the code and mail the owner the reason
  release <slug>                 lift a warning or a block
  handled <report id>            close a report without action
  block-domain <domain>          refuse a domain and its subdomains
  unblock-domain <domain>
  domains                        list refused domains`;

async function run(db, [command, subject, ...rest], { config, send, print, now = Date.now }) {
    const reason = rest.join(' ').trim();
    const closeReports = slug => db.prepare('UPDATE reports SET handled_at = ? WHERE slug = ? AND handled_at IS NULL').run(now(), slug);
    const find = slug => {
        const code = db.prepare('SELECT codes.*, accounts.email, accounts.lang FROM codes JOIN accounts ON accounts.id = codes.account_id WHERE slug = ?').get(slug || '');
        if (!code) throw new Error(`No code with slug ${slug}`);
        return code;
    };
    const setState = (code, state, why) => db.prepare('UPDATE codes SET state = ?, state_by = ?, state_reason = ? WHERE id = ?')
        .run(state, state === 'active' ? null : 'admin', why, code.id);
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
            const code = find(subject);
            print(`${code.slug} ${code.state}${code.state_reason ? ` (${code.state_by}: ${code.state_reason})` : ''}\n${code.target}`);
            for (const r of db.prepare('SELECT * FROM reports WHERE slug = ? ORDER BY id').all(code.slug)) {
                print(`#${r.id} ${r.reason}${r.handled_at ? ' (handled)' : ''}: ${r.details || '-'}`);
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
            // checked_at counts as fresh, so the daily check does not undo this at once.
            db.prepare('UPDATE codes SET checked_at = ? WHERE id = ?').run(now(), code.id);
            setState(code, 'active', null);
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
        case 'block-domain':
            db.prepare('INSERT OR IGNORE INTO blocked_domains VALUES (?)').run(domain());
            // Existing codes are flagged by the next check instead of in a day.
            db.exec("UPDATE codes SET checked_at = NULL WHERE state = 'active'");
            print(`${domain()} is refused; existing codes are checked within 10 minutes`);
            return;
        case 'unblock-domain':
            db.prepare('DELETE FROM blocked_domains WHERE domain = ?').run(domain());
            print(`${domain()} is allowed`);
            return;
        case 'domains':
            for (const row of db.prepare('SELECT domain FROM blocked_domains ORDER BY domain').all()) print(row.domain);
            return;
        default:
            throw new Error(USAGE);
    }
}

if (require.main === module) {
    const config = loadConfig(process.env);
    const send = createMailer({ smtpUrl: config.mail.smtpUrl, dir: config.mail.dir, from: config.mail.from });
    run(openDatabase(config.databasePath), process.argv.slice(2), { config, send, print: console.log }).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { run };
