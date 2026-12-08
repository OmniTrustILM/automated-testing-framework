/**
 * timestampingComponents — the role API of the timestamping block: the kind executor sends exactly the agreed kubectl calls
 * through the proven kubeconfig, a failed stop or start is an error naming the role, and a TIER_KIND=local run keeps docker.
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import type { KubectlResult } from '../../utils/keyOnboarding/provision/kubectl';
import { tierIdentity } from '../../utils/regression/tier/kind';
import { kindProofFile, ToolRunner } from '../../utils/regression/tier/kindProof';
import { bringBack, components, OUTAGE_TIMEOUTS, outageRowBudgetMs, restoreBudgetMs, Role } from '../../utils/timestamping/components';

const ok = (stdout = ''): KubectlResult => ({ code: 0, stdout, stderr: '' });
const SEL = { matchLabels: { app: 'x' } }; // every Deployment has one; a pods list read with it finds none in these fakes
const fail = (stderr: string, code = 1): KubectlResult => ({ code, stdout: '', stderr });

interface Fake {
    env: NodeJS.ProcessEnv;
    calls: string[][];
    answer: (args: string[]) => KubectlResult;
    runner: ToolRunner;
}

function kindWorld(testInfo: { outputPath(...p: string[]): string }, withProof = true): Fake {
    const env: NodeJS.ProcessEnv = {
        TIER_KIND: 'kind',
        BASE_URL: 'https://ilm.kind.local:30443',
        KUBECONFIG_PATH: testInfo.outputPath('kubeconfig'),
        REG_STATE_DIR: testInfo.outputPath('state'),
        REG_RUN_ID: 'qa-reg-20261207-100000-ab12',
    };
    if (withProof) {
        fs.mkdirSync(env.REG_STATE_DIR!, { recursive: true });
        fs.writeFileSync(kindProofFile(env), JSON.stringify({
            kubeconfig: env.KUBECONFIG_PATH, context: 'kind-throwaway-ilm', cluster: 'throwaway-ilm', apiPort: 41234, node: 'throwaway-ilm-control-plane',
            runId: env.REG_RUN_ID, tier: tierIdentity(env), at: new Date().toISOString(),
        }));
    }
    const fake: Fake = { env, calls: [], answer: () => ok(), runner: async () => ok() };
    fake.runner = async (args) => {
        expect(args.slice(0, 4), 'every call is pinned').toEqual(['--kubeconfig', env.KUBECONFIG_PATH, '--context', 'kind-throwaway-ilm']);
        const rest = args.slice(4);
        fake.calls.push(rest);
        return fake.answer(rest);
    };
    return fake;
}

const STOP_START: Array<[Role, string[], string[]]> = [
    ['ntp', ['-n', 'ilm', 'scale', 'deployment/ntp', '--replicas=0'], ['-n', 'ilm', 'scale', 'deployment/ntp', '--replicas=1']],
    ['timeQualityMonitor',
        ['-n', 'ilm', 'patch', 'platform', 'ilm', '--type=json', '-p', '[{"op":"add","path":"/spec/core/timeQualityMonitor/enabled","value":false}]'],
        ['-n', 'ilm', 'patch', 'platform', 'ilm', '--type=json', '-p', '[{"op":"add","path":"/spec/core/timeQualityMonitor/enabled","value":true}]']],
    ['cryptographyProvider',
        ['-n', 'ilm', 'patch', 'connector', 'software-cryptography-provider', '--type=merge', '-p', '{"spec":{"replicas":0}}'],
        ['-n', 'ilm', 'patch', 'connector', 'software-cryptography-provider', '--type=merge', '-p', '{"spec":{"replicas":1}}']],
    ['timestampFormatting',
        ['-n', 'ilm', 'patch', 'connector', 'timestamp-formatting-connector', '--type=merge', '-p', '{"spec":{"replicas":0}}'],
        ['-n', 'ilm', 'patch', 'connector', 'timestamp-formatting-connector', '--type=merge', '-p', '{"spec":{"replicas":1}}']],
];

for (const [role, stopArgs, startArgs] of STOP_START) {
    test(`kind: ${role} stops and starts with exactly the agreed call; a failed call names the role`, async ({}, testInfo) => {
        const f = kindWorld(testInfo);
        const c = components(f.env, { kubectl: f.runner });
        expect(c.name).toBe('kind');
        await c.stop(role);
        await c.start(role);
        expect(f.calls).toEqual([stopArgs, startArgs]);
        f.answer = () => fail('Error from server (Forbidden)');
        await expect(c.stop(role)).rejects.toThrow(new RegExp(c.label(role).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        await expect(c.start(role)).rejects.toThrow(/Forbidden/);
    });
}

test('kind: without a kind proof every call throws and nothing reaches kubectl', async ({}, testInfo) => {
    const f = kindWorld(testInfo, false);
    const c = components(f.env, { kubectl: f.runner });
    expect(c.available()).toBe(false);
    await expect(c.stop('ntp')).rejects.toThrow(/no kind proof/);
    await expect(c.state('ntp')).rejects.toThrow(/no kind proof/);
    await expect(c.queues()).rejects.toThrow(/no kind proof/);
    expect(f.calls).toEqual([]);
});

test('kind: NTP and connector states from replicas; a missing object is missing; another error throws', async ({}, testInfo) => {
    const f = kindWorld(testInfo);
    const c = components(f.env, { kubectl: f.runner });
    const deployment = (replicas: number, ready?: number) => ok(JSON.stringify({ spec: { replicas, selector: SEL }, status: ready === undefined ? {} : { readyReplicas: ready } }));
    f.answer = () => deployment(1, 1);
    expect(await c.state('ntp')).toBe('up');
    f.answer = () => deployment(0);
    expect(await c.state('ntp')).toBe('down');
    f.answer = () => deployment(1, 0);
    expect(await c.state('ntp')).toBe('starting');
    f.answer = () => deployment(0, 1);
    expect(await c.state('ntp'), 'scaled down but a pod still ready').toBe('starting');
    f.answer = () => fail('Error from server (NotFound): deployments.apps "ntp" not found');
    expect(await c.state('ntp')).toBe('missing');
    f.answer = () => fail('Unable to connect to the server');
    await expect(c.state('ntp')).rejects.toThrow(/Unable to connect/);
    f.answer = () => deployment(1, 1);
    expect(await c.state('timestampFormatting')).toBe('up');
    expect(f.calls[f.calls.length - 1]).toEqual(['-n', 'ilm', 'get', 'connector', 'timestamp-formatting-connector', '-o', 'json']);
});

test('kind: the monitor is up only when enabled, rolled out and its container ready in Core; down when disabled and rolled out', async ({}, testInfo) => {
    const f = kindWorld(testInfo);
    const c = components(f.env, { kubectl: f.runner });
    let enabled = 'true';
    let containers = ['core', 'time-quality-monitor'];
    let status = { replicas: 1, updatedReplicas: 1, readyReplicas: 1, availableReplicas: 1, observedGeneration: 4 };
    let monitorReady = true;
    let extraPods: object[] = [];
    f.answer = (args) => {
        if (args.includes('platform')) return ok(enabled);
        if (args.includes('deployment')) return ok(JSON.stringify({ items: [{ metadata: { generation: 4 }, spec: { replicas: 1, template: { spec: { containers: containers.map((name) => ({ name })) } } }, status }] }));
        if (args.includes('pods')) return ok(JSON.stringify({ items: [{ metadata: {}, status: { containerStatuses: containers.map((name) => ({ name, ready: name === 'time-quality-monitor' ? monitorReady : true })) } }, ...extraPods] }));
        return fail(`unexpected ${args.join(' ')}`);
    };
    expect(await c.state('timeQualityMonitor')).toBe('up');
    monitorReady = false;
    expect(await c.state('timeQualityMonitor'), 'monitor container not ready').toBe('starting');
    const evicted = { metadata: { name: 'core-evicted' }, status: { phase: 'Failed', containerStatuses: [{ name: 'core', ready: false }, { name: 'time-quality-monitor', ready: false }] } };
    monitorReady = true;
    extraPods = [evicted];
    expect(await c.state('timeQualityMonitor'), 'an evicted Core pod left listed does not hold the monitor back from up').toBe('up');
    extraPods = [];
    monitorReady = false;
    enabled = 'false';
    expect(await c.state('timeQualityMonitor'), 'disabled but the old pod still runs it').toBe('starting');
    containers = ['core'];
    status = { ...status, updatedReplicas: 0 };
    expect(await c.state('timeQualityMonitor'), 'rollout not finished').toBe('starting');
    status = { ...status, updatedReplicas: 1 };
    expect(await c.state('timeQualityMonitor')).toBe('down');
});

test('kind: queues are read in every vhost of the RabbitMQ pod and parsed like docker', async ({}, testInfo) => {
    const f = kindWorld(testInfo);
    const c = components(f.env, { kubectl: f.runner });
    f.answer = (args) => {
        if (args.includes('pods')) return ok('ilm-messaging-server-0');
        if (args.includes('list_vhosts')) return ok(args.includes('--no-table-headers') ? '/\nilm\n' : 'name\n/\nilm\n'); // -q alone keeps the header
        if (args.includes('list_queues') && args[args.indexOf('-p') + 1] === 'ilm') return ok('time-quality.config-request\t0\t1\ncore.events\t2\t1\n');
        if (args.includes('list_queues')) return ok('');
        return fail(`unexpected ${args.join(' ')}`);
    };
    expect(await c.queues(/time-quality/)).toEqual([{ name: 'time-quality.config-request', messages: 0, consumers: 1 }]);
    expect(f.calls[0]).toEqual(['-n', 'ilm', 'get', 'pods', '-l', 'app.kubernetes.io/component=rabbitmq', '-o', 'jsonpath={.items[0].metadata.name}']);
    expect(f.calls).toContainEqual(['-n', 'ilm', 'exec', 'ilm-messaging-server-0', '-c', 'rabbitmq', '--', 'rabbitmqctl', 'list_queues', '-q', '-p', 'ilm', 'name', 'messages', 'consumers']);
    expect(f.calls.filter((a) => a.includes('list_queues') && a[a.indexOf('-p') + 1] === 'name'), 'the header is not a vhost').toEqual([]);
    f.answer = () => fail('error: unable to upgrade connection');
    await expect(c.queues()).rejects.toThrow(/RabbitMQ/);
});

test('kind: notUp lists pods of ilm and ejbca that are not ready, and ignores completed ones', async ({}, testInfo) => {
    const f = kindWorld(testInfo);
    const c = components(f.env, { kubectl: f.runner });
    const pod = (name: string, phase: string, ready: boolean) => ({ metadata: { name }, status: { phase, conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }] } });
    const workload = (kind: string, name: string, replicas: number, ready: number) => ({ kind, metadata: { name }, spec: { replicas }, status: { readyReplicas: ready } });
    let ilmWorkloads = [workload('Deployment', 'core', 1, 1), workload('StatefulSet', 'ilm-messaging-server', 1, 1)];
    f.answer = (args) => {
        if (args.includes('deployments,statefulsets')) return ok(JSON.stringify({ items: args.includes('ejbca') ? [workload('StatefulSet', 'ejbca', 1, 1)] : ilmWorkloads }));
        return ok(JSON.stringify({ items: args.includes('ejbca')
            ? [pod('ejbca-0', 'Running', true)]
            : [pod('core-1', 'Running', true), pod('ntp-1', 'Pending', false), pod('migrate-1', 'Succeeded', false)] }));
    };
    expect(await c.notUp()).toEqual([{ name: 'ilm/ntp-1', state: 'Pending, not ready' }]);
    ilmWorkloads = [...ilmWorkloads, workload('Deployment', 'ntp', 0, 0), workload('Deployment', 'timestamp-formatting-connector', 1, 0)];
    expect(await c.notUp(), 'a workload scaled to 0 or short of ready replicas is not up, even with no pod').toEqual(expect.arrayContaining([
        { name: 'ilm/Deployment/ntp', state: 'scaled to 0' },
        { name: 'ilm/Deployment/timestamp-formatting-connector', state: '0/1 ready' },
    ]));
    ilmWorkloads = [];
    expect(await c.notUp(), 'a namespace without workloads is not up').toContainEqual({ name: 'ilm', state: 'no deployments or statefulsets' });
});

test('kind: waitFor polls until the wanted state and returns the last one when time runs out', async ({}, testInfo) => {
    const f = kindWorld(testInfo);
    const c = components(f.env, { kubectl: f.runner, pollMs: 1 });
    const answers = [JSON.stringify({ spec: { replicas: 0, selector: SEL }, status: { readyReplicas: 1 } }), JSON.stringify({ spec: { replicas: 0, selector: SEL }, status: {} })];
    f.answer = () => ok(answers.length > 1 ? answers.shift()! : answers[0]);
    expect(await c.waitFor('ntp', 'down', 1000)).toBe('down');
    f.answer = () => ok(JSON.stringify({ spec: { replicas: 1 }, status: {} }));
    expect(await c.waitFor('ntp', 'up', 20)).toBe('starting');
});

test('docker stays the executor for TIER_KIND=local and unset; a failed docker stop or start throws', async ({}, testInfo) => {
    expect(components({ TIER_KIND: 'local' }).name).toBe('docker');
    expect(components({}).name).toBe('docker');
    const bin = testInfo.outputPath('docker');
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, '#!/bin/sh\necho "Error response from daemon: No such container: $2" >&2\nexit 1\n', { mode: 0o755 });
    const c = components({ TIER_KIND: 'local', REG_DOCKER_BIN: bin });
    await expect(c.stop('ntp')).rejects.toThrow(/ntp.*No such container/s);
    await expect(c.start('timestampFormatting')).rejects.toThrow(/timestamp-formatting-connector/);
});

test('outage timeouts: kind waits longer than docker (the monitor switch recreates Core)', () => {
    expect(OUTAGE_TIMEOUTS.docker).toEqual({ down: 60_000, up: 180_000 });
    expect(OUTAGE_TIMEOUTS.kind).toEqual({ down: 300_000, up: 600_000 });
});

test('bringBack restores every role that is not up, even after one start throws, and names each one left down', async ({}, testInfo) => {
    const f = kindWorld(testInfo);
    const c = components(f.env, { kubectl: f.runner, pollMs: 1 });
    const replicas: Record<string, number> = { 'deployment/ntp': 0, 'software-cryptography-provider': 1, 'timestamp-formatting-connector': 0 };
    f.answer = (args) => {
        if (args.includes('scale')) return fail('Error from server (Forbidden): ntp');
        if (args.includes('patch')) {
            const name = args[args.indexOf('connector') + 1];
            if (name === 'timestamp-formatting-connector') replicas[name] = 1;
            return ok();
        }
        const name = args.includes('ntp') ? 'deployment/ntp' : args[args.indexOf('connector') + 1]; // the read is `get deployment ntp`
        const r = replicas[name];
        return ok(JSON.stringify({ spec: { replicas: r, selector: SEL }, status: { readyReplicas: r } }));
    };
    expect(await c.state('ntp'), 'the fake serves ntp as scaled down').toBe('down');
    const left = await bringBack(c, ['ntp', 'cryptographyProvider', 'timestampFormatting'], 50);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/deployment\/ntp.*Forbidden/s);
    expect(replicas['timestamp-formatting-connector'], 'the role after the failed one was still restored').toBe(1);
    expect(f.calls.filter((a) => a.includes('software-cryptography-provider') && a.includes('patch')), 'an up role is left alone').toEqual([]);
});

test('restoreBudgetMs covers the up-wait of every role plus the given extra', () => {
    expect(restoreBudgetMs('kind', 2, 300_000)).toBeGreaterThanOrEqual(2 * 600_000 + 300_000);
    expect(restoreBudgetMs('docker', 2)).toBeGreaterThanOrEqual(2 * 180_000);
    expect(restoreBudgetMs('kind', 1), "the start call's 120 s kubectl timeout and the state reads around it").toBeGreaterThanOrEqual(600_000 + 120_000 + 4 * 60_000);
});

test('kind: a scaled-down part is down only when no pod of its Deployment is left, terminating ones included (they still serve)', async ({}, testInfo) => {
    const f = kindWorld(testInfo);
    const c = components(f.env, { kubectl: f.runner });
    let pods: object[] = [{ metadata: { name: 'tfc-1', deletionTimestamp: '2026-12-07T17:33:00Z' } }];
    f.answer = (args) => {
        if (args.includes('connector')) return ok(JSON.stringify({ spec: { replicas: 0 }, status: {} }));
        if (args.includes('deployment')) return ok(JSON.stringify({ spec: { replicas: 0, selector: { matchLabels: { 'app.kubernetes.io/instance': 'timestamp-formatting-connector', 'app.kubernetes.io/name': 'connector' } } } }));
        if (args.includes('pods')) return ok(JSON.stringify({ items: pods }));
        return fail(`unexpected ${args.join(' ')}`);
    };
    expect(await c.state('timestampFormatting'), 'a terminating pod still serves').toBe('starting');
    expect(f.calls).toContainEqual(['-n', 'ilm', 'get', 'deployment', 'timestamp-formatting-connector', '-o', 'json']);
    expect(f.calls).toContainEqual(['-n', 'ilm', 'get', 'pods', '-l', 'app.kubernetes.io/instance=timestamp-formatting-connector,app.kubernetes.io/name=connector', '-o', 'json']);
    pods = [{ metadata: { name: 'tfc-0' }, status: { phase: 'Failed' } }, { metadata: { name: 'tfc-x' }, status: { phase: 'Succeeded' } }];
    expect(await c.state('timestampFormatting'), 'an evicted or finished pod does not serve').toBe('down');
    pods = [];
    expect(await c.state('timestampFormatting')).toBe('down');
});

test('kind: the monitor is down only when no Core pod runs it, terminating ones included', async ({}, testInfo) => {
    const f = kindWorld(testInfo);
    const c = components(f.env, { kubectl: f.runner });
    const status = { replicas: 1, updatedReplicas: 1, readyReplicas: 1, availableReplicas: 1, observedGeneration: 5 };
    let pods: object[] = [
        { metadata: { name: 'core-new' }, status: { containerStatuses: [{ name: 'core', ready: true }] } },
        { metadata: { name: 'core-old', deletionTimestamp: '2026-12-07T17:33:00Z' }, status: { containerStatuses: [{ name: 'core', ready: true }, { name: 'time-quality-monitor', ready: true }] } },
    ];
    f.answer = (args) => {
        if (args.includes('platform')) return ok('false');
        if (args.includes('deployment')) return ok(JSON.stringify({ items: [{ metadata: { generation: 5 }, spec: { replicas: 1, template: { spec: { containers: [{ name: 'core' }] } } }, status }] }));
        if (args.includes('pods')) return ok(JSON.stringify({ items: pods }));
        return fail(`unexpected ${args.join(' ')}`);
    };
    expect(await c.state('timeQualityMonitor'), 'the old pod still runs the monitor').toBe('starting');
    pods = [pods[0], { metadata: { name: 'core-evicted' }, status: { phase: 'Failed', containerStatuses: [{ name: 'core', ready: false }, { name: 'time-quality-monitor', ready: false }] } }];
    expect(await c.state('timeQualityMonitor'), 'an evicted Core pod does not run the monitor').toBe('down');
});

test('outageRowBudgetMs covers the down- and up-wait of one part plus the row\'s own waits, and never drops below 900 s', () => {
    expect(outageRowBudgetMs('kind', 2 * 300_000)).toBeGreaterThanOrEqual(300_000 + 600_000 + 2 * 300_000);
    expect(outageRowBudgetMs('kind', 120_000)).toBeGreaterThanOrEqual(300_000 + 600_000 + 120_000);
    expect(outageRowBudgetMs('docker', 0)).toBe(900_000);
});
