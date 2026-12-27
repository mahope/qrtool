'use strict';

// A warning belongs to the address it was given for, also when the owner changes the code's address.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startService } = require('./helpers/service');
const { run } = require('../service/admin');
const { MIGRATIONS, openDatabase } = require('../service/db');
const { createSafety } = require('../service/safety');

const DAY = 86400 * 1000;
const BAD = 'https://shop.example.net/';
const CLEAN = 'https://example.com/ren';
const OURS = { da: /Siden bag koden er markeret/, en: /The page behind the code is marked/ };

const markOf = target => crypto.createHash('sha256').update(target).digest('hex').slice(0, 16);
const admin = (s, ...args) => run(s.db, ['flag', 'block', 'release'].includes(args[0]) ? args.toSpliced(2, 0, s.markOf(args[1])) : args, { config: s.config, send: s.send, now: s.now, print: () => {} });

async function start(t, env) {
    const s = await startService(t, env);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, BAD);
    return {
        s, slug,
        save: async target => (await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target } })).status,
        scan: (lang = 'da') => s.request(`/k/${slug}?lang=${lang}`),
        row: () => ({ ...s.db.prepare('SELECT state, state_by, state_reason FROM codes WHERE id = ?').get(id) })
    };
}

const warnedByGoogle = async ({ s }) => {
    s.threats.set(BAD, 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
};
const warnedByPerson = ({ s, slug }) => admin(s, 'flag', slug, 'Under vurdering');

// The owner moves the code while Web Risk is down, and a person releases it at the new address.
async function movedAndReleased(t, warn) {
    const code = await start(t);
    const { s, slug, save, scan, row } = code;
    await warn(code);
    s.webRiskDown = true;
    assert.equal(await save(CLEAN), 303);
    assert.equal(row().state, 'flagged');
    await admin(s, 'release', slug);
    assert.equal((await scan()).location, CLEAN);
    return code;
}

test('after a release the address with the warning gets it back when it is saved unchecked', async t => {
    const { s, save, scan, row } = await movedAndReleased(t, warnedByGoogle);
    assert.equal(await save(BAD), 303);
    assert.deepEqual(row(), { state: 'flagged', state_by: 'auto', state_reason: 'MALWARE' });
    assert.equal((await scan()).location, null);
    // Google finds the address clean, and then the warning is history.
    s.webRiskDown = false;
    s.threats.clear();
    assert.equal(await save(BAD), 303);
    assert.equal(row().state, 'active');
    s.webRiskDown = true;
    for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
    assert.equal(row().state, 'active');
});

test('an earlier warning is forgotten when the code comes back to an address that is now clean', async t => {
    const { s, save, row } = await movedAndReleased(t, warnedByGoogle);
    s.webRiskDown = false;
    assert.equal(await save(BAD), 400, 'still bad');
    s.threats.clear();
    assert.equal(await save(BAD), 303);
    assert.equal(row().state, 'active');
    s.webRiskDown = true;
    for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
    assert.equal(row().state, 'active');
});

// The same page, written in other ways.
const SAME = ['https://shop.example.net/#a', 'https://shop.example.net/?', 'https://shop.example.net./', 'http://shop.example.net/',
    'https://SHOP.example.net:443/', 'http://shop.example.net:443/', 'https://sho%70.example.net/'];

test('after a release the address with the warning gets it back in whatever way it is written', async t => {
    for (const warn of [warnedByGoogle, warnedByPerson]) {
        const { s, slug, save, scan, row } = await movedAndReleased(t, warn);
        for (const target of SAME) {
            assert.equal(await save(target), 303);
            assert.equal(row().state, 'flagged', target);
            assert.equal((await scan()).location, null);
            assert.equal(await save(CLEAN), 303);
            await admin(s, 'release', slug);
        }
        for (const target of ['https://shop.example.net/?1', 'https://shop.example.net/andet', 'https://www.shop.example.net/', 'https://shop.example.net:8443/']) {
            assert.equal(await save(target), 303);
            assert.equal(row().state, warn === warnedByPerson ? 'flagged' : 'active', `${target} is another page on the host`);
            await save(CLEAN);
            await admin(s, 'release', slug);
        }
        assert.equal(await save('https://other.example.net/'), 303);
        assert.equal(row().state, 'active', 'another host');
    }
});

test('the same page written with codes for letters is the same page, and other codes are not', async t => {
    const { s, slug, save, row } = await start(t);
    await save('https://shop.example.net/login%2fa?b=%26');
    s.threats.set('https://shop.example.net/login%2fa?b=%26', 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    s.webRiskDown = true;
    for (const [target, state] of [['https://shop.example.net/%6Cogi%6e%2Fa?b=%26', 'flagged'], ['https://shop.example.net/login/a?b=%26', 'active'], ['https://shop.example.net/login%2fa?b=&', 'active']]) {
        await save(CLEAN);
        await admin(s, 'release', slug);
        assert.equal(await save(target), 303);
        assert.equal(row().state, state, target);
    }
});

test('a release at one way of writing an address holds for the others', async t => {
    const { s, slug, save, row } = await movedAndReleased(t, warnedByPerson);
    await save(SAME[0]);
    await admin(s, 'release', slug);
    for (const target of [CLEAN, BAD, CLEAN, SAME[3]]) {
        assert.equal(await save(target), 303);
        assert.equal(row().state, 'active', target);
    }
});

test('a released address stays released when the same page got a warning in another form', async t => {
    const code = await start(t);
    const { s, slug, save, row } = code;
    await warnedByGoogle(code);
    await admin(s, 'release', slug);
    s.webRiskDown = true;
    await save(SAME[0]);
    s.webRiskDown = false;
    s.threats.set(SAME[0], 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    assert.equal(row().state, 'flagged');
    for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
    assert.equal(row().state, 'active', 'a person has judged this one');
    // Google did not find it clean, so the other form still has its warning.
    s.webRiskDown = true;
    for (const target of [CLEAN, SAME[0]]) assert.equal(await save(target), 303);
    assert.equal(row().state, 'flagged');
});

test('a warning that comes during a save is not lifted when the save only writes the address in another way', async t => {
    const { s, save, row } = await start(t);
    s.duringLookup = async () => {
        s.duringLookup = null;
        s.db.prepare("UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = 'MALWARE'").run();
    };
    assert.equal(await save(SAME[0]), 303);
    assert.equal(s.duringLookup, null, 'the lookup ran');
    assert.equal(row().state, 'flagged');
});

test('the daily check and a scan forget a warning when Google finds the address clean', async t => {
    for (const look of [({ s }) => s.app.maintain(), ({ scan }) => scan()]) {
        const code = await start(t);
        const { s, save, row } = code;
        await warnedByGoogle(code);
        s.threats.clear();
        s.time += DAY + 1;
        await look(code);
        assert.equal(row().state, 'active');
        s.webRiskDown = true;
        for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
        assert.equal(row().state, 'active');
    }
});

test('admin: show lists the warnings a code has at other addresses', async t => {
    const { s, slug } = await movedAndReleased(t, warnedByPerson);
    const lines = [];
    await run(s.db, ['show', slug], { config: s.config, send: s.send, now: s.now, print: line => lines.push(line) });
    assert.deepEqual(lines, [`${slug} active\n${CLEAN}`, `Mark of this address: ${markOf(CLEAN)}`, `Earlier warning (admin: Under vurdering) at ${BAD}\nMark of that address: ${markOf(BAD)}`]);
});

test('without a Web Risk key a release does not open the way back to an address with a warning', async t => {
    const { s, slug, save, scan } = await start(t, { WEB_RISK_API_KEY: '' });
    // The warning is from when there was a key.
    s.time += DAY + 1;
    await createSafety({ db: s.db, webRisk: async () => ({ threat: 'MALWARE', expires: null }), log: () => {}, now: s.now }).sweep();
    await save(CLEAN);
    await admin(s, 'release', slug);
    assert.equal((await scan()).location, CLEAN);
    await save(BAD);
    assert.equal((await scan()).location, null);
    // Now a person has judged the address itself, and that holds when the owner leaves it and comes back.
    await admin(s, 'release', slug);
    for (const target of [CLEAN, BAD]) await save(target);
    assert.equal((await scan()).location, BAD);
});

test('a warning from a person comes back with its address, also when Google finds it clean', async t => {
    const { s, slug, save, row } = await movedAndReleased(t, warnedByPerson);
    s.webRiskDown = false;
    assert.equal(await save(BAD), 303);
    assert.deepEqual(row(), { state: 'flagged', state_by: 'admin', state_reason: 'Under vurdering' });
    await admin(s, 'release', slug);
    for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
    assert.equal(row().state, 'active', 'released at the address itself');
});

test('a warning from Google at an earlier address does not take the place of a person\'s at the present one', async t => {
    const { s, slug, save, row } = await movedAndReleased(t, warnedByGoogle);
    await admin(s, 'flag', slug, 'Under vurdering');
    assert.equal(await save(BAD), 303);
    assert.deepEqual(row(), { state: 'flagged', state_by: 'admin', state_reason: 'Under vurdering' }, 'or the owner could lift it');
});

test('an address that only the blocklist refused is free when its domain is allowed again', async t => {
    const { s, slug, save, scan, row } = await start(t);
    await admin(s, 'block-domain', 'example.net');
    await s.app.maintain();
    assert.equal(row().state_reason, 'BLOCKLIST');
    s.webRiskDown = true;
    await save(CLEAN);
    await admin(s, 'release', slug);
    await admin(s, 'unblock-domain', 'example.net');
    assert.equal(await save(BAD), 303);
    assert.equal((await scan()).location, BAD);
});

test('a code blocked while it is being moved back to an address with a warning stays blocked', async t => {
    const { s, slug, save, row } = await movedAndReleased(t, warnedByGoogle);
    s.duringLookup = async () => {
        s.duringLookup = null;
        await admin(s, 'block', slug, 'Svindel');
    };
    await save(BAD);
    assert.equal(s.duringLookup, null, 'the lookup ran');
    assert.equal(row().state, 'blocked');
    assert.equal(s.db.prepare('SELECT target FROM codes WHERE slug = ?').get(slug).target, CLEAN, 'the evidence is not changed');
});

test('warning page: a warning from a person is not said to be about an address the owner chose later', async t => {
    const code = await start(t);
    const { s, slug, save, scan } = code;
    await warnedByPerson(code);
    assert.match((await scan()).text, OURS.da);
    await save(SAME[0]);
    assert.match((await scan()).text, OURS.da, 'the same page');
    await save(CLEAN);
    for (const [lang, earlier] of [['da', /på grund af en adresse, den førte til før/], ['en', /because of an address it led to before/]]) {
        const { text, location } = await scan(lang);
        assert.equal(location, null, 'the warning itself stays');
        assert.match(text, earlier);
        assert.doesNotMatch(text, OURS[lang]);
        assert.match(text, /example\.com/);
    }
    for (const target of ['https://shop.example.net/?1', 'https://shop.example.net/login/', 'https://www.shop.example.net/']) {
        await save(target);
        for (const [lang, host] of [['da', /på grund af en anden side på samme domæne/], ['en', /because of another page on the same domain/]]) {
            const { text } = await scan(lang);
            assert.match(text, host);
            assert.doesNotMatch(text, /om den nye er sikker|new one is safe/, 'the owner cannot make the warning milder');
        }
    }
    await save(CLEAN);
    await admin(s, 'flag', slug, 'Også den nye');
    assert.match((await scan()).text, OURS.da, 'now a person has judged the new one');
    await save(BAD);
    assert.match((await scan()).text, OURS.da, 'and the first one is still marked');
    await save('https://example.org/');
    assert.doesNotMatch((await scan()).text, OURS.da);
    await admin(s, 'block-domain', 'example.org');
    assert.match((await scan()).text, OURS.da, 'a domain we refuse');
});

test('warning page: a refused domain says nothing about a later address that is not checked yet', async t => {
    const { s, save, scan } = await start(t);
    await admin(s, 'block-domain', 'example.net');
    await s.app.maintain();
    assert.match((await scan()).text, OURS.da);
    s.webRiskDown = true;
    await save(CLEAN);
    const { text, location } = await scan();
    assert.equal(location, null);
    assert.match(text, /Vi kan ikke tjekke adressen lige nu/);
    assert.doesNotMatch(text, /svindel/);
    s.webRiskDown = false;
    s.time += 60 * 1000;
    assert.equal((await scan()).location, CLEAN, 'checked and clean');
});

test('database: older warnings are kept for their address, also after the version before has run again', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-warnings-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'old.db');
    const old = new DatabaseSync(file);
    for (const sql of MIGRATIONS.slice(0, 8)) old.exec(sql);
    old.exec(`PRAGMA user_version = 8;
        INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1, 'a@example.com', 'da', 0, 'x');
        INSERT INTO codes (id, slug, account_id, name, target, state, state_by, state_reason, created_at, updated_at) VALUES
            (1, 'auto', 1, 'x', 'https://a.example/', 'flagged', 'auto', 'MALWARE', 0, 0),
            (2, 'admin', 1, 'x', 'https://b.example/', 'flagged', 'admin', 'fraud', 0, 0),
            (3, 'active', 1, 'x', 'https://c.example/', 'active', NULL, NULL, 0, 0);`);
    old.close();
    const openAnd = change => {
        const db = openDatabase(file);
        const rows = db.prepare('SELECT code_id, target, state_by, state_reason FROM warnings ORDER BY code_id').all().map(row => Object.values(row));
        db.exec(change);
        db.close();
        return rows;
    };
    const kept = [[1, 'https://a.example/', 'auto', 'MALWARE'], [2, 'https://b.example/', 'admin', 'fraud']];
    assert.deepEqual(openAnd("PRAGMA user_version = 8; UPDATE codes SET target = 'https://d.example/' WHERE id = 2"), kept);
    assert.deepEqual(openAnd('DELETE FROM codes WHERE id = 1'), kept, 'the new address did not get the warning');
    assert.deepEqual(openAnd(''), kept.slice(1), 'gone with the code');
});

test('privacy: the addresses with a warning go with the code and with the account, and the policy tells about them', async t => {
    const everywhere = s => s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
        .filter(({ name }) => JSON.stringify(s.db.prepare(`SELECT * FROM "${name}"`).all()).includes('shop.example.net')).map(({ name }) => name);
    for (const remove of [
        ({ s, id, cookie }) => s.request(`/konto/koder/${id}/slet`, { cookie, data: { confirm: '1' } }),
        async ({ s, cookie }) => {
            await s.setSubscription('canceled');
            return s.request('/konto/slet', { cookie, data: { confirm: '1' } });
        }
    ]) {
        const s = await startService(t);
        const cookie = await s.subscriber();
        const { id, slug } = await s.createCode(cookie, BAD);
        await admin(s, 'flag', slug, 'Under vurdering');
        await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: CLEAN } });
        await s.request(`/k/${slug}`);
        assert.deepEqual(everywhere(s), ['warnings']);
        // Everything that is kept, so nothing about who scanned.
        assert.deepEqual({ ...s.db.prepare('SELECT * FROM warnings').get() }, { code_id: id, target: BAD, state_by: 'admin', state_reason: 'Under vurdering' });
        assert.equal((await remove({ s, id, cookie })).status, 303);
        assert.equal(s.db.prepare('SELECT count(*) AS n FROM codes').get().n, 0);
        assert.deepEqual(everywhere(s), []);
    }
    const page = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const [file, ...texts] of [
        ['privatlivspolitik.html', /<li>de adresser, en kode har fået en advarsel for, og grunden/, /husker vi den adresse, advarslen gjaldt[^<]*når koden eller kontoen bliver slettet/],
        ['en/privacy-policy.html', /<li>the addresses a code has had a warning for, and the reason/, /remember the address the warning was about[^<]*when the code or the account is deleted/]
    ]) for (const text of texts) assert.match(page(file), text, file);
});

