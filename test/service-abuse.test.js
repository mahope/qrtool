'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startService } = require('./helpers/service');
const { run } = require('../service/admin');
const { openDatabase } = require('../service/db');
const { createSafety } = require('../service/safety');

const DAY = 86400 * 1000;
const admin = async (s, ...args) => {
    const lines = [];
    if (['flag', 'block', 'release'].includes(args[0])) args.splice(2, 0, s.markOf(args[1]));
    await run(s.db, args, { config: s.config, send: s.send, now: s.now, print: line => lines.push(line) });
    return lines.join('\n');
};

test('a known bad target is refused when the code is made and when it is changed', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    s.threats.set('https://bad.example.net/', 'SOCIAL_ENGINEERING');
    const refused = await s.createCode(cookie, 'https://bad.example.net/');
    assert.equal(refused.answer.status, 400);
    assert.match(refused.answer.text, /mulig svindel/);
    const { id, slug } = await s.createCode(cookie);
    assert.equal((await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://bad.example.net/' } })).status, 400);
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/menu');
});

test('a target that turns bad later gets a warning page at the daily check', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, 'https://shop.example.net/tilbud');
    s.threats.set('https://shop.example.net/tilbud', 'MALWARE');
    await s.app.maintain();
    assert.equal((await s.request(`/k/${slug}`)).status, 302, 'checked less than a day ago');
    s.time += DAY + 1;
    await s.app.maintain();
    const warning = await s.request(`/k/${slug}`);
    assert.equal(warning.status, 200);
    assert.equal(warning.location, null);
    assert.match(warning.text, /Stop, før du går videre/);
    assert.match(warning.text, /shop\.example\.net/);
    assert.match(warning.text, /Advarsel fra Google/);
    assert.equal(s.mails.at(-1).to, 'abuse@example.com');
    // A clean destination lifts the automatic warning.
    await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://example.com/ren' } });
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/ren');
});

for (const [title, path, data] of [
    ['deleted', '/slet', { confirm: '1' }],
    ['given a clean target', '', { name: 'x', target: 'https://example.com/ren' }]
]) {
    test(`a code ${title} later in the same daily check does not cost the operator the other notices`, async t => {
        const s = await startService(t);
        const cookie = await s.subscriber();
        const first = await s.createCode(cookie, 'https://one.example.net/');
        s.time += 1; // the check takes the oldest first
        const second = await s.createCode(cookie, 'https://two.example.net/');
        s.threats.set('https://one.example.net/', 'MALWARE').set('https://two.example.net/', 'MALWARE');
        s.time += DAY + 1;
        s.mails.length = 0;
        s.duringLookup = () => {
            s.duringLookup = async () => {
                s.duringLookup = null;
                assert.equal((await s.request(`/konto/koder/${first.id}${path}`, { cookie, data })).status, 303);
            };
        };
        await s.app.maintain();
        assert.equal(s.mails.length, 1);
        assert.equal(s.mails[0].to, 'abuse@example.com');
        assert.match(s.mails[0].text, new RegExp(second.slug));
    });
}

test('an unreachable check lets the owner work and is made up for later', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    s.webRiskDown = true;
    s.threats.set('https://bad.example.net/', 'MALWARE');
    const { slug } = await s.createCode(cookie, 'https://bad.example.net/');
    assert.equal((await s.request(`/k/${slug}`)).status, 302);
    s.webRiskDown = false;
    await s.app.maintain();
    assert.equal((await s.request(`/k/${slug}`)).status, 200);
});

test('report form: stored, mailed to the operator, validated and limited', async t => {
    const s = await startService(t);
    const { slug } = await s.createCode(await s.subscriber());
    const data = { lang: 'da', code: `${s.origin}/k/${slug}`, reason: 'reasonPhishing', details: 'Falsk bankside', contact: '' };
    assert.match((await s.request(`/anmeld?kode=${slug}`)).text, new RegExp(`/k/${slug}`));
    assert.match((await s.request('/anmeld', { data })).text, /Tak for din anmeldelse/);
    assert.equal(s.mails.at(-1).to, 'abuse@example.com');
    assert.match(await admin(s, 'reports'), new RegExp(`${slug} phishing: Falsk bankside`));
    assert.equal((await s.request(`/k/${slug}`)).status, 302, 'a report alone never stops a code');
    for (const wrong of [{ code: 'nej' }, { reason: 'x' }, { contact: 'ikke en mail' }]) {
        assert.equal((await s.request('/anmeld', { data: { ...data, ...wrong } })).status, 400);
    }
    for (let i = 0; i < 9; i++) await s.request('/anmeld', { data });
    assert.equal((await s.request('/anmeld', { data })).status, 429);
    // The limit is per address the proxy saw, which is the last one in the header.
    const spoofed = { 'X-Forwarded-For': '198.51.100.1, 203.0.113.9' };
    assert.equal((await s.request('/anmeld', { data, headers: spoofed })).status, 200);
});

