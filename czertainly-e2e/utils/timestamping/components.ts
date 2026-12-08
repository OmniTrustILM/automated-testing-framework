/**
 * components — the parts of the stack the timestamping rows switch off and on, by role, with two executors:
 * docker (a docker-compose local stack, TIER_KIND=local) and kind (the throw-away kind ILM, TIER_KIND=kind, through the
 * proven kubeconfig only: utils/regression/tier/kindProof.ts). A stop or start that fails throws: a component left off
 * is a red test, never a silent green.
 */
import { test } from '@playwright/test';
import type { KubectlResult, KubectlRunner } from '../keyOnboarding/provision/kubectl';
import { isKindTier, isLocalTier } from '../regression/tier/kind';
import { hasKindProof, kindKubectl, ToolRunner } from '../regression/tier/kindProof';
import { hasLocalProof } from '../regression/tier/localProof';
import { timestampingConfig } from './config';
import { containerState, dockerAvailable, listQueues, parseQueues, QueueInfo, startContainer, stopContainer } from './docker';

export type Role = 'ntp' | 'timeQualityMonitor' | 'cryptographyProvider' | 'timestampFormatting';
export type RoleState = 'up' | 'down' | 'starting' | 'missing';

export interface Components {
    name: 'docker' | 'kind';
    available(): boolean;
    label(role: Role): string;
    state(role: Role): Promise<RoleState>;
    stop(role: Role): Promise<void>;
    start(role: Role): Promise<void>;
    /** Polls until `up`, or `down` (a missing component counts as down); returns the last state seen. */
    waitFor(role: Role, want: 'up' | 'down', timeoutMs: number): Promise<RoleState>;
    queues(filter?: RegExp): Promise<QueueInfo[]>;
    /** The stack's parts that are not up: containers (docker) or pods of namespaces ilm and ejbca (kind). */
    notUp(): Promise<Array<{ name: string; state: string }>>;
}

/** How long a role may take to go down and to come back. On kind a monitor switch recreates Core (its API is down ~2 min). */
export const OUTAGE_TIMEOUTS = { docker: { down: 60_000, up: 180_000 }, kind: { down: 300_000, up: 600_000 } } as const;

/**
 * The timeout of one outage row: the down- and up-wait of its part plus the row's own waits (`rowWaitsMs`) and a margin for the
 * requests around them. Never below 900 s, the docker budget the rows always had.
 */
export function outageRowBudgetMs(executor: Components['name'], rowWaitsMs: number): number {
    const { down, up } = OUTAGE_TIMEOUTS[executor];
    return Math.max(900_000, down + up + rowWaitsMs + 180_000);
}

/**
 * The timeout an afterAll that restores `roles` needs: a hook gets the project timeout only (240 s for the timestamping block), not the
 * describe's, so it sets this itself. Each role's up-wait plus its start call, plus `extraMs` for what the hook does after.
 */
export function restoreBudgetMs(executor: Components['name'], roles: number, extraMs = 0): number {
    const startAndReads = 120_000 + 4 * 60_000; // the start call's kubectl timeout, a state read before it and one past the poll deadline
    return roles * (OUTAGE_TIMEOUTS[executor].up + startAndReads) + extraMs + 30_000;
}

/**
 * Starts every role that is not up and waits for it, each in its own try, so one failure never stops the next restore.
 * Returns one line per role left not up, naming the component and its state or error.
 */
export async function bringBack(parts: Components, roles: Role[], upMs: number): Promise<string[]> {
    const left: string[] = [];
    for (const role of roles) {
        try {
            if ((await parts.state(role)) === 'up') continue;
            await parts.start(role);
            const state = await parts.waitFor(role, 'up', upMs);
            if (state !== 'up') left.push(`${parts.label(role)} (${state})`);
        } catch (e) {
            left.push(`${parts.label(role)} (${e instanceof Error ? e.message : String(e)})`);
        }
    }
    return left;
}

export interface ComponentSeams {
    kubectl?: ToolRunner;
    pollMs?: number;
}

export function components(env: NodeJS.ProcessEnv = process.env, seams: ComponentSeams = {}): Components {
    return isKindTier(env) ? kindComponents(env, seams) : dockerComponents(env, seams);
}

