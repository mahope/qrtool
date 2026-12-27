'use strict';

// Starts the service's database in a process of its own and cuts it off at one step: `kill` ends the process with
// SIGKILL just before the step, `fail` makes the step fail as on a full disk. A step is every call that changes a file.
// Run by service-migration, service-restore and service-step: node test/helpers/cut.js <kill|fail|wait> <step> <file> [copy]
// With `wait` nothing is cut off, and the process stays until its input ends.
if (require.main === module && process.argv.length > 2) { // `node --test` starts every file in this folder
    const fs = require('node:fs');
    const { DatabaseSync } = require('node:sqlite');
    const [, , way, at, file, copy] = process.argv;
    let step = 0;
    const before = name => {
        step += 1;
        if (way === 'wait' || step !== Number(at)) return;
        console.log(`cut at ${step}: ${name}`);
        if (way === 'kill') process.kill(process.pid, 'SIGKILL');
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    };
    for (const name of ['renameSync', 'linkSync', 'copyFileSync', 'writeFileSync', 'fsyncSync', 'rmSync']) {
        const real = fs[name];
        fs[name] = (...args) => {
            if (name !== 'rmSync' || fs.existsSync(args[0])) before(name);
            return real(...args);
        };
    }
    const { exec, prepare } = DatabaseSync.prototype;
    DatabaseSync.prototype.exec = function (sql) {
        // A database that cannot roll back is not a full disk.
        if (sql !== 'ROLLBACK' && !/^PRAGMA busy_timeout = \d+$/.test(sql)) before(sql.slice(0, 40));
        return exec.call(this, sql);
    };
    DatabaseSync.prototype.prepare = function (sql) {
        if (/^VACUUM/.test(sql)) before(sql);
        return prepare.call(this, sql);
    };
    const { claimDatabase } = require('../../service/database-files');
    const { RUNS_ON, openDatabase } = require('../../service/db');
    const log = line => console.log(line);
    try {
        const claim = claimDatabase(file, { copy, runsOn: RUNS_ON, log });
        const db = openDatabase(file, { log });
        console.log('open');
        if (way === 'wait') {
            process.stdin.on('end', () => { db.close(); claim.close(); }).resume();
        } else {
            db.close();
            claim.close();
        }
    } catch (error) {
        console.log(`stopped: ${error.message}`);
        process.exitCode = 1;
    }
}
