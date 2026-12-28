'use strict';

// scripts/deploy-service.js against a Dokploy that is only this file. It is cut off at every request, in every way, and afterwards the order
// must be stop-first again or the script must have said that it may not be. No build may begin before createEnvFile is known to be off.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');

const SCRIPT = path.join(__dirname, '../scripts/deploy-service.js');
const [KEY, SECRET] = ['key-of-dokploy', 'sk_live_never_shown'];
const NEVER = 60_000;
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });

function app(change) {
    return {
        applicationId: 'app1', sourceType: 'gitea', giteaBranch: 'drift/dynamisk-44c11656', buildType: 'dockerfile', dockerfile: 'service/Dockerfile', replicas: 1, autoDeploy: false, applicationStatus: 'done',
        command: null, args: null, healthCheckSwarm: null, modeSwarm: null, stopGracePeriodSwarm: null, restartPolicySwarm: null, dockerContextPath: '.', dockerBuildStage: null, createEnvFile: true, env: `STRIPE_SECRET_KEY=${SECRET}\nDATABASE_PATH=/data/qrtool.db\nPORT=3000`,
        updateConfigSwarm: { Parallelism: 1, Order: 'stop-first', FailureAction: 'rollback', Monitor: 30_000_000_000 }, rollbackConfigSwarm: null, ...change
    };
}

// on(name, n): what happens to the nth request, counted from 1. { before, after }: called before and after it is carried out. { status }: it is not
// carried out. { lateMs }: it is carried out after so long, and never answered. show(app): what a read gives.
async function dokploy(t, { change, on = () => ({}), show = one => one, build = 30, listed = 30 } = {}) {
    const one = { app: app(change), deployments: [{ deploymentId: 'old', status: 'done' }], calls: [], builds: [], faults: [] };
    let queue = [];
    const server = http.createServer(async (req, res) => {
        let body = '';
        for await (const part of req) body += part;
        body = body && JSON.parse(body);
        const name = new URL(req.url, 'http://x').pathname.slice(5);
        assert.equal(req.headers['x-api-key'], KEY);
        one.calls.push(name);
        const what = on(name, one.calls.length, body) ?? {};
        const act = () => {
            if (name === 'application.update') {
                if (body.createEnvFile) one.faults.push('createEnvFile was turned on');
                const { applicationId, ...fields } = body;
                Object.assign(one.app, fields);
                return true;
            }
            if (name === 'application.deploy') {
                const job = setTimeout(() => {
                    const made = { deploymentId: `new${one.builds.length}`, status: 'running' };
                    one.builds.push({ order: one.app.updateConfigSwarm.Order, branch: one.app.giteaBranch, dockerfile: one.app.dockerfile, envFile: one.app.createEnvFile });
                    one.deployments.unshift(made);
                    setTimeout(() => { made.status = what.ends ?? 'done'; }, build).unref();
                }, listed).unref();
                queue.push(job);
                return undefined;
            }
            if (name === 'application.cleanQueues') return queue.splice(0).forEach(clearTimeout);
            if (name === 'deployment.all') return one.deployments;
            return show(one.app, one.calls.length);
        };
        await what.before?.();
        if (what.status) return res.writeHead(what.status).end(JSON.stringify({ message: SECRET }));
        if (what.lateMs) return setTimeout(act, what.lateMs).unref();
        const answer = JSON.stringify(act());
        await what.after?.();
        res.setHeader('Content-Type', 'application/json').end(answer);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    one.url = `http://127.0.0.1:${server.address().port}`;
    one.start = (...args) => {
        const child = spawn(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, DOKPLOY_URL: one.url, DOKPLOY_API_KEY: KEY, DOKPLOY_APP: 'app1', DEPLOY_SCALE: '0.02', DEPLOY_ASK_MS: '10000', DEPLOY_NOW: '2027-01-04T10:00:00Z', ...one.env } });
        const run = { child, said: '' };
        for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { run.said += data; });
        const limit = setTimeout(() => child.kill('SIGKILL'), 30_000);
        run.ended = once(child, 'close').then(([code, signal]) => { clearTimeout(limit); return { code: signal || code, said: run.said }; });
        return run;
    };
    one.run = (...args) => one.start(...args).ended;
    // Whatever happened: this holds.
    one.check = (what, { code, said }) => {
        assert.deepEqual(one.faults, [], what);
        for (const { envFile } of one.builds) assert.equal(envFile, false, `${what}: it built with createEnvFile on`);
        assert.doesNotMatch(said, new RegExp(`${KEY}|${SECRET}`), what);
        if (code === 3) assert.match(said, /!!! .*(perhaps still start-first|PERHAPS STILL start-first)/, what);
        else assert.equal(one.app.updateConfigSwarm.Order, 'stop-first', `${what}: ended with ${code}\n${said}`);
    };
    return one;
}
const names = ({ calls }) => calls.map(name => name.split('.')[1]);

