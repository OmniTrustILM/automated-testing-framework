/**
 * tier/kindProof — the proof a TIER_KIND=kind run takes before any `@kind` row: the run is on a GitHub-hosted runner, and
 * KUBECONFIG_PATH (the only kubeconfig ever used) reaches the throw-away kind cluster whose node runs on this machine's
 * docker and publishes both its API and BASE_URL's port. Every failed check throws; nothing here skips. Messages never echo
 * BASE_URL. `kindKubectl()` is the only way the `@kind` rows reach Kubernetes.
 */
import * as fs from 'fs';
import * as path from 'path';
import { KubectlOptions, KubectlResult, KubectlRunner, spawnTool } from '../../keyOnboarding/provision/kubectl';
import { currentRunId, regressionStateDir } from '../run/runId';
import { settings } from '../run/settings';
import { dnsResolveSync, isLoopbackAddress, Resolver } from './dns';
import { dockerContextEndpoint, DockerContextReader } from './docker';
import { tierIdentity } from './kind';

export interface KindTarget {
    kubeconfig: string;
    context: string;
    cluster: string;
    apiPort: number;
    node: string;
}

export type ToolRunner = (args: string[], opts?: KubectlOptions & { processEnv?: NodeJS.ProcessEnv }) => Promise<KubectlResult>;

export interface KindProofSeams {
    kubectl: ToolRunner;
    docker: ToolRunner;
    resolve: Resolver;
    dockerContext: DockerContextReader;
}

/** Variables that could send kubectl to another cluster or through a proxy. */
const AMBIENT = ['KUBECONFIG', 'KUBERNETES_SERVICE_HOST', 'KUBERNETES_SERVICE_PORT', 'KUBERNETES_MASTER', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];

function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const out: NodeJS.ProcessEnv = { ...process.env, ...env };
    for (const name of AMBIENT) delete out[name];
    return out;
}

function toolRunner(tool: 'kubectl' | 'docker', env: NodeJS.ProcessEnv): ToolRunner {
    return (args, opts = {}) => {
        const s = settings(env);
        if (s.unitNoDocker) return Promise.resolve({ code: 127, stdout: '', stderr: `the real ${tool} is disabled under the unit tests (inject the seam)`, notStarted: true });
        const { processEnv, ...rest } = opts;
        return spawnTool(s.toolBin(tool), args, { timeoutMs: 120_000, ...rest }, processEnv ?? cleanEnv(env));
    };
}

export function kindProofFile(env: NodeJS.ProcessEnv = process.env): string {
    return path.join(regressionStateDir(env), `${currentRunId(env)}.kind-proof.json`);
}

/** A crashed run's proof must not unlock a later invocation. */
export const KIND_PROOF_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export function removeKindProof(env: NodeJS.ProcessEnv = process.env): void {
    fs.rmSync(kindProofFile(env), { force: true });
}

function readProof(env: NodeJS.ProcessEnv, now: number): KindTarget | undefined {
    try {
        const p = JSON.parse(fs.readFileSync(kindProofFile(env), 'utf8')) as Partial<KindTarget> & { runId?: string; tier?: string; at?: string };
        const at = Date.parse(p.at ?? '');
        if (Number.isNaN(at) || now - at > KIND_PROOF_MAX_AGE_MS || at - now > 5 * 60 * 1000) return undefined;
        if (p.runId !== currentRunId(env) || !p.tier || p.tier !== tierIdentity(env)) return undefined;
        if (!p.kubeconfig || p.kubeconfig !== env.KUBECONFIG_PATH || !p.context || !p.cluster || !p.node || !p.apiPort) return undefined;
        return { kubeconfig: p.kubeconfig, context: p.context, cluster: p.cluster, apiPort: p.apiPort, node: p.node };
    } catch {
        return undefined;
    }
}

export function hasKindProof(env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): boolean {
    return readProof(env, now) !== undefined;
}

const refuse = (rule: string): Error => new Error(`TIER_KIND=kind: ${rule}; refusing @kind rows.`);

const TOP_KEYS = ['kind', 'apiVersion', 'preferences', 'clusters', 'users', 'contexts', 'current-context'];
const CLUSTER_KEYS = ['server', 'certificate-authority-data'];
const USER_KEYS = ['client-certificate-data', 'client-key-data'];
const CONTEXT_KEYS = ['cluster', 'user', 'namespace'];

type Named<K extends string> = { name?: string } & Record<K, Record<string, unknown> | undefined>;