test('a blocked code is closed for visitors and locked for its owner, who is told why', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie);
    await assert.rejects(admin(s, 'block', slug), /reason/);
    await admin(s, 'block', slug, 'Falsk', 'bankside');
    const answer = await s.request(`/k/${slug}`);
    assert.equal(answer.status, 403);
    assert.match(answer.text, /Koden er spærret/);
    assert.doesNotMatch(answer.text, /example\.com\/menu/, 'the target is not shown');
    assert.equal(s.mails.at(-1).to, 'owner@example.com');
    assert.match(s.mails.at(-1).text, /Falsk bankside/);
    assert.equal((await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://example.org' } })).status, 403);
    assert.equal((await s.request(`/k/${slug}`)).status, 403);
    await admin(s, 'release', slug);
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/menu');
});

test('a warning set by a person stays when the owner changes the target', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie);
    await admin(s, 'flag', slug, 'Under vurdering');
    await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://example.org/' } });
    const answer = await s.request(`/k/${slug}`);
    assert.equal(answer.status, 200);
    assert.match(answer.text, /example\.org/);
    assert.doesNotMatch(answer.text, /Advarsel fra Google/);
    assert.match(await admin(s, 'show', slug), /flagged \(admin: Under vurdering\)/, 'the operator can still see why');
});

test('a refused domain covers subdomains, new codes and existing codes', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { slug } = await s.createCode(cookie, 'https://a.spam.example/');
    const other = await s.createCode(cookie, 'https://notspam.example/');
    await admin(s, 'block-domain', 'spam.example');
    await s.app.maintain();
    assert.equal((await s.request(`/k/${slug}`)).status, 200);
    assert.equal((await s.request(`/k/${other.slug}`)).status, 302);
    assert.equal((await s.createCode(cookie, 'https://b.spam.example/')).answer.status, 400);
});

test('an automatic warning stays until the new target has really been checked', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, 'https://bad.example.net/1');
    s.threats.set('https://bad.example.net/1', 'MALWARE').set('https://bad.example.net/2', 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    const change = target => s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target } });
    s.webRiskDown = true;
    assert.equal((await change('https://bad.example.net/2')).status, 303);
    assert.equal((await s.request(`/k/${slug}`)).status, 200, 'not checked, so still a warning');
    s.webRiskDown = false;
    await s.app.maintain();
    assert.equal((await s.request(`/k/${slug}`)).status, 200, 'checked and bad');
    s.webRiskDown = true;
    await change('https://example.com/ren');
    assert.equal((await s.request(`/k/${slug}`)).status, 200);
    s.webRiskDown = false;
    await s.app.maintain();
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/ren', 'checked and clean');
});

test('saving the same target lifts an automatic warning only when it is checked and clean', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const target = 'https://shop.example.net/';
    const auto = await s.createCode(cookie, target);
    const manual = await s.createCode(cookie);
    await admin(s, 'flag', manual.slug, 'Under vurdering');
    s.threats.set(target, 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    const save = (id, to) => s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: to } });
    assert.equal((await save(auto.id, target)).status, 400, 'still bad');
    assert.equal((await s.request(`/k/${auto.slug}`)).status, 200);
    s.threats.clear();
    s.webRiskDown = true;
    assert.equal((await save(auto.id, target)).status, 303);
    assert.equal((await s.request(`/k/${auto.slug}`)).status, 200, 'not checked, so still a warning');
    s.webRiskDown = false;
    assert.equal((await save(auto.id, target)).status, 303);
    assert.equal((await s.request(`/k/${auto.slug}`)).location, target, 'checked and clean');
    await save(manual.id, 'https://example.com/menu');
    assert.equal((await s.request(`/k/${manual.slug}`)).status, 200, 'set by a person');
});

test('a new clean target lifts a warning that the old one got during the lookup', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, 'https://shop.example.net/');
    const row = () => ({ ...s.db.prepare('SELECT state, state_by, state_reason FROM codes WHERE id = ?').get(id) });
    let meanwhile;
    s.duringLookup = async () => {
        s.duringLookup = null;
        s.threats.set('https://shop.example.net/', 'MALWARE');
        await s.app.maintain();
        meanwhile = row();
    };
    s.time += DAY + 1;
    assert.equal((await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://example.com/ren' } })).status, 303);
    assert.deepEqual(meanwhile, { state: 'flagged', state_by: 'auto', state_reason: 'MALWARE' });
    assert.deepEqual(row(), { state: 'active', state_by: null, state_reason: null });
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/ren');
});

