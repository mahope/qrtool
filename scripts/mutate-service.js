#!/usr/bin/env node
'use strict';

// Mutation test of the payment, login and code paths in service/: puts one
// small fault at a time into a copy of the code and checks that the service
// tests notice. Use it to compare the tests before and after a change.
//
//   node scripts/mutate-service.js             test this checkout
//   node scripts/mutate-service.js <checkout>  test another one, e.g. a worktree of an older commit
//
// The checkout itself is never changed. A run takes minutes, so it is not
// part of `npm test` or CI. Method and reading: docs/mutation-test.md.
//
// Do not name this file *-test.js: `node --test` would run it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const FLOWS = {
    'billing.js': 'payment',
    'stripe.js': 'payment',
    'revenuecat.js': 'payment',
    'logins.js': 'login',
    'accounts.js': 'codes and account'
};

// Changing this list or FLOWS changes the number of faults, and then new
// results cannot be compared with the old ones in docs/mutation-test.md.
const OPERATORS = [
    [/ && /g, ' || '],
    [/ \|\| /g, ' && '],
    [/ === /g, ' !== '],
    [/ !== /g, ' === '],
    [/ > /g, ' >= '],
    [/ >= /g, ' > '],
    [/ < /g, ' <= '],
    [/ <= /g, ' < '],
    [/\bif \(!/g, 'if (!!'],
    [/\bif \((?!!)/g, 'if (!'],
    // SQL in template strings
    [/ AND /g, ' OR '],
    [/ OR (?!IGNORE)/g, ' AND '],
    [/ = 0 /g, ' = 1 '],
    [/ = 1 /g, ' = 0 '],
    [/ DESC/g, ' ASC'],
    [/\? 1 : 0/g, '? 0 : 1'],
    [/: true/g, ': false'],
    // Leave out a whole call with a side effect
    [/^(\s+)(?:await )?(?:sendEnded|syncStore|syncSubscription|setSyncDue\.run|remove|write)\(.*;$/g, '$1;']
];

// Fastest first: a group runs only when the ones before it caught nothing.
const TEST_GROUPS = [['billing', 'account', 'api', 'codes'], ['revenuecat'], ['abuse']];
const WORKERS = 4;
const TIMEOUT_MS = 30_000;

// One entry per operator match. Comment lines, require lines and trailing
// comments are left alone.
function mutantsOf(source) {
    const mutants = [];
    source.split('\n').forEach((line, index) => {
        if (/^\s*(\/\/|--)/.test(line) || /require\(/.test(line)) return;
        const code = line.replace(/ \/\/ .*$/, '');
        for (const [pattern, replacement] of OPERATORS) {
            for (const match of code.matchAll(pattern)) {
                const changed = match[0].replace(new RegExp(pattern.source), replacement);
                const to = line.slice(0, match.index) + changed + line.slice(match.index + match[0].length);
                mutants.push({ line: index + 1, from: line, to });
            }
        }
    });
    return mutants;
}

// Stops at the first failing test: one is enough to call the fault caught.
function runTests(cwd, names) {
    return new Promise(resolve => {
        const files = names.map(name => `test/service-${name}.test.js`);
        const child = spawn(process.execPath, ['--test', '--test-isolation=none', '--test-reporter=tap', ...files], {
            cwd,
            stdio: ['ignore', 'pipe', 'ignore'],
            // A stopped run leaves its databases behind; here they go with the copy.
            env: { ...process.env, TMPDIR: path.join(cwd, 'tmp') }
        });
        let status = null;
        let output = '';
        const stop = reason => {
            status ??= reason;
            child.kill('SIGKILL');
        };
        const timer = setTimeout(() => stop('timeout'), TIMEOUT_MS);
        child.stdout.setEncoding('utf8').on('data', chunk => {
            output += chunk;
            if (/^\s*not ok /m.test(output)) stop('killed');
            output = output.slice(output.lastIndexOf('\n') + 1);
        });
        child.on('close', code => {
            clearTimeout(timer);
            resolve(status ?? (code === 0 ? 'survived' : 'killed'));
        });
    });
}

// service/ and test/ are copied; the rest is only read, so links are enough.
function copyCheckout(checkout, target) {
    fs.mkdirSync(path.join(target, 'tmp'), { recursive: true });
    for (const entry of fs.readdirSync(checkout)) {
        if (entry === '.git' || entry === 'tmp') continue;
        const from = path.join(checkout, entry);
        const to = path.join(target, entry);
        if (entry === 'service' || entry === 'test') fs.cpSync(from, to, { recursive: true });
        else fs.symlinkSync(from, to);
    }
}

function count(mutants, key) {
    const table = {};
    for (const mutant of mutants) {
        const row = table[mutant[key]] ??= { faults: 0, killed: 0, timeout: 0, survived: 0 };
        row.faults++;
        row[mutant.status]++;
    }
    return table;
}

async function main() {
    const checkout = path.resolve(process.argv[2] || path.join(__dirname, '..'));
    const mutants = Object.entries(FLOWS).flatMap(([file, flow]) =>
        mutantsOf(fs.readFileSync(path.join(checkout, 'service', file), 'utf8')).map(mutant => ({ file, flow, ...mutant })));
    const started = Date.now();
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-mutate-'));
    try {
        const copies = Array.from({ length: WORKERS }, (_, i) => path.join(temp, String(i)));
        for (const copy of copies) copyCheckout(checkout, copy);
        if (await runTests(copies[0], TEST_GROUPS.flat()) !== 'survived') {
            throw new Error('The service tests fail without any fault put in, so the result would mean nothing.');
        }
        console.log(`Testing ${mutants.length} faults in ${checkout}`);
        let next = 0;
        await Promise.all(copies.map(async copy => {
            while (next < mutants.length) {
                const mutant = mutants[next++];
                const file = path.join(copy, 'service', mutant.file);
                const original = fs.readFileSync(file, 'utf8');
                const lines = original.split('\n');
                lines[mutant.line - 1] = mutant.to;
                fs.writeFileSync(file, lines.join('\n'));
                for (const group of TEST_GROUPS) {
                    mutant.status = await runTests(copy, group);
                    if (mutant.status !== 'survived') break;
                }
                fs.writeFileSync(file, original);
            }
        }));
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }

    console.table(count(mutants, 'flow'));
    console.table(count(mutants, 'file'));
    const survivors = mutants.filter(mutant => mutant.status === 'survived');
    for (const { file, line, from, to } of survivors) {
        console.log(`service/${file}:${line}\n  - ${from.trim()}\n  + ${to.trim()}`);
    }
    const caught = mutants.length - survivors.length;
    console.log(`Caught ${caught} of ${mutants.length} (${(100 * caught / mutants.length).toFixed(1)} %) in ${Math.round((Date.now() - started) / 1000)} s`);
}

module.exports = { FLOWS, mutantsOf };

if (require.main === module) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
