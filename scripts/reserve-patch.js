#!/usr/bin/env node
'use strict';

// Writes reserve/changes.patch (and reserve/origin.json): how the way back in reserve/ differs from the commit it is made from. The test
// test/reserve.test.js undoes the patch and compares every file with that commit, so nothing else can change unseen.
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const COMMIT = 'e19d7863fa64a5b4e5e6201389b0e58373477935';
const PARTS = ['service', 'lib/qrcode.js', 'fonts/schibsted-grotesk-latin.woff2', 'icon.svg'];
const ROOT = path.join(__dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, maxBuffer: 1 << 28 });

const files = {};
for (const line of git('ls-tree', '-r', COMMIT, '--', ...PARTS).toString().trim().split('\n')) {
    const [, hash, name] = /^\d+ blob (\w+)\t(.*)$/.exec(line);
    if (!name.startsWith('service/Dockerfile')) files[name] = hash; // it is built with the one in ../service
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-reserve-'));
try {
    for (const name of Object.keys(files)) {
        fs.mkdirSync(path.join(dir, 'a', path.dirname(name)), { recursive: true });
        fs.writeFileSync(path.join(dir, 'a', name), git('show', `${COMMIT}:${name}`));
    }
    for (const part of PARTS) fs.cpSync(path.join(ROOT, 'reserve', part), path.join(dir, 'b', part), { recursive: true });
    const { stdout } = spawnSync('git', ['diff', '--no-index', '--no-prefix', '--no-color', '--no-ext-diff', 'a', 'b'], { cwd: dir, maxBuffer: 1 << 28 }); // it ends with 1 when they differ
    fs.writeFileSync(path.join(ROOT, 'reserve/changes.patch'), stdout);
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
fs.writeFileSync(path.join(ROOT, 'reserve/origin.json'), `${JSON.stringify({ commit: COMMIT, files }, null, 4)}\n`);