/** Check 2: one context, cluster and user, a client certificate only, the server literally on 127.0.0.1, nothing that reroutes. */
export function checkKindKubeconfig(view: Record<string, unknown>): { context: string; cluster: string; apiPort: number } {
    for (const key of Object.keys(view)) if (!TOP_KEYS.includes(key)) throw refuse(`the kubeconfig has ${key}`);
    const clusters = (view.clusters ?? []) as Array<Named<'cluster'>>;
    const users = (view.users ?? []) as Array<Named<'user'>>;
    const contexts = (view.contexts ?? []) as Array<Named<'context'>>;
    if (contexts.length !== 1 || clusters.length !== 1 || users.length !== 1) {
        throw refuse('the kubeconfig must have exactly one context, one cluster and one user');
    }
    const [ctx, cl, us] = [contexts[0], clusters[0], users[0]];
    if (!ctx.name || view['current-context'] !== ctx.name) throw refuse('the kubeconfig\'s current context must be its only context');
    const c = ctx.context ?? {};
    for (const key of Object.keys(c)) if (!CONTEXT_KEYS.includes(key)) throw refuse(`the context has ${key}`);
    if (c.cluster !== cl.name || c.user !== us.name) throw refuse('the context must name the kubeconfig\'s cluster and user');
    const cluster = cl.cluster ?? {};
    for (const key of Object.keys(cluster)) if (!CLUSTER_KEYS.includes(key)) throw refuse(`the cluster has ${key}`);
    if (!cluster['certificate-authority-data']) throw refuse('the cluster must carry its own certificate authority');
    const server = /^https:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(String(cluster.server ?? ''));
    if (!server) throw refuse('the API server must be https://127.0.0.1:<port>');
    const apiPort = Number(server[1]);
    if (apiPort < 1 || apiPort > 65535) throw refuse(`the API server port ${server[1]} is not a TCP port (1-65535)`);
    const user = us.user ?? {};
    for (const key of Object.keys(user)) if (!USER_KEYS.includes(key)) throw refuse(`the user has ${key}`);
    if (!user['client-certificate-data'] || !user['client-key-data']) throw refuse('the user must authenticate with a client certificate and key only');
    if (!cl.name || !cl.name.startsWith('kind-') || cl.name.length <= 'kind-'.length) throw refuse('the cluster is not a kind cluster (its name does not start with kind-)');
    return { context: ctx.name, cluster: cl.name.slice('kind-'.length), apiPort };
}

interface NodeInspect {
    State?: { Running?: boolean };
    Config?: { Labels?: Record<string, string> };
    NetworkSettings?: { Ports?: Record<string, Array<{ HostIp?: string; HostPort?: string }> | null> };
}

function publishesOnLoopback(node: NodeInspect, containerPort: string, hostPort: number): boolean {
    return (node.NetworkSettings?.Ports?.[containerPort] ?? []).some((b) => b.HostIp === '127.0.0.1' && b.HostPort === String(hostPort));
}

function uidOf(r: KubectlResult): string | undefined {
    const uid = r.code === 0 ? r.stdout.trim() : '';
    return /^[0-9a-f-]{36}$/.test(uid) ? uid : undefined;
}