test('saving the same target keeps a warning that was set during the lookup', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const target = 'https://shop.example.net/';
    const { id, slug } = await s.createCode(cookie, target);
    s.duringLookup = async () => {
        s.duringLookup = null;
        s.threats.set(target, 'MALWARE');
        await s.app.maintain();
        s.threats.clear();
    };
    s.time += DAY + 1;
    assert.equal((await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target } })).status, 303);
    assert.equal(s.db.prepare('SELECT state FROM codes WHERE id = ?').get(id).state, 'flagged');
    assert.equal((await s.request(`/k/${slug}`)).status, 200);
});

// The operator refuses the domain while a lookup is waiting for Web Risk.
const refuseDuringLookup = s => {
    s.duringLookup = async () => {
        s.duringLookup = null;
        await admin(s, 'block-domain', 'example.net');
    };
};

for (const start of ['active', 'flagged', 'released']) {
    test(`a domain refused while a code is being saved is not opened again: ${start}`, async t => {
        const s = await startService(t);
        const cookie = await s.subscriber();
        const target = 'https://shop.example.net/';
        const { id, slug } = await s.createCode(cookie, target);
        if (start !== 'active') {
            s.threats.set(target, 'MALWARE');
            s.time += DAY + 1;
            await s.app.maintain();
            if (start === 'released') await admin(s, 'release', slug);
            s.threats.clear();
        }
        refuseDuringLookup(s);
        assert.equal((await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target } })).status, 400);
        await s.app.maintain();
        assert.equal((await s.request(`/k/${slug}`)).status, 200, 'warning within one round of the check');
    });
}

test('a domain refused while a new code is being checked is refused for that code', async t => {
    for (const down of [false, true]) {
        const s = await startService(t);
        const cookie = await s.subscriber();
        s.webRiskDown = down;
        refuseDuringLookup(s);
        assert.equal((await s.createCode(cookie, 'https://shop.example.net/')).answer.status, 400);
    }
});

for (const start of ['active', 'released']) {
    test(`a domain refused during the daily check gets its warning in that check: ${start}`, async t => {
        const s = await startService(t);
        const cookie = await s.subscriber();
        const { slug } = await s.createCode(cookie, 'https://shop.example.net/');
        if (start === 'released') await admin(s, 'release', slug);
        s.time += DAY + 1;
        refuseDuringLookup(s);
        await s.app.maintain();
        assert.equal((await s.request(`/k/${slug}`)).status, 200);
    });
}