test('deploy: the first change is one request, and the order is back as soon as the deployment has begun', async t => {
    const one = await dokploy(t);
    const ended = await one.run('first', '--go');
    assert.equal(ended.code, 0, ended.said);
    one.check('first', ended);
    assert.deepEqual(one.builds, [{ order: 'start-first', branch: 'release/dynamisk-step1-no-gap', dockerfile: 'service/Dockerfile.guarded', envFile: false }]);
    assert.deepEqual(names(one).slice(0, 5), ['one', 'all', 'update', 'one', 'deploy']);
    assert.equal(one.app.createEnvFile, false);
    assert.equal(one.app.updateConfigSwarm.FailureAction, 'rollback');
    assert.deepEqual([one.app.rollbackConfigSwarm.Order, one.app.rollbackConfigSwarm.FailureAction], ['stop-first', 'pause']);
});

test('deploy: a later one never has start-first, and turns createEnvFile off too', async t => {
    const one = await dokploy(t, { change: { dockerfile: 'service/Dockerfile.guarded' } });
    const ended = await one.run('later', '--go');
    assert.equal(ended.code, 0, ended.said);
    one.check('later', ended);
    assert.deepEqual(one.builds.map(({ order }) => order), ['stop-first']);
    const never = await dokploy(t);
    assert.match((await never.run('later', '--go')).said, /use first/);
    assert.deepEqual(names(never), ['one', 'all']);
});

test('deploy: a new one is only started beside one that can hand over to it, and the order is put back', async t => {
    const with_ = giteaBranch => ({ change: { dockerfile: 'service/Dockerfile.guarded', giteaBranch } });
    const one = await dokploy(t, with_('release/dynamisk-step1-no-gap'));
    const ended = await one.run('beside', '--go');
    assert.equal(ended.code, 0, ended.said);
    one.check('beside', ended);
    assert.deepEqual(one.builds.map(({ order }) => order), ['start-first']);
    for (const [branch, ...to] of [['release/dynamisk-step1-starter'], ['drift/dynamisk-44c11656'], ['release/dynamisk-step1-no-gap', 'release/dynamisk-step1-starter']]) {
        const cannot = await dokploy(t, with_(branch));
        const refused = await cannot.run('beside', ...to, '--go');
        assert.equal(refused.code, 1);
        assert.match(refused.said, /cannot hand over: use later/);
        assert.deepEqual(names(cannot), ['one', 'all']);
    }
});

test('deploy: without --go, and when something is in the way, nothing is written', async t => {
    const cases = [[{}, ['check'], 0, /nothing is in the way/], [{}, ['first'], 0, /Add --go/], [{}, ['first', 'master', '--go'], 2, /Only these/], [{}, ['first', 'drift/dynamisk-44c11656', '--go'], 2, /Only these/],
        ...[[{ command: 'node service/server.js' }, /command/], [{ healthCheckSwarm: { Test: [] } }, /healthCheckSwarm/], [{ replicas: 2 }, /replica/], [{ autoDeploy: true }, /autoDeploy/], [{ applicationStatus: 'running' }, /under way/],
            [{ updateConfigSwarm: null }, /Order is not/], [{ updateConfigSwarm: { Order: 'start-first' } }, /Order is not/], [{ env: 'PORT=8080' }, /PORT/], [{ env: 'PORT=${{environment.PORT}}' }, /PORT/], [{ env: 'PORT=30001' }, /PORT/], [{ env: 'DATABASE_PATH=/data/new.db' }, /DATABASE_PATH/],
            [{ restartPolicySwarm: { Condition: 'none' } }, /restartPolicySwarm/], [{ dockerBuildStage: 'build' }, /dockerBuildStage/], [{ dockerContextPath: null }, /dockerContextPath/], [{ dockerContextPath: 'service' }, /dockerContextPath/], [{ env: `STARTER_SCALE=1\nA=${SECRET}` }, /STARTER_SCALE/], [{ stopGracePeriodSwarm: 5e9 }, /stopGrace/]
        ].map(([change, why]) => [change, ['first', '--go'], 1, why])];
    await Promise.all(cases.map(async ([change, args, code, why]) => {
        const one = await dokploy(t, { change });
        const ended = await one.run(...args);
        assert.equal(ended.code, code, ended.said);
        assert.match(ended.said, why);
        assert.ok(!names(one).some(name => ['update', 'deploy'].includes(name)), ended.said);
        assert.doesNotMatch(ended.said, new RegExp(SECRET));
    }));
    const night = await dokploy(t);
    night.env = { DEPLOY_NOW: '2027-01-04T02:20:00Z' };
    assert.match((await night.run('first', '--go')).said, /at night/);
});