test('warning page: a warning from Google comes with the notice its terms ask for, and ours does not', async t => {
    const code = await start(t);
    await warnedByGoogle(code);
    for (const [lang, limits] of [['da', /kan ikke garantere, at oplysningerne er fuldstændige og fejlfri/], ['en', /cannot guarantee that its information is comprehensive and error-free: some risky sites may not be identified, and some safe sites may be identified in error/]]) {
        const { text } = await code.scan(lang);
        assert.match(text, limits);
        assert.match(text, /Advisory provided by Google/);
    }
    await warnedByPerson(code);
    assert.doesNotMatch((await code.scan()).text, /Google/);
});

test('the owner is told the same about the address as a visitor', async t => {
    const { s, slug, save, scan } = await start(t);
    const id = s.db.prepare('SELECT id FROM codes WHERE slug = ?').get(slug).id;
    const cookie = await s.login('owner@example.com');
    const page = async () => (await s.request(`/konto/koder/${id}`, { cookie })).text;
    await admin(s, 'flag', slug, 'x');
    assert.match(await page(), /Destinationen er markeret/);
    for (const target of ['https://shop.example.net/?1', CLEAN]) {
        await save(target);
        const text = await page();
        assert.match(text, /på grund af en anden adresse, den har ført til\. Den, der scanner, ser først en advarsel\. Advarslen bliver stående/);
        assert.doesNotMatch(text, /Destinationen er markeret/);
    }
    assert.match((await scan()).text, /Vi kan ikke sige, om den nye er sikker/);
});