/** A proven disposable stack: a local stack with its local proof, or the kind ILM with its kind proof. */
export function onProvenDisposableStack(env: NodeJS.ProcessEnv = process.env): boolean {
    return (isLocalTier(env) && hasLocalProof(env)) || (isKindTier(env) && hasKindProof(env));
}

interface SkipCapable {
    skip(condition: boolean, description?: string): void;
    skip(callback: () => boolean, description?: string): void;
}

const NOT_DISPOSABLE = 'a local stack or the kind ILM only (TIER_KIND=local | kind)';
const NO_PROOF = 'no local-stack or kind proof for this run (the <block>-proof project)';

/** Row level: skips a row off a proven local stack or kind ILM. */
export function skipUnlessDisposableStack(env: NodeJS.ProcessEnv = process.env): void {
    test.skip(!isLocalTier(env) && !isKindTier(env), NOT_DISPOSABLE);
    test.skip(!onProvenDisposableStack(env), NO_PROOF);
}

/** File level: every row of the file needs a proven local stack or kind ILM. */
export function describeDisposableOnly(t: SkipCapable, env: NodeJS.ProcessEnv = process.env): void {
    t.skip(!isLocalTier(env) && !isKindTier(env), NOT_DISPOSABLE);
    t.skip(() => !onProvenDisposableStack(env), NO_PROOF);
}

async function poll(state: () => Promise<RoleState>, want: 'up' | 'down', timeoutMs: number, pollMs: number): Promise<RoleState> {
    const done = (s: RoleState) => (want === 'up' ? s === 'up' : s === 'down' || s === 'missing');
    const deadline = Date.now() + timeoutMs;
    let s = await state();
    while (!done(s) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        s = await state();
    }
    return s;
}

function dockerComponents(env: NodeJS.ProcessEnv, seams: ComponentSeams): Components {
    const c = timestampingConfig(env).containers;
    const label = (role: Role): string => c[role];
    const state = async (role: Role): Promise<RoleState> => {
        const s = containerState(label(role), env);
        if (s === 'healthy' || s === 'running') return 'up';
        if (s === 'starting' || s === 'unhealthy') return 'starting';
        return s === 'missing' ? 'missing' : 'down';
    };
    return {
        name: 'docker',
        available: () => dockerAvailable(env),
        label,
        state,
        stop: async (role) => stopContainer(label(role), env),
        start: async (role) => startContainer(label(role), env),
        waitFor: (role, want, timeoutMs) => poll(() => state(role), want, timeoutMs, seams.pollMs ?? 2000),
        queues: async (filter) => listQueues(filter, env),
        notUp: async () => ['postgres', c.rabbitmq, 'opa', 'auth', 'scheduler', 'common-credential-provider', 'ejbca-ng-connector', c.cryptographyProvider, c.timestampFormatting, c.timeQualityMonitor, c.ntp]
            .map((name) => ({ name, state: containerState(name, env) }))
            .filter(({ state: s }) => s !== 'healthy' && s !== 'running'),
    };
}

const NS = ['-n', 'ilm'];
/** A pod that can still serve: not finished and not evicted (those stay listed until the pod GC removes them). */
const serving = (p: Obj): boolean => p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed';
const CORE = 'app.kubernetes.io/name=core';
const MONITOR = 'time-quality-monitor';

type Obj = {
    kind?: string;
    metadata?: { name?: string; generation?: number; deletionTimestamp?: string };
    spec?: { replicas?: number; selector?: { matchLabels?: Record<string, string> }; template?: { spec?: { containers?: Array<{ name: string }> } } };
    status?: {
        replicas?: number; updatedReplicas?: number; readyReplicas?: number; availableReplicas?: number; observedGeneration?: number; phase?: string;
        containerStatuses?: Array<{ name: string; ready?: boolean }>; conditions?: Array<{ type: string; status: string }>;
    };
};

function replicasState(o: Obj): RoleState {
    const want = o.spec?.replicas ?? 1;
    const ready = o.status?.readyReplicas ?? 0;
    if (want === 0) return ready === 0 ? 'down' : 'starting';
    return ready >= want ? 'up' : 'starting';
}

