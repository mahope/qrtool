'use strict';

// The way back (reserve/) is the edition that ran in production, and has to stay it: a change there by mistake would only show on the day
// the new edition fails. Undoing reserve/changes.patch must give every file of the commit it is made from.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const RESERVE = path.join(ROOT, 'reserve');
const ABOUT = ['README.md', 'changes.patch', 'origin.json'];
const { commit, files } = JSON.parse(fs.readFileSync(path.join(RESERVE, 'origin.json'), 'utf8'));
const patch = fs.readFileSync(path.join(RESERVE, 'changes.patch'), 'utf8');
const hashOf = bytes => crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const namesIn = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(one => one.isFile())
    .map(one => path.relative(dir, path.join(one.parentPath, one.name)).split(path.sep).join('/')).sort();

// What is left when the patch is undone: name -> hash.
function undone(t, change = () => {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-reserve-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.cpSync(RESERVE, dir, { recursive: true });
    for (const name of ABOUT) fs.rmSync(path.join(dir, name));
    change(dir);
    const { status, stderr } = spawnSync('git', ['apply', '-R', '-p1', '--whitespace=nowarn', path.join(RESERVE, 'changes.patch')], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) } });
    return status ? stderr : Object.fromEntries(namesIn(dir).map(name => [name, hashOf(fs.readFileSync(path.join(dir, name)))]));
}

test('reserve: it is the commit of the way back, apart from what changes.patch says', t => {
    assert.deepEqual(undone(t), files);
});

test('reserve: that finds a file that is changed, added or missing', t => {
    const one = dir => path.join(dir, 'service/billing.js');
    assert.notDeepEqual(undone(t, dir => fs.appendFileSync(one(dir), '\n')), files);
    assert.notDeepEqual(undone(t, dir => fs.writeFileSync(path.join(dir, 'service/new.js'), '')), files);
    assert.notDeepEqual(undone(t, dir => fs.rmSync(one(dir))), files);
    assert.notDeepEqual(undone(t, dir => fs.appendFileSync(path.join(dir, 'service/app.js'), '// more\n')), files); // one that the patch also changes
});

test('reserve: origin.json is what git has for that commit', t => {
    const { status, stdout } = spawnSync('git', ['ls-tree', '-r', commit], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
    if (status) return t.skip('the commit is not in this copy of the repository');
    const there = Object.fromEntries(stdout.trim().split('\n').map(line => line.split(/[ \t]/)).map(([, , hash, ...name]) => [name.join(' '), hash]));
    for (const [name, hash] of Object.entries(files)) assert.equal(there[name], hash, name);
    const all = Object.keys(there).filter(name => name.startsWith('service/') && !name.startsWith('service/Dockerfile'));
    assert.deepEqual(Object.keys(files).filter(name => name.startsWith('service/')).sort(), all.sort());
});

test('reserve: the patch touches only the files it has a reason for', () => {
    const touched = [...patch.matchAll(/^\+\+\+ b\/(\S+)$/gm)].map(([, name]) => name);
    assert.deepEqual(touched.sort(), ['admin.js', 'app.js', 'database-files.js', 'db.js', 'leaving.js', 'server.js'].map(name => `service/${name}`));
    // Never a migration: the reserve is not to bring the database anywhere.
    assert.doesNotMatch(patch, /^[-+].*\b(CREATE|ALTER|DROP) /m);
});