test('admin: release says which address it releases, and refuses when it is not the one that was shown', async t => {
    const { s, slug, save, row } = await start(t);
    const lines = [];
    const command = (...args) => run(s.db, args, { config: s.config, send: s.send, now: s.now, print: line => lines.push(line) });
    await admin(s, 'flag', slug, 'x');
    await save(CLEAN);
    await command('show', slug);
    const [, mark] = lines.join('\n').match(/Mark of this address: ([0-9a-f]{16})$/m);
    await save(BAD);
    await admin(s, 'release', slug);
    // The owner has changed the address since: neither command may judge the one nobody has seen.
    for (const args of [[], [mark], [mark.slice(0, 8)]]) await assert.rejects(command('release', slug, ...args), /Nothing is released[^]*https:\/\/shop\.example\.net\//);
    for (const [name, refused] of [['flag', /Nothing is flagged[^]*https:\/\/shop\.example\.net\//], ['block', /Nothing is blocked[^]*https:\/\/shop\.example\.net\//]]) {
        for (const args of [[], ['x'], [mark, 'x']]) await assert.rejects(command(name, slug, ...args), refused);
        await assert.rejects(command(name, slug, s.markOf(slug)), /reason/);
    }
    assert.equal(row().state, 'active');
    await admin(s, 'flag', slug, 'x');
    await save(CLEAN);
    await command('release', slug, mark);
    assert.equal(lines.at(-1), `${slug} redirects again to\n${CLEAN}`);
    assert.equal(row().state, 'active');
});

test('an address a person has marked cannot be used in another code', async t => {
    const code = await start(t, { MAX_CODES: '9' });
    const { s, slug } = code;
    await admin(s, 'flag', slug, 'x');
    const cookie = await s.login('owner@example.com');
    const make = target => s.request('/konto/koder', { cookie, data: { name: 'ny', target } });
    for (const target of [BAD, SAME[0], SAME[5]]) assert.equal((await make(target)).status, 400, target);
    assert.equal((await make('https://shop.example.net/andet')).status, 303, 'other people may share the host');
    await admin(s, 'release', slug);
    assert.equal((await make(BAD)).status, 303);
    await warnedByGoogle(code);
    s.threats.clear();
    s.time += 60 * 60 * 1000;
    assert.equal((await make(BAD)).status, 303, 'what Google said before does not count when it now finds the address clean');
});

test('the mail about an automatic warning does not hold the address', async t => {
    const code = await start(t);
    await warnedByGoogle(code);
    const mail = JSON.stringify(code.s.mails.at(-1));
    assert.match(mail, new RegExp(code.slug));
    assert.doesNotMatch(mail, /example\.net/);
});

test('a page marked by mistake can be released after the code has left it, and is free when the code is gone', async t => {
    const { s, slug, save, scan, row } = await start(t, { MAX_CODES: '9' });
    const cookie = await s.login('owner@example.com');
    const make = target => s.request('/konto/koder', { cookie, data: { name: 'ny', target } });
    const lines = [];
    const command = (...args) => run(s.db, args, { config: s.config, send: s.send, now: s.now, print: line => lines.push(line) });
    const other = await s.createCode(cookie, BAD);
    await admin(s, 'flag', slug, 'fejl');
    await save(CLEAN);
    assert.equal((await make(BAD)).status, 400);
    // A code that leads there already works and can be renamed, but no other one can be moved there.
    assert.equal((await s.request(`/k/${other.slug}`)).location, BAD);
    assert.equal((await s.request(`/konto/koder/${other.id}`, { cookie, data: { name: 'nyt navn', target: BAD } })).status, 303);

    const third = await s.createCode(cookie, 'https://example.org/');
    for (const target of [BAD, SAME[0]]) assert.equal((await s.request(`/konto/koder/${third.id}`, { cookie, data: { name: 'x', target } })).status, 400);
    assert.equal((await s.request(`/k/${third.slug}`)).location, 'https://example.org/');

    await command('show', slug);
    const mark = lines.join('\n').match(/Earlier warning \(admin: fejl\) at https:\/\/shop\.example\.net\/\nMark of that address: ([0-9a-f]{16})$/m)[1];
    await command('release', slug, mark);
    assert.match(lines.at(-1), /forgotten for\nhttps:\/\/shop\.example\.net\/\n.* is still flagged and leads to\nhttps:\/\/example\.com\/ren/);
    assert.equal((await make(BAD)).status, 303);
    assert.equal(row().state, 'flagged', 'the code itself is judged for its own address');
    assert.equal((await scan()).location, null);
    await assert.rejects(command('release', slug, mark), /Nothing is released/, 'only once');

    await admin(s, 'release', slug);
    await admin(s, 'flag', slug, 'igen');
    assert.equal((await make(CLEAN)).status, 400);
    const { id } = s.db.prepare('SELECT id FROM codes WHERE slug = ?').get(slug);
    assert.equal((await s.request(`/konto/koder/${id}/slet`, { cookie, data: { confirm: '1' } })).status, 303);
    assert.equal((await make(CLEAN)).status, 303, 'the warning went with the code');

    const theirs = await s.login('other@example.com');
    s.billing.setFree(s.db.prepare("SELECT id FROM accounts WHERE email = 'other@example.com'").get().id, true);
    await admin(s, 'flag', (await s.createCode(theirs, 'https://example.org/')).slug, 'x');
    assert.equal((await make('https://example.org/')).status, 400);
    assert.equal((await s.request('/konto/slet', { cookie: theirs, data: { confirm: '1' } })).status, 303);
    assert.equal((await make('https://example.org/')).status, 303, 'the warning went with the account');
});

test('admin: the mark of the same page written in another way releases the code itself', async t => {
    const { s, slug, save, scan } = await start(t);
    await admin(s, 'flag', slug, 'x');
    const mark = s.markOf(slug);
    await save(SAME[0]);
    await run(s.db, ['release', slug, mark], { config: s.config, send: s.send, now: s.now, print: () => {} });
    assert.equal((await scan()).location, SAME[0]);
});

test('an address a person has released for a code can still be saved there when it is marked in another one', async t => {
    const { s, slug, save } = await start(t);
    const cookie = await s.login('owner@example.com');
    await admin(s, 'flag', slug, 'x');
    await admin(s, 'release', slug);
    const other = await s.createCode(cookie, BAD);
    await admin(s, 'flag', other.slug, 'x');
    for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
});

test('a block of the wrong address can be undone, and does not lock other codes that lead there', async t => {
    const { s, slug, save, row } = await start(t);
    const cookie = await s.login('owner@example.com');
    const other = await s.createCode(cookie, BAD);
    const change = (code, target) => s.request(`/konto/koder/${code.id}`, { cookie, data: { name: 'nyt navn', target } });
    await admin(s, 'block', slug, 'fejl');
    assert.notEqual(await save(CLEAN), 303, 'a blocked code cannot leave its address, so its mark is always at hand');
    assert.equal(s.db.prepare('SELECT target FROM codes WHERE slug = ?').get(slug).target, BAD);
    assert.equal((await change(other, BAD)).status, 303);
    assert.equal((await change(other, CLEAN)).status, 303);
    assert.equal((await change(other, BAD)).status, 400);
    await admin(s, 'release', slug);
    assert.equal(row().state, 'active');
    assert.equal((await change(other, BAD)).status, 303);
});
