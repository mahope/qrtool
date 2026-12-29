// Writes one line in the CI log that says what the tests ran on: the files, the
// workflows, the packages and the tools. Two runs with the same line ran the
// same tests on the same things, so their answers can be compared. It decides
// nothing itself. See "Hvad prøverne kørte på" in docs/quality-ci.md.
//
// The digest of the runner's image cannot be read from inside the job, so the
// installed system packages and the programs themselves are hashed instead.
// Only versions and hashes are written, never a value from the environment.
//
//   node scripts/ci-fingerprint.mjs     run it last before the tests

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PREFIX = 'ci-fingerprint v1 ';

const sha256 = data => createHash('sha256').update(data).digest('hex');
const run = (root, command, ...args) => execFileSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });

const parts = {
    // The files that were tested. A changed or extra file has no commit to be compared with.
    tree(root) {
        if (run(root, 'git', 'status', '--porcelain').trim()) throw new Error('changed files');
        return run(root, 'git', 'rev-parse', '--verify', 'HEAD^{tree}').trim();
    },
    workflows: root => sha256(run(root, 'git', 'ls-tree', '-r', '--full-tree', 'HEAD', '--', '.forgejo', '.github')),
    lockfile: root => sha256(fs.readFileSync(path.join(root, 'package-lock.json'))),
    arch: () => `${process.platform}-${process.arch}`,
    os: () => sha256(fs.readFileSync('/etc/os-release')),
    packages: root => sha256(run(root, 'dpkg-query', '-W', '-f', '${Package} ${Architecture} ${Version} ${Status}\n').split('\n').sort().join('\n')),
    node: () => `${process.version} ${sha256(fs.readFileSync(process.execPath))}`,
    npm: root => run(root, 'npm', '--version').trim(),
    chrome: (root, env) => sha256(fs.readFileSync(env.CHROME_BIN)),
};

// A part that cannot be read is null, and null is never equal to anything.
export function fingerprint(root = ROOT, env = process.env) {
    return Object.fromEntries(Object.entries(parts).map(([name, read]) => {
        try {
            return [name, read(root, env) || null];
        } catch {
            return [name, null];
        }
    }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(PREFIX + JSON.stringify(fingerprint()));