function kindComponents(env: NodeJS.ProcessEnv, seams: ComponentSeams): Components {
    const kubectl: KubectlRunner = kindKubectl(env, seams.kubectl);
    const c = timestampingConfig(env).containers;
    const connector = (role: Role): string | undefined => (role === 'cryptographyProvider' || role === 'timestampFormatting' ? c[role] : undefined);
    const label = (role: Role): string =>
        role === 'ntp' ? 'deployment/ntp' : role === 'timeQualityMonitor' ? 'the time-quality monitor (Platform ilm)' : `connector/${connector(role)}`;

    const run = async (args: string[], what: string, timeoutMs = 120_000): Promise<KubectlResult> => {
        const r = await kubectl(args, { timeoutMs });
        if (r.code !== 0) throw new Error(`${what} failed (exit ${r.code}): ${r.stderr.trim().slice(0, 300)}`);
        return r;
    };
    const getJson = async <T>(args: string[], what: string): Promise<T | 'missing'> => {
        const r = await kubectl(args, { timeoutMs: 60_000 });
        if (r.code !== 0 && /NotFound|not found/.test(r.stderr)) return 'missing';
        if (r.code !== 0) throw new Error(`${what} failed (exit ${r.code}): ${r.stderr.trim().slice(0, 300)}`);
        return JSON.parse(r.stdout) as T;
    };

    const switchArgs = (role: Role, on: boolean): string[] => {
        if (role === 'ntp') return [...NS, 'scale', 'deployment/ntp', `--replicas=${on ? 1 : 0}`];
        if (role === 'timeQualityMonitor') {
            return [...NS, 'patch', 'platform', 'ilm', '--type=json', '-p', JSON.stringify([{ op: 'add', path: '/spec/core/timeQualityMonitor/enabled', value: on }])];
        }
        return [...NS, 'patch', 'connector', connector(role)!, '--type=merge', '-p', JSON.stringify({ spec: { replicas: on ? 1 : 0 } })];
    };

    const monitorState = async (): Promise<RoleState> => {
        const enabled = (await run([...NS, 'get', 'platform', 'ilm', '-o', 'jsonpath={.spec.core.timeQualityMonitor.enabled}'], 'reading the Platform')).stdout.trim() !== 'false';
        const deployments = await getJson<{ items: Obj[] }>([...NS, 'get', 'deployment', '-l', CORE, '-o', 'json'], 'reading the Core deployment');
        const pods = await getJson<{ items: Obj[] }>([...NS, 'get', 'pods', '-l', CORE, '-o', 'json'], 'reading the Core pods');
        if (deployments === 'missing' || pods === 'missing' || deployments.items.length !== 1) return 'missing';
        const d = deployments.items[0];
        const want = d.spec?.replicas ?? 1;
        const st = d.status ?? {};
        const rolledOut = (st.observedGeneration ?? 0) >= (d.metadata?.generation ?? 0) && st.replicas === want && st.updatedReplicas === want && st.readyReplicas === want && st.availableReplicas === want;
        const inTemplate = (d.spec?.template?.spec?.containers ?? []).some((x) => x.name === MONITOR);
        const live = pods.items.filter((p) => !p.metadata?.deletionTimestamp && serving(p)); // an evicted pod stays listed
        const monitorOf = (p: Obj) => (p.status?.containerStatuses ?? []).find((x) => x.name === MONITOR);
        if (enabled && rolledOut && inTemplate && live.length > 0 && live.every((p) => monitorOf(p)?.ready === true)) return 'up';
        // A terminating pod still runs (and publishes) until it is gone, so `down` looks at every pod, not only the live ones.
        if (!enabled && rolledOut && !inTemplate && pods.items.filter(serving).every((p) => !monitorOf(p))) return 'down';
        return 'starting';
    };

    // A scaled-down Deployment reports 0 ready at once, but its terminating pod keeps serving through its grace period (the Service
    // falls back to terminating endpoints when no ready one is left): down only when no pod of the Deployment is left at all.
    const podsLeft = async (deployment: string, what: string): Promise<number> => {
        const d = await getJson<Obj>([...NS, 'get', 'deployment', deployment, '-o', 'json'], what);
        if (d === 'missing') return 0;
        const match = d.spec?.selector?.matchLabels ?? {};
        if (Object.keys(match).length === 0) throw new Error(`${what}: deployment ${deployment} has no matchLabels selector`);
        const selector = Object.entries(match).map(([k, v]) => `${k}=${v}`).join(',');
        const pods = await getJson<{ items?: Obj[] }>([...NS, 'get', 'pods', '-l', selector, '-o', 'json'], what);
        return pods === 'missing' ? 0 : (pods.items ?? []).filter(serving).length;
    };

    const state = async (role: Role): Promise<RoleState> => {
        if (role === 'timeQualityMonitor') return monitorState();
        const deployment = role === 'ntp' ? 'ntp' : connector(role)!; // the operator names a Connector's Deployment after it
        const args = role === 'ntp' ? [...NS, 'get', 'deployment', 'ntp', '-o', 'json'] : [...NS, 'get', 'connector', deployment, '-o', 'json'];
        const what = `reading ${label(role)}`;
        const o = await getJson<Obj>(args, what);
        if (o === 'missing') return 'missing';
        const s = replicasState(o);
        return s === 'down' && (await podsLeft(deployment, what)) > 0 ? 'starting' : s;
    };

    const exec = (pod: string, command: string[]): string[] => [...NS, 'exec', pod, '-c', 'rabbitmq', '--', 'rabbitmqctl', ...command];

    return {
        name: 'kind',
        available: () => hasKindProof(env),
        label,
        state,
        stop: async (role) => { await run(switchArgs(role, false), `stopping ${label(role)}`); },
        start: async (role) => { await run(switchArgs(role, true), `starting ${label(role)}`); },
        waitFor: (role, want, timeoutMs) => poll(() => state(role), want, timeoutMs, seams.pollMs ?? 5000),
        queues: async (filter) => {
            const what = 'reading the RabbitMQ queues';
            const pod = (await run([...NS, 'get', 'pods', '-l', 'app.kubernetes.io/component=rabbitmq', '-o', 'jsonpath={.items[0].metadata.name}'], what)).stdout.trim();
            if (!pod) throw new Error(`${what}: no RabbitMQ pod in namespace ilm`);
            const vhosts = (await run(exec(pod, ['list_vhosts', '-q', '--no-table-headers', 'name']), what)).stdout.split('\n').map((v) => v.trim()).filter(Boolean);
            const queues: QueueInfo[] = [];
            for (const vhost of vhosts) {
                queues.push(...parseQueues((await run(exec(pod, ['list_queues', '-q', '-p', vhost, 'name', 'messages', 'consumers']), what)).stdout, filter));
            }
            return queues;
        },
        notUp: async () => {
            const out: Array<{ name: string; state: string }> = [];
            for (const ns of ['ilm', 'ejbca']) {
                const pods = await getJson<{ items: Obj[] }>(['-n', ns, 'get', 'pods', '-o', 'json'], `reading the pods of ${ns}`);
                if (pods === 'missing') { out.push({ name: ns, state: 'missing' }); continue; }
                for (const p of pods.items) {
                    const phase = p.status?.phase ?? 'Unknown';
                    if (phase === 'Succeeded') continue;
                    const ready = (p.status?.conditions ?? []).some((x) => x.type === 'Ready' && x.status === 'True');
                    if (!ready) out.push({ name: `${ns}/${p.metadata?.name}`, state: `${phase}, not ready` });
                }
                // A workload scaled to 0 has no pod to be unready: read the workloads too.
                const workloads = await getJson<{ items: Obj[] }>(['-n', ns, 'get', 'deployments,statefulsets', '-o', 'json'], `reading the workloads of ${ns}`);
                if (workloads === 'missing' || workloads.items.length === 0) { out.push({ name: ns, state: 'no deployments or statefulsets' }); continue; }
                for (const w of workloads.items) {
                    const want = w.spec?.replicas ?? 1;
                    const ready = w.status?.readyReplicas ?? 0;
                    const name = `${ns}/${w.kind}/${w.metadata?.name}`;
                    if (want === 0) out.push({ name, state: 'scaled to 0' });
                    else if (ready < want) out.push({ name, state: `${ready}/${want} ready` });
                }
            }
            return out;
        },
    };
}