// The service on a database file, so block-domain can have a connection of its own.
// `open` holds the connections to close: Windows cannot delete a file that is open.
async function startOnDisk(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-'));
    const s = await startService(t, { DATABASE_PATH: path.join(dir, 'service.db') });
    const open = [s.db];
    t.after(() => {
        for (const db of open) db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return { s, open };
}

// Runs block-domain in its own process, as in production, and holds it before it commits.
const SLOW_BLOCK_DOMAIN = `
    const { openDatabase } = require('./service/db');
    const { run } = require('./service/admin');
    const db = openDatabase(process.argv[1]);
    const exec = db.exec.bind(db);
    db.exec = sql => {
        if (sql === 'COMMIT') {
            require('node:fs').writeSync(1, 'waiting');
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
        }
        return exec(sql);
    };
    run(db, ['block-domain', 'example.net'], { print() {} });`;

for (const action of ['create', 'save', 'save released', 'daily check', 'daily check released']) {
    test(`block-domain in another process wins over the service: ${action}`, async t => {
        const { s } = await startOnDisk(t);
        const cookie = await s.subscriber();
        const target = 'https://shop.example.net/';
        const code = action === 'create' ? null : await s.createCode(cookie, target);
        if (action.endsWith('released')) await admin(s, 'release', code.slug);
        if (action.startsWith('daily')) s.time += DAY + 1;
        let exit;
        let held;
        // The answer from Web Risk arrives while the other process is half done.
        s.duringLookup = async () => {
            s.duringLookup = null;
            const child = spawn(process.execPath, ['-e', SLOW_BLOCK_DOMAIN, s.config.databasePath],
                { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'], timeout: 20000 });
            exit = once(child, 'exit');
            held = await Promise.race([once(child.stdout, 'data').then(() => true), exit.then(() => false)]);
        };
        let status = 400;
        if (action === 'create') {
            ({ status } = (await s.createCode(cookie, target)).answer);
        } else if (action.startsWith('save')) {
            ({ status } = await s.request(`/konto/koder/${code.id}`, { cookie, data: { name: 'x', target } }));
        } else {
            await s.app.maintain();
        }
        assert.ok(held, 'block-domain ended without reaching the COMMIT the test holds it at');
        assert.equal(status, 400);
        assert.deepEqual(await exit, [0, null]);
        if (!code) return;
        await s.app.maintain();
        assert.equal((await s.request(`/k/${code.slug}`)).status, 200, 'warning within one round of the check');
    });
}

// block-domain on a connection of its own, as in production, after the answer from
// Web Risk: just before the transaction that writes it, or during the write. If the
// service holds the database, the command waits, which here means running after `action`.
async function refuseAtWrite(t, moment, action) {
    const { s, open } = await startOnDisk(t);
    const operator = openDatabase(s.config.databasePath);
    open.push(operator);
    operator.exec('PRAGMA busy_timeout = 0');
    const refuse = () => run(operator, ['block-domain', 'example.net'], { config: s.config, send: s.send, print: () => {} });
    let attempt;
    await action(s, () => {
        s.duringLookup = () => {
            s.duringLookup = null;
            const strike = () => { attempt = refuse().catch(error => error); };
            if (moment === 'during') {
                s.onClock = () => {
                    s.onClock = null;
                    strike();
                };
                return;
            }
            s.db.exec = sql => {
                delete s.db.exec;
                strike();
                return s.db.exec(sql);
            };
        };
    });
    assert.ok(attempt, 'the command ran during the write');
    const error = await attempt;
    assert.equal(Boolean(error), moment === 'during');
    if (error) {
        assert.match(error.message, /database is locked/);
        await refuse();
    }
    await s.app.maintain();
    for (const { slug } of s.db.prepare('SELECT slug FROM codes').all()) {
        assert.equal((await s.request(`/k/${slug}`)).status, 200, 'warning within one round of the check');
    }
}

for (const moment of ['before', 'during']) {
    const saved = moment === 'before' ? 400 : 303;

    test(`a domain refused ${moment} the write of a new code is not opened`, t => refuseAtWrite(t, moment, async (s, arm) => {
        const cookie = await s.subscriber();
        arm();
        assert.equal((await s.createCode(cookie, 'https://shop.example.net/')).answer.status, saved);
    }));

    for (const start of ['active', 'flagged', 'released']) {
        const target = 'https://shop.example.net/';
        const prepare = async s => {
            const cookie = await s.subscriber();
            const { id, slug } = await s.createCode(cookie, target);
            if (start !== 'active') {
                s.threats.set(target, 'MALWARE');
                s.time += DAY + 1;
                await s.app.maintain();
                if (start === 'released') await admin(s, 'release', slug);
                s.threats.clear();
            }
            s.time += DAY + 1;
            return { cookie, id };
        };

        test(`a domain refused ${moment} the write of a save is not opened: ${start}`, t => refuseAtWrite(t, moment, async (s, arm) => {
            const { cookie, id } = await prepare(s);
            arm();
            assert.equal((await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target } })).status, saved);
        }));

        test(`a domain refused ${moment} the write of the daily check is not opened: ${start}`, t => refuseAtWrite(t, moment, async (s, arm) => {
            await prepare(s);
            arm();
            await s.app.maintain();
        }));
    }
}

test('refusing a domain happens in full or not at all', async t => {
    const s = await startService(t);
    const { id } = await s.createCode(await s.subscriber(), 'https://shop.example.net/');
    const checkedAt = () => s.db.prepare('SELECT checked_at FROM codes WHERE id = ?').get(id).checked_at;
    const before = checkedAt();
    assert.ok(before);
    // Makes the last step, ending the releases, fail.
    s.db.prepare("UPDATE codes SET released_target = 'not a url' WHERE id = ?").run(id);
    await assert.rejects(admin(s, 'block-domain', 'example.net'), /Invalid URL/);
    assert.equal(await admin(s, 'domains'), '');
    assert.equal(checkedAt(), before);
});

test('the owner is told to save again only when that can lift the warning', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const auto = await s.createCode(cookie, 'https://shop.example.net/');
    const manual = await s.createCode(cookie);
    await admin(s, 'flag', manual.slug, 'Under vurdering');
    s.threats.set('https://shop.example.net/', 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    assert.match((await s.request(`/konto/koder/${auto.id}`, { cookie })).text, /gem den samme adresse igen/);
    const page = (await s.request(`/konto/koder/${manual.id}`, { cookie })).text;
    assert.match(page, /markeret som mulig svindel/);
    assert.doesNotMatch(page, /gem den samme adresse igen|eller vælg en anden destination/);
});

test('without a Web Risk key the owner is not told that a save can lift what Web Risk said', async t => {
    const s = await startService(t, { WEB_RISK_API_KEY: '' });
    const cookie = await s.subscriber();
    const { id } = await s.createCode(cookie);
    const page = async reason => {
        s.db.prepare("UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = ? WHERE id = ?").run(reason, id);
        return (await s.request(`/konto/koder/${id}`, { cookie })).text;
    };
    assert.match(await page('BLOCKLIST'), /gem den samme adresse igen/);
    const promise = /gem den samme adresse igen|vælg(e)? en anden destination, så|eller vælg en anden destination/;
    const open = await page('MALWARE');
    assert.match(open, /Advarslen bliver stående/);
    assert.doesNotMatch(open, promise);
    await s.setSubscription('canceled');
    const ended = await page('MALWARE');
    assert.match(ended, /Advarslen bliver stående/);
    assert.doesNotMatch(ended, promise);
});

test('an automatic warning is lifted when the site is clean again, one set by a person is not', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const auto = await s.createCode(cookie, 'https://shop.example.net/');
    const manual = await s.createCode(cookie);
    await admin(s, 'flag', manual.slug, 'Under vurdering');
    s.threats.set('https://shop.example.net/', 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    const notices = s.mails.length;
    s.time += DAY + 1;
    await s.app.maintain();
    assert.equal((await s.request(`/k/${auto.slug}`)).status, 200);
    assert.equal(s.mails.length, notices, 'the operator is told once');
    s.threats.clear();
    s.time += DAY + 1;
    await s.app.maintain();
    assert.equal((await s.request(`/k/${auto.slug}`)).status, 302);
    assert.equal((await s.request(`/k/${manual.slug}`)).status, 200);
});

test('without a Web Risk key the daily check cannot overrule what Web Risk said', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { slug } = await s.createCode(cookie, 'https://shop.example.net/');
    const released = await s.createCode(cookie, 'https://klub.example.net/');
    const listed = await s.createCode(cookie, 'https://spam.example/');
    s.threats.set('https://shop.example.net/', 'MALWARE').set('https://klub.example.net/', 'MALWARE');
    await admin(s, 'block-domain', 'spam.example');
    s.time += DAY + 1;
    await s.app.maintain();
    await admin(s, 'release', released.slug);
    await admin(s, 'unblock-domain', 'spam.example');

    // The service is started without WEB_RISK_API_KEY.
    s.time += DAY + 1;
    await createSafety({ db: s.db, webRisk: null, log: () => {}, now: s.now }).sweep();
    assert.equal((await s.request(`/k/${slug}`)).status, 200, 'nobody asked Google, so the warning stays');
    assert.equal((await s.request(`/k/${listed.slug}`)).status, 302, 'the local list is known, so its warning is lifted');

    // The key is back: the release still holds, and a clean answer lifts the warning.
    s.threats.delete('https://shop.example.net/');
    s.time += DAY + 1;
    await s.app.maintain();
    assert.equal((await s.request(`/k/${released.slug}`)).status, 302, 'the release was not forgotten');
    assert.equal((await s.request(`/k/${slug}`)).status, 302);
});

