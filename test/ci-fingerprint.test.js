'use strict';

// scripts/ci-fingerprint.mjs must change when what the tests ran on changes, and must never write a value it was not asked for.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'ci-fingerprint.mjs');
const load = () => import(pathToFileURL(SCRIPT));

function project(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-fingerprint-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, stdio: 'ignore' });
    const write = (name, text) => {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), text);
    };
    const commit = () => { git('add', '--', '.'); git('commit', '-qm', 'x'); };
    git('init', '-q');
    write('package-lock.json', '{}');
    write('.forgejo/workflows/ci.yml', 'on: push\n');
    write('page.html', 'one');
    write('chrome', 'a browser');
    write('.gitignore', 'machine\n');
    // The two programs that say what the machine has. dpkg-query fills in the format it is given.
    const program = (name, text) => { write(`machine/${name}`, `#!/bin/bash\n${text}\n`); fs.chmodSync(path.join(root, 'machine', name), 0o755); };
    const machine = ({ version = '1.0', status = 'installed', npm = '12.0.1' } = {}) => {
        program('dpkg-query', `sed 's/\${Version}/${version}/; s/\${Status}/${status}/' <<< "$3"`);
        program('npm', `echo ${npm}`);
    };
    machine();
    commit();
    return { root, write, commit, program, machine, env: { PATH: `${path.join(root, 'machine')}:${process.env.PATH}`, CHROME_BIN: path.join(root, 'chrome') } };
}

test('ci-fingerprint: the same files give the same answer, and each change shows where it is', async t => {
    const { fingerprint } = await load();
    const p = project(t);
    const changed = before => {
        const now = fingerprint(p.root, p.env);
        return Object.keys(now).filter(name => now[name] !== before[name]);
    };
    let last = fingerprint(p.root, p.env);
    assert.deepEqual(changed(last), []);
    for (const [name, expected] of [
        ['page.html', ['tree']],
        ['package-lock.json', ['tree', 'lockfile']],
        ['.forgejo/workflows/ci.yml', ['tree', 'workflows']],
        ['.github/actions/x/action.yml', ['tree', 'workflows']],
        ['chrome', ['tree', 'chrome']],
    ]) {
        p.write(name, `changed ${name}`);
        p.commit();
        assert.deepEqual(changed(last), expected, name);
        last = fingerprint(p.root, p.env);
    }
    for (const [other, expected] of [[{ version: '1.1' }, 'packages'], [{ status: 'removed' }, 'packages'], [{ npm: '12.0.2' }, 'npm']]) {
        p.machine(other);
        assert.deepEqual(changed(last), [expected], JSON.stringify(other));
        p.machine();
        assert.deepEqual(changed(last), []);
    }
    assert.ok(Object.values(last).every(Boolean), JSON.stringify(last));
    assert.match(last.node, /^v[\d.]+ [0-9a-f]{64}$/);
});

test('ci-fingerprint: what cannot be read is null, and so is the tree when a file is changed or new', async t => {
    const { fingerprint } = await load();
    const p = project(t);
    assert.match(fingerprint(p.root, p.env).tree, /^[0-9a-f]{40}$/);
    assert.equal(fingerprint(p.root, { PATH: p.env.PATH }).chrome, null);
    p.program('dpkg-query', 'echo half; exit 1');
    assert.equal(fingerprint(p.root, p.env).packages, null);
    p.write('new.html', 'not in the commit');
    assert.equal(fingerprint(p.root, p.env).tree, null);
    fs.rmSync(path.join(p.root, 'new.html'));
    fs.rmSync(path.join(p.root, 'package-lock.json'));
    const { tree, lockfile } = fingerprint(p.root, p.env);
    assert.deepEqual([tree, lockfile], [null, null]);
});

test('ci-fingerprint: writes one line with versions and hashes only', () => {
    const out = execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, SECRET_TOKEN: 'not-to-be-seen' } });
    const [, json] = /^ci-fingerprint v1 (\{.*\})\n$/.exec(out);
    const parts = JSON.parse(json);
    assert.deepEqual(Object.keys(parts), ['tree', 'workflows', 'lockfile', 'arch', 'os', 'packages', 'node', 'npm', 'chrome']);
    for (const [name, value] of Object.entries(parts)) {
        // On the runner everything can be read, but not the tree while other tests have files here.
        if (process.env.GITHUB_ACTIONS && name !== 'tree') assert.ok(value, `${name} could not be read`);
        if (value !== null) assert.match(value, /^(v[\d.]+ )?([0-9a-f]{40}|[0-9a-f]{64})$|^[\d.]+$|^[a-z\d]+-[a-z\d]+$/, name);
    }
});