// The requirement: createEnvFile is off and read again before any build, on the way out and on the way back.
for (const command of ['first', 'beside', 'later']) for (const [name, options, code] of [
    ['is still on', { show: one => ({ ...one, createEnvFile: true }) }, 3],
    ['is missing from the answer', { show: ({ createEnvFile, ...one }, nth) => (nth > 1 ? one : { ...one, createEnvFile }) }, 3],
    ['is missing from the first answer too', { show: ({ createEnvFile, ...one }) => one }, 1],
    ['cannot be read', { on: (what, nth) => (what === 'application.one' && nth > 1 ? { status: 500 } : {}) }, 3],
    ['could not be read once', { on: (what, nth) => (what === 'application.one' && nth === 4 ? { status: 500 } : {}) }, 1]
]) test(`deploy: ${command} does not build when createEnvFile ${name}`, async t => {
    const one = await dokploy(t, { change: { dockerfile: 'service/Dockerfile.guarded', giteaBranch: 'release/dynamisk-step1-no-gap' }, ...options });
    const ended = await one.run(command, '--go');
    assert.equal(ended.code, code, ended.said);
    assert.ok(!names(one).includes('deploy'), ended.said);
    assert.deepEqual(one.builds, []);
    assert.deepEqual(one.faults, []);
    assert.equal(one.app.updateConfigSwarm.Order, 'stop-first');
});

test('deploy: a build that fails, and a deployment that never comes, leave the order as it was', async t => {
    const bad = await dokploy(t, { on: name => (name === 'application.deploy' ? { ends: 'error' } : {}) });
    const failed = await bad.run('first', '--go');
    assert.equal(failed.code, 1);
    assert.match(failed.said, /the deployment is error/);
    bad.check('a failed build', failed);
    const slow = await dokploy(t, { listed: NEVER });
    const never = await slow.run('first', '--go');
    assert.equal(never.code, 1);
    assert.match(never.said, /did not come in the list/);
    assert.ok(names(slow).includes('cleanQueues'));
    slow.check('never listed', never);
});

// Every request of an ordinary run, and those that put the order back.
const REQUESTS = 9;
const WAYS = {
    'SIGTERM before it': { signal: 'SIGTERM', when: 'before' }, 'SIGINT after it': { signal: 'SIGINT', when: 'after' }, 'SIGHUP before it': { signal: 'SIGHUP', when: 'before' },
    'SIGKILL before it': { signal: 'SIGKILL', when: 'before' }, 'SIGKILL after it': { signal: 'SIGKILL', when: 'after' },
    'error 500': { fault: { status: 500 } }, 'error 403': { fault: { status: 403 } }, 'no answer, and it is carried out later': { fault: { lateMs: 700 }, ask: '500' }, 'no answer at all': { fault: { lateMs: NEVER }, ask: '500' }
};
for (const [name, { signal, when, fault, ask }] of Object.entries(WAYS)) test(`deploy: cut off at each request: ${name}`, { timeout: 60_000 }, async t => {
    await Promise.all(Array.from({ length: REQUESTS }, async (_, index) => {
        const nth = index + 1;
        let run = null;
        const one = await dokploy(t, { on: (what, n) => (n !== nth ? {} : fault ?? { [when]: async () => { run.child.kill(signal); await wait(50); } }) });
        if (ask) one.env = { DEPLOY_ASK_MS: ask };
        run = one.start('first', '--go');
        const ended = await run.ended;
        const what = `request ${nth}`;
        if (signal === 'SIGKILL') {
            assert.equal(ended.code, 'SIGKILL', what);
            const mended = await one.run('repair');
            assert.equal(mended.code, 0, `${what}: ${mended.said}`);
            one.check(what, mended);
        } else {
            assert.ok([0, 1].includes(ended.code), `${what}: ${ended.code}\n${ended.said}`);
            // A write that comes late must not have won.
            if (fault?.lateMs === 700) await wait(400);
            one.check(what, ended);
            // Whoever reads that nothing happened would go on, beside a build.
            if (ended.code === 1 && one.builds.length) assert.match(ended.said, /THE DEPLOYMENT (MAY BE UNDER WAY|GOES ON)/, what);
            if (!names(one).includes('deploy')) assert.doesNotMatch(ended.said, /THE DEPLOYMENT/, what);
        }
    }));
});

test('deploy: the first change can be made again after one that was cut off, and says when it is not what is needed', async t => {
    const one = await dokploy(t, { change: { dockerfile: 'service/Dockerfile.guarded', env: 'PORT="3000"\nDATABASE_PATH=/data/qrtool.db', dockerContextPath: './', restartPolicySwarm: { Condition: 'any' } } });
    const ended = await one.run('first', '--go');
    assert.equal(ended.code, 0, ended.said);
    assert.match(ended.said, /already set.*use beside or later/);
    assert.doesNotMatch((await (await dokploy(t)).run('first')).said, /already set/);
});

test('deploy: when the order cannot be put back it says so, and repair does it later', async t => {
    let down = false;
    let mended = false;
    const one = await dokploy(t, { on: (what, nth, body) => { down ||= body?.updateConfigSwarm?.Order === 'stop-first'; return down && !mended ? { status: 502 } : {}; } });
    const ended = await one.run('first', '--go');
    assert.equal(ended.code, 3);
    assert.match(ended.said, /!!! ORDER IS PERHAPS STILL start-first/);
    assert.equal(one.app.updateConfigSwarm.Order, 'start-first');
    assert.equal((await one.run('repair')).code, 3);
    mended = true;
    assert.equal((await one.run('repair')).code, 0);
    assert.equal(one.app.updateConfigSwarm.Order, 'stop-first');
});