test('without a Web Risk key saving the same target lifts only a blocklist warning', async t => {
    const s = await startService(t, { WEB_RISK_API_KEY: '' });
    const cookie = await s.subscriber();
    const target = 'https://shop.example.net/';
    const { id, slug } = await s.createCode(cookie, target);
    const flag = reason => s.db.prepare("UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = ? WHERE id = ?").run(reason, id);
    const save = () => s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target } });
    flag('MALWARE');
    assert.equal((await save()).status, 303);
    assert.equal((await s.request(`/k/${slug}`)).status, 200, 'nobody asked Google, so the warning stays');
    flag('BLOCKLIST');
    assert.equal((await save()).status, 303);
    assert.equal((await s.request(`/k/${slug}`)).status, 302, 'the local list is known');
});

test('without a Web Risk key a new address does not lift what Web Risk said', async t => {
    const s = await startService(t, { WEB_RISK_API_KEY: '' });
    const cookie = await s.subscriber();
    const target = 'https://shop.example.net/';
    const { id, slug } = await s.createCode(cookie, target);
    const flag = reason => s.db.prepare("UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = ? WHERE id = ?").run(reason, id);
    const save = to => s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: to } });
    flag('MALWARE');
    for (const to of ['https://example.com/ren', target]) {
        assert.equal((await save(to)).status, 303);
        assert.equal((await s.request(`/k/${slug}`)).status, 200, `still a warning at ${to}`);
    }
    flag('BLOCKLIST');
    assert.equal((await save('https://example.com/ren')).status, 303);
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/ren', 'the local list is known');
});