/** Runs checks 1–5 of the kind proof and writes the proof file; any failed check throws and leaves no proof behind. */
export async function proveKind(env: NodeJS.ProcessEnv = process.env, seams: Partial<KindProofSeams> = {}): Promise<KindTarget> {
    removeKindProof(env);
    const kubectl = seams.kubectl ?? toolRunner('kubectl', env);
    const docker = seams.docker ?? toolRunner('docker', env);
    const resolve = seams.resolve ?? dnsResolveSync;
    const dockerContext = seams.dockerContext ?? dockerContextEndpoint;
    const processEnv = cleanEnv(env);

    // 1. GitHub-hosted runner only (the Lead QA's decision: never a developer machine).
    if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted') {
        throw refuse('the run is not on a GitHub-hosted runner (GITHUB_ACTIONS, RUNNER_ENVIRONMENT)');
    }

    // 2. The kubeconfig, read the way kubectl reads it.
    const kubeconfig = env.KUBECONFIG_PATH;
    if (!kubeconfig) throw refuse('KUBECONFIG_PATH is not set');
    const viewed = await kubectl(['config', 'view', '--raw', '-o', 'json', '--kubeconfig', kubeconfig], { processEnv, timeoutMs: 30_000 });
    if (viewed.code !== 0) throw refuse(`kubectl could not read KUBECONFIG_PATH (exit ${viewed.code})`);
    let view: Record<string, unknown>;
    try {
        view = JSON.parse(viewed.stdout) as Record<string, unknown>;
    } catch {
        throw refuse('kubectl printed no readable kubeconfig');
    }
    const { context, cluster, apiPort } = checkKindKubeconfig(view);

    // 3. The node runs on the local docker daemon and publishes the API port.
    if (env.DOCKER_HOST && !/^unix:\/\//.test(env.DOCKER_HOST)) throw refuse('the docker daemon must be the local unix socket (DOCKER_HOST)');
    // `docker context inspect` names the endpoint docker will really use, whichever of DOCKER_HOST, DOCKER_CONTEXT or the config wins.
    const endpoint = dockerContext(env);
    if (!/^unix:\/\//.test(endpoint.host ?? '')) throw refuse('the docker daemon must be the local unix socket (docker context)');
    const nodeName = `${cluster}-control-plane`;
    const inspected = await docker(['inspect', '--format', '{{json .}}', nodeName], { processEnv, timeoutMs: 30_000 });
    if (inspected.code !== 0) throw refuse(`no docker container ${nodeName} on this machine`);
    let node: NodeInspect;
    try {
        node = JSON.parse(inspected.stdout) as NodeInspect;
    } catch {
        throw refuse(`docker printed no readable state for ${nodeName}`);
    }
    if (node.State?.Running !== true) throw refuse(`${nodeName} is not running`);
    if (node.Config?.Labels?.['io.x-k8s.kind.cluster'] !== cluster) throw refuse(`${nodeName} has no label io.x-k8s.kind.cluster=${cluster}`);
    if (!publishesOnLoopback(node, '6443/tcp', apiPort)) throw refuse(`${nodeName} does not publish 6443/tcp on the kubeconfig's 127.0.0.1 port`);

    // 4. BASE_URL reaches the same node on loopback.
    let base: URL;
    try {
        base = new URL(env.BASE_URL ?? '');
    } catch {
        throw refuse('BASE_URL is not a URL');
    }
    if (!base.port) throw refuse('BASE_URL needs an explicit port (the node publishes 30443/tcp on it)');
    if (!publishesOnLoopback(node, '30443/tcp', Number(base.port))) throw refuse(`${nodeName} does not publish 30443/tcp on BASE_URL's port`);
    const addresses = resolve(base.hostname.replace(/^\[|\]$/g, '')).addresses ?? [];
    if (addresses.length === 0 || !addresses.every(isLoopbackAddress)) throw refuse('BASE_URL\'s host must resolve to loopback addresses only');

    // 5. The API the kubeconfig reaches is the one inside the node.
    const outside = uidOf(await kubectl(['--kubeconfig', kubeconfig, '--context', context, 'get', 'namespace', 'kube-system', '-o', 'jsonpath={.metadata.uid}'], { processEnv, timeoutMs: 30_000 }));
    const inside = uidOf(await docker(['exec', nodeName, 'kubectl', '--kubeconfig', '/etc/kubernetes/admin.conf', 'get', 'namespace', 'kube-system', '-o', 'jsonpath={.metadata.uid}'], { processEnv, timeoutMs: 30_000 }));
    if (!outside || !inside || outside !== inside) {
        throw refuse('the kube-system namespace UID through the kubeconfig must equal the one inside the node');
    }

    const target: KindTarget = { kubeconfig, context, cluster, apiPort, node: nodeName };
    fs.mkdirSync(path.dirname(kindProofFile(env)), { recursive: true });
    fs.writeFileSync(kindProofFile(env), JSON.stringify({ ...target, runId: currentRunId(env), tier: tierIdentity(env), at: new Date().toISOString() }));
    return target;
}

/** kubectl pinned to the proven kind cluster; without a fresh kind proof every call throws. */
export function kindKubectl(env: NodeJS.ProcessEnv = process.env, runner?: ToolRunner): KubectlRunner {
    const run = runner ?? toolRunner('kubectl', env);
    return async (args, opts = {}) => {
        const target = readProof(env, Date.now());
        if (!target) throw new Error('TIER_KIND=kind: no kind proof for this run; refusing a Kubernetes call.');
        return run(['--kubeconfig', target.kubeconfig, '--context', target.context, ...args], { ...opts, processEnv: cleanEnv(env) });
    };
}