test('a code with a warning gets the newest reason from Web Risk', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const target = 'https://shop.example.net/';
    const { id, slug } = await s.createCode(cookie, target);
    const manual = await s.createCode(cookie, target);
    await admin(s, 'flag', manual.slug, 'Under vurdering');
    const reason = (code = id) => s.db.prepare('SELECT state_reason FROM codes WHERE id = ?').get(code).state_reason;
    const nextDay = async () => {
        s.time += DAY + 1;
        await s.app.maintain();
    };
    await admin(s, 'block-domain', 'example.net');
    await nextDay();
    assert.equal(reason(), 'BLOCKLIST');
    const notices = s.mails.length;
    await admin(s, 'unblock-domain', 'example.net');
    for (const threat of ['MALWARE', 'SOCIAL_ENGINEERING']) {
        s.threats.set(target, threat);
        await nextDay();
        assert.equal(reason(), threat);
    }
    // The blocklist answers before Web Risk is asked, so it says nothing about what Web Risk found.
    await admin(s, 'block-domain', 'example.net');
    await nextDay();
    assert.equal(reason(), 'SOCIAL_ENGINEERING');
    assert.equal(s.mails.length, notices, 'the operator is told once');
    assert.equal(reason(manual.id), 'Under vurdering', 'set by a person');
    // The key goes missing and the domain is accepted again: what Web Risk said still counts.
    await admin(s, 'unblock-domain', 'example.net');
    s.time += DAY + 1;
    await createSafety({ db: s.db, webRisk: null, log: () => {}, now: s.now }).sweep();
    assert.equal((await s.request(`/k/${slug}`)).status, 200);
});

test('a warning set by a person during the daily check keeps its reason', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const target = 'https://shop.example.net/';
    const { id, slug } = await s.createCode(cookie, target);
    s.threats.set(target, 'MALWARE');
    s.duringLookup = async () => {
        s.duringLookup = null;
        await admin(s, 'flag', slug, 'Under vurdering');
    };
    s.time += DAY + 1;
    await s.app.maintain();
    assert.equal(s.duringLookup, null, 'the lookup ran');
    assert.deepEqual({ ...s.db.prepare('SELECT state_by, state_reason FROM codes WHERE id = ?').get(id) }, { state_by: 'admin', state_reason: 'Under vurdering' });
});

test('without a Web Risk key a released code cannot go back to a refused domain', async t => {
    const s = await startService(t, { WEB_RISK_API_KEY: '' });
    const cookie = await s.subscriber();
    const target = 'https://shop.example.net/';
    const { id, slug } = await s.createCode(cookie, target);
    s.db.prepare("UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = 'MALWARE' WHERE id = ?").run(id);
    const save = to => s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: to } });
    assert.equal((await save('https://example.com/ren')).status, 303);
    // The order docs/dynamic-codes.md gives the operator.
    await admin(s, 'block-domain', 'shop.example.net');
    await admin(s, 'release', slug);
    assert.equal((await save(target)).status, 400);
    assert.equal((await s.request(`/k/${slug}`)).location, 'https://example.com/ren');
});

test('saving the same target keeps a warning that got a new reason during the lookup', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const target = 'https://shop.example.net/';
    const { id } = await s.createCode(cookie, target);
    s.threats.set(target, 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    s.time += DAY + 1;
    s.duringLookup = async () => {
        s.duringLookup = null;
        s.threats.set(target, 'SOCIAL_ENGINEERING');
        await s.app.maintain();
        s.threats.clear();
    };
    assert.equal((await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target } })).status, 303);
    assert.deepEqual({ ...s.db.prepare('SELECT state, state_reason FROM codes WHERE id = ?').get(id) }, { state: 'flagged', state_reason: 'SOCIAL_ENGINEERING' });
});

test('a code deleted or changed during the daily check does not stop the notice about the others', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const codes = [];
    for (const name of ['deleted', 'changed', 'last']) {
        const target = `https://${name}.example.net/`;
        codes.push(await s.createCode(cookie, target));
        s.threats.set(target, 'MALWARE');
        s.time += 1000; // the check takes the oldest first
    }
    const [deleted, changed, last] = codes;
    s.time += DAY;
    const before = s.mails.length;
    const answers = [];
    s.beforeWebRisk = async target => {
        if (target !== 'https://last.example.net/') return;
        // The first two are flagged by now, and their owner reacts at once.
        answers.push(await s.request(`/konto/koder/${deleted.id}/slet`, { cookie, data: { confirm: '1' } }));
        answers.push(await s.request(`/konto/koder/${changed.id}`, { cookie, data: { name: 'x', target: 'https://example.com/ren' } }));
    };
    await s.app.maintain();
    assert.deepEqual(answers.map(answer => answer.status), [303, 303]);
    assert.equal((await s.request(`/k/${changed.slug}`)).location, 'https://example.com/ren');
    const notices = s.mails.slice(before);
    assert.equal(notices.length, 1, 'only the code that still shows a warning');
    assert.equal(notices[0].to, 'abuse@example.com');
    assert.match(notices[0].text, new RegExp(last.slug));
});

test('a released target stays released until it has been clean, changed or refused', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const target = 'https://shop.example.net/';
    const { id, slug } = await s.createCode(cookie, target);
    const nextDay = async () => {
        s.time += DAY + 1;
        await s.app.maintain();
        return (await s.request(`/k/${slug}`)).status;
    };
    s.threats.set(target, 'MALWARE').set('https://other.example.net/', 'MALWARE');
    assert.equal(await nextDay(), 200);
    await admin(s, 'release', slug);
    assert.equal(await nextDay(), 302);
    assert.equal(await nextDay(), 302);
    const save = to => s.request(`/konto/koder/${id}`, { cookie, data: { name: 'Nyt navn', target: to } });
    assert.equal((await save(target)).status, 303, 'the owner can still rename the code');
    assert.equal((await save('https://other.example.net/')).status, 400, 'the release covers one target');
    // Once Web Risk agrees that it is clean, a later hit is news.
    s.threats.delete(target);
    assert.equal(await nextDay(), 302);
    s.threats.set(target, 'MALWARE');
    assert.equal(await nextDay(), 200);
    // A domain refused after the release wins over it.
    await admin(s, 'release', slug);
    await admin(s, 'block-domain', 'example.net');
    await s.app.maintain();
    assert.equal((await s.request(`/k/${slug}`)).status, 200);
});

test('a blocked code cannot be deleted or remade, and stays blocked when the account goes', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, 'https://fake-bank.example.net/');
    await admin(s, 'block', slug, 'Falsk bankside');
    const refused = await s.request(`/konto/koder/${id}/slet`, { cookie, data: { confirm: '1' } });
    assert.equal(refused.status, 403);
    assert.match(refused.text, /En spærret kode kan ikke slettes/);
    assert.doesNotMatch(refused.text, /action="[^"]*\/slet"/);
    assert.match(await admin(s, 'show', slug), /blocked \(admin: Falsk bankside\)/);
    assert.equal((await s.createCode(cookie, 'https://fake-bank.example.net/')).answer.status, 400);
    await s.setSubscription('canceled');
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 303);
    const answer = await s.request(`/k/${slug}`);
    assert.equal(answer.status, 403);
    assert.match(answer.text, /spær kortet/);
    assert.match(await admin(s, 'show', slug), /deleted, was blocked/);
});

test('the operator can see who to answer, and reports of deleted codes are kept', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie);
    const data = { lang: 'da', code: `/k/${slug}`, reason: 'reasonPhishing', details: 'Falsk', contact: 'reporter@example.com' };
    await s.request('/anmeld', { data });
    assert.match(await admin(s, 'show', slug), /reply to reporter@example\.com/);
    await s.request(`/konto/koder/${id}/slet`, { cookie, data: { confirm: '1' } });
    const before = s.mails.length;
    assert.equal((await s.request('/anmeld', { data })).status, 200);
    assert.equal(s.mails.length, before + 1);
    assert.match(await admin(s, 'show', slug), /deleted[^]*#1 [^]*#2 /);
    const unknown = await s.request('/anmeld', { data: { ...data, code: '/k/zzzzzzz' } });
    assert.equal(unknown.status, 400);
    assert.match(unknown.text, /findes ikke/);
});

// https://docs.cloud.google.com/web-risk/docs/user-warnings
const ADVISORY = 'https://cloud.google.com/web-risk/docs/advisory';
const linksIn = text => [...text.matchAll(/<p class="hint"><a href="([^"]+)" rel="noreferrer">([^<]+)<\/a>/g)].map(([, url, words]) => [url, words]);

async function flagged(t, env) {
    const s = await startService(t, env);
    const { id, slug } = await s.createCode(await s.subscriber());
    s.webRiskCalls.length = 0;
    return {
        s, id, slug, target: 'https://example.com/menu',
        flag: (by, reason) => s.db.prepare("UPDATE codes SET state = 'flagged', state_by = ?, state_reason = ? WHERE id = ?").run(by, reason, id),
        scan: (lang = 'da') => s.request(`/k/${slug}?lang=${lang}`),
        state: () => s.db.prepare('SELECT state FROM codes WHERE id = ?').get(id).state
    };
}

test('warning page: Google is named, with a page to read more on, only when the warning is from Google', async t => {
    const { s, target, flag, scan } = await flagged(t);
    for (const [reason, url, da, en] of [
        ['SOCIAL_ENGINEERING', 'https://www.antiphishing.org/', 'svindelsider', 'scam pages'],
        ['MALWARE', 'https://developers.google.com/search/docs/monitor-debug/security/malware', 'skadelige sider', 'harmful pages'],
        ['UNWANTED_SOFTWARE', 'https://www.google.com/about/unwanted-software-policy.html', 'uønskede programmer', 'unwanted software']
    ]) {
        s.time += DAY;
        s.threats.set(target, reason);
        flag('auto', 'MALWARE'); // what is shown is what Google says now
        assert.deepEqual(linksIn((await scan()).text), [[url, `Læs mere om ${da} (på engelsk)`], [ADVISORY, 'Advarsel fra Google (Advisory provided by Google)']]);
        assert.deepEqual(linksIn((await scan('en')).text), [[url, `Read more about ${en}`], [ADVISORY, 'Advisory provided by Google']]);
    }
    s.time += DAY;
    s.threats.set(target, 'SOMETHING_NEW');
    assert.deepEqual(linksIn((await scan('en')).text).map(([url]) => url), [ADVISORY]);
    for (const [by, reason] of [['auto', 'BLOCKLIST'], ['admin', 'MALWARE']]) {
        flag(by, reason);
        for (const lang of ['da', 'en']) {
            const { status, text } = await scan(lang);
            assert.equal(status, 200);
            assert.match(text, /Stop, før du går videre|Stop before you continue/);
            assert.deepEqual(linksIn(text), [], 'a person can write anything as the reason');
        }
    }
});

test('warning page: an answer from Google is only shown until it expires, then Google is asked again', async t => {
    const { s, target, flag, scan } = await flagged(t);
    flag('auto', 'MALWARE');
    s.threats.set(target, 'MALWARE');
    s.expireTime = new Date(s.time + 5 * 60 * 1000).toISOString();
    for (let i = 0; i < 3; i += 1) assert.match((await scan()).text, /Stop, før du går videre/);
    assert.equal(s.webRiskCalls.length, 1, 'the answer still holds');
    s.time += 5 * 60 * 1000;
    s.expireTime = new Date(s.time + 5 * 60 * 1000).toISOString();
    await scan();
    assert.equal(s.webRiskCalls.length, 2);
    s.time += 5 * 60 * 1000;
    const old = await scan();
    assert.doesNotMatch(old.text, /Google|Stop, før/, 'an answer that has expired on arrival is not shown');
    assert.equal(old.location, null);
});

test('warning page: a target that Google now finds clean opens again at once', async t => {
    const { s, id, target, flag, scan, state } = await flagged(t);
    flag('auto', 'MALWARE');
    assert.equal((await scan()).location, target);
    assert.equal(state(), 'active');
    assert.equal(s.scans(id), 1, 'counted once');
});

test('warning page: when Google does not answer, nothing is said about the page, and nobody is sent on', async t => {
    for (const setUp of [s => { s.webRiskDown = true; }, s => { s.webRiskAnswer = '{"threat":{}}'; }, null]) {
        const { s, target, flag, scan, state } = await flagged(t, setUp ? {} : { WEB_RISK_API_KEY: '' });
        setUp?.(s);
        flag('auto', 'MALWARE');
        const answers = await Promise.all([1, 2, 3, 4, 5].map(() => scan()));
        for (const { status, location, text } of answers) {
            assert.equal(status, 200);
            assert.equal(location, null);
            assert.match(text, /Vi kan ikke tjekke adressen lige nu/);
            assert.match(text, new RegExp(`href="${target}"`));
            assert.doesNotMatch(text, /Google|svindel/);
        }
        assert.match((await scan('en')).text, /We cannot check the address right now/);
        assert.ok(s.webRiskCalls.length <= 1, 'many scans are one question');
        assert.equal(state(), 'flagged');
    }
});

test('warning page: a domain we refuse meanwhile is our own warning', async t => {
    const { s, flag, scan } = await flagged(t);
    flag('auto', 'MALWARE');
    await admin(s, 'block-domain', 'example.com');
    const { text } = await scan();
    assert.match(text, /Stop, før du går videre/);
    assert.deepEqual(linksIn(text), []);
    assert.deepEqual(s.webRiskCalls, []);
});
