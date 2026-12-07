/**
 * tierKindProof — unit tests for the kind proof: every check refuses with its rule, a refusal removes an older proof,
 * and the pinned kubectl runs only with a proof, with this kubeconfig and context.
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import type { KubectlOptions, KubectlResult } from '../../utils/keyOnboarding/provision/kubectl';
import { hasKindProof, kindKubectl, KindProofSeams, kindProofFile, proveKind } from '../../utils/regression/tier/kindProof';

const API_PORT = 41234;
const UID = '063f5b5c-c568-4119-a525-2a96f3a73024';

/** What `kubectl config view --raw -o json` prints for the kubeconfig kind writes. */
function kubeconfigView(): any {
    return {
        kind: 'Config',
        apiVersion: 'v1',
        preferences: {},
        clusters: [{ name: 'kind-throwaway-ilm', cluster: { server: `https://127.0.0.1:${API_PORT}`, 'certificate-authority-data': 'Q0E=' } }],
        users: [{ name: 'kind-throwaway-ilm', user: { 'client-certificate-data': 'Q0VSVA==', 'client-key-data': 'S0VZ' } }],
        contexts: [{ name: 'kind-throwaway-ilm', context: { cluster: 'kind-throwaway-ilm', user: 'kind-throwaway-ilm' } }],
        'current-context': 'kind-throwaway-ilm',
    };
}

/** What `docker inspect --format '{{json .}}' throwaway-ilm-control-plane` prints, trimmed to what the proof reads. */
function nodeInspect(): any {
    return {
        State: { Running: true },
        Config: { Labels: { 'io.x-k8s.kind.cluster': 'throwaway-ilm' } },
        NetworkSettings: {
            Ports: {
                '6443/tcp': [{ HostIp: '127.0.0.1', HostPort: String(API_PORT) }],
                '30443/tcp': [{ HostIp: '127.0.0.1', HostPort: '30443' }],
            },
        },
    };
}

interface World {
    env: NodeJS.ProcessEnv;
    view: any;
    node: any;
    outsideUid: KubectlResult;
    insideUid: KubectlResult;
    addresses: string[];
    dockerHost?: string;
    kubectlCalls: Array<{ args: string[]; opts?: KubectlOptions }>;
    dockerCalls: string[][];
}

function world(testInfo: { outputPath(...p: string[]): string }): World {
    const state = testInfo.outputPath('state');
    fs.mkdirSync(state, { recursive: true });
    const kubeconfig = testInfo.outputPath('kubeconfig');
    fs.writeFileSync(kubeconfig, 'kind kubeconfig');
    return {
        env: {
            TIER_KIND: 'kind',
            GITHUB_ACTIONS: 'true',
            RUNNER_ENVIRONMENT: 'github-hosted',
            KUBECONFIG_PATH: kubeconfig,
            BASE_URL: 'https://ilm.kind.local:30443',
            REG_STATE_DIR: state,
            REG_RUN_ID: 'qa-reg-20261207-100000-ab12',
        },
        view: kubeconfigView(),
        node: nodeInspect(),
        outsideUid: { code: 0, stdout: UID, stderr: '' },
        insideUid: { code: 0, stdout: UID, stderr: '' },
        addresses: ['127.0.0.1'],
        kubectlCalls: [],
        dockerCalls: [],
    };
}

function seams(w: World): KindProofSeams {
    return {
        kubectl: async (args, opts) => {
            w.kubectlCalls.push({ args, opts });
            if (args.includes('config')) return { code: 0, stdout: JSON.stringify(w.view), stderr: '' };
            if (args.includes('kube-system')) return w.outsideUid;
            return { code: 1, stdout: '', stderr: `unexpected kubectl ${args.join(' ')}` };
        },
        docker: async (args) => {
            w.dockerCalls.push(args);
            if (args[0] === 'inspect') return w.node ? { code: 0, stdout: JSON.stringify(w.node), stderr: '' } : { code: 1, stdout: '', stderr: 'No such object' };
            if (args[0] === 'exec') return w.insideUid;
            return { code: 1, stdout: '', stderr: `unexpected docker ${args.join(' ')}` };
        },
        resolve: () => ({ addresses: w.addresses }),
        dockerContext: () => ({ host: w.dockerHost ?? 'unix:///var/run/docker.sock' }),
    };
}

test('a good kind target passes and writes the proof', async ({}, testInfo) => {
    const w = world(testInfo);
    const target = await proveKind(w.env, seams(w));
    expect(target).toMatchObject({ context: 'kind-throwaway-ilm', cluster: 'throwaway-ilm', apiPort: API_PORT, node: 'throwaway-ilm-control-plane' });
    expect(hasKindProof(w.env)).toBe(true);
    expect(hasKindProof({ ...w.env, REG_RUN_ID: 'qa-reg-20261207-100000-zz99' }), 'another run has no proof').toBe(false);
    expect(hasKindProof({ ...w.env, KUBECONFIG_PATH: testInfo.outputPath('other') }), 'another kubeconfig has no proof').toBe(false);
    const config = w.kubectlCalls.find((c) => c.args.includes('config'))!;
    expect(config.args).toEqual(['config', 'view', '--raw', '-o', 'json', '--kubeconfig', w.env.KUBECONFIG_PATH]);
    expect(w.dockerCalls).toContainEqual(['exec', 'throwaway-ilm-control-plane', 'kubectl', '--kubeconfig', '/etc/kubernetes/admin.conf', 'get', 'namespace', 'kube-system', '-o', 'jsonpath={.metadata.uid}']);
});

const refusals: Array<[string, (w: World) => void, RegExp]> = [
    ['not GitHub Actions', (w) => { delete w.env.GITHUB_ACTIONS; }, /GitHub-hosted/],
    ['a self-hosted runner', (w) => { w.env.RUNNER_ENVIRONMENT = 'self-hosted'; }, /GitHub-hosted/],
    ['no KUBECONFIG_PATH', (w) => { delete w.env.KUBECONFIG_PATH; }, /KUBECONFIG_PATH/],
    ['two contexts', (w) => { w.view.contexts.push({ name: 'shared', context: { cluster: 'kind-throwaway-ilm', user: 'kind-throwaway-ilm' } }); }, /exactly one context/],
    ['a user with exec', (w) => { w.view.users[0].user.exec = { command: 'get-token' }; }, /user.*exec/],
    ['a user with a token', (w) => { w.view.users[0].user.token = 't'; }, /user.*token/],
    ['a user with auth-provider', (w) => { w.view.users[0].user['auth-provider'] = { name: 'oidc' }; }, /user.*auth-provider/],
    ['a user without a client certificate', (w) => { delete w.view.users[0].user['client-key-data']; }, /client certificate/],
    ['a cluster with proxy-url', (w) => { w.view.clusters[0].cluster['proxy-url'] = 'socks5://127.0.0.1:1080'; }, /cluster.*proxy-url/],
    ['a cluster that skips TLS verification', (w) => { w.view.clusters[0].cluster['insecure-skip-tls-verify'] = true; }, /cluster.*insecure-skip-tls-verify/],
    ['a cluster with tls-server-name', (w) => { w.view.clusters[0].cluster['tls-server-name'] = 'kubernetes'; }, /cluster.*tls-server-name/],
    ['a server named localhost', (w) => { w.view.clusters[0].cluster.server = `https://localhost:${API_PORT}`; }, /127\.0\.0\.1/],
    ['a server port above 65535', (w) => { w.view.clusters[0].cluster.server = 'https://127.0.0.1:99999'; }, /server port .*1-65535/],
    ['a server port 0', (w) => { w.view.clusters[0].cluster.server = 'https://127.0.0.1:0'; }, /server port .*1-65535/],
    ['a cluster that is not a kind one', (w) => { w.view.clusters[0].name = 'shared'; w.view.contexts[0].context.cluster = 'shared'; }, /kind-/],
    ['a remote docker daemon', (w) => { w.dockerHost = 'tcp://127.0.0.1:2375'; }, /unix socket/],
    ['DOCKER_HOST over TCP', (w) => { w.env.DOCKER_HOST = 'tcp://10.0.0.5:2376'; }, /unix socket/],
    ['a unix DOCKER_HOST with a remote DOCKER_CONTEXT selected', (w) => { w.env.DOCKER_HOST = 'unix:///var/run/docker.sock'; w.env.DOCKER_CONTEXT = 'remote'; w.dockerHost = 'ssh://builder@10.0.0.5'; }, /unix socket/],
    ['no node container', (w) => { w.node = undefined; }, /control-plane/],
    ['a stopped node', (w) => { w.node.State.Running = false; }, /not running/],
    ['a node without the kind label', (w) => { w.node.Config.Labels = {}; }, /io\.x-k8s\.kind\.cluster/],
    ['the API port published by another container', (w) => { w.node.NetworkSettings.Ports['6443/tcp'] = [{ HostIp: '127.0.0.1', HostPort: '41000' }]; }, /6443/],
    ['the API port published on all addresses', (w) => { w.node.NetworkSettings.Ports['6443/tcp'] = [{ HostIp: '0.0.0.0', HostPort: String(API_PORT) }]; }, /6443/],
    ['BASE_URL port not published by the node', (w) => { w.node.NetworkSettings.Ports['30443/tcp'] = [{ HostIp: '127.0.0.1', HostPort: '31443' }]; }, /30443/],
    ['BASE_URL without an explicit port', (w) => { w.env.BASE_URL = 'https://ilm.kind.local'; }, /BASE_URL/],
    ['BASE_URL resolving off loopback', (w) => { w.addresses = ['10.1.2.3']; }, /loopback/],
    ['BASE_URL resolving partly off loopback', (w) => { w.addresses = ['127.0.0.1', '10.1.2.3']; }, /loopback/],
    ['different kube-system UIDs', (w) => { w.outsideUid = { code: 0, stdout: 'aaaaaaaa-0000-4000-8000-000000000001', stderr: '' }; }, /kube-system/],
    ['an unreadable UID outside', (w) => { w.outsideUid = { code: 1, stdout: '', stderr: 'connection refused' }; }, /kube-system/],
    ['an empty UID inside', (w) => { w.insideUid = { code: 0, stdout: '', stderr: '' }; }, /kube-system/],
];

for (const [name, change, message] of refusals) {
    test(`refused: ${name}`, async ({}, testInfo) => {
        const w = world(testInfo);
        await proveKind(w.env, seams(w));
        expect(hasKindProof(w.env), 'an older proof exists').toBe(true);
        change(w);
        const refusal = proveKind(w.env, seams(w));
        await expect(refusal).rejects.toThrow(message);
        await expect(refusal).rejects.toThrow(/^TIER_KIND=kind: .*refusing @kind rows\.$/s);
        expect(hasKindProof(w.env), 'a refusal removes the older proof').toBe(false);
    });
}

test('the proof expires and needs its time', async ({}, testInfo) => {
    const w = world(testInfo);
    await proveKind(w.env, seams(w));
    const proof = JSON.parse(fs.readFileSync(kindProofFile(w.env), 'utf8'));
    const at = Date.parse(proof.at);
    expect(hasKindProof(w.env, at + 60_000)).toBe(true);
    expect(hasKindProof(w.env, at + 7 * 60 * 60 * 1000), 'expired after 6 h').toBe(false);
    fs.writeFileSync(kindProofFile(w.env), JSON.stringify({ ...proof, at: undefined }));
    expect(hasKindProof(w.env), 'no time: not a proof').toBe(false);
});

test('kindKubectl: refuses without a proof; with one it pins the kubeconfig and context and strips ambient variables', async ({}, testInfo) => {
    const w = world(testInfo);
    const calls: Array<{ args: string[]; env?: Record<string, string | undefined> }> = [];
    const runner = async (args: string[], opts?: KubectlOptions & { processEnv?: NodeJS.ProcessEnv }) => {
        calls.push({ args, env: opts?.processEnv as Record<string, string | undefined> });
        return { code: 0, stdout: 'ok', stderr: '' };
    };
    const ambient = { ...w.env, KUBECONFIG: '/home/me/.kube/shared', HTTPS_PROXY: 'http://proxy:3128', https_proxy: 'http://proxy:3128', HTTP_PROXY: 'http://proxy:3128', http_proxy: 'x', KUBERNETES_SERVICE_HOST: '10.0.0.1' };
    await expect(kindKubectl(ambient, runner)(['get', 'pods'])).rejects.toThrow(/no kind proof/);
    expect(calls).toEqual([]);
    await proveKind(w.env, seams(w));
    const r = await kindKubectl(ambient, runner)(['-n', 'ilm', 'scale', 'deployment/ntp', '--replicas=0']);
    expect(r.code).toBe(0);
    expect(calls[0].args).toEqual(['--kubeconfig', w.env.KUBECONFIG_PATH, '--context', 'kind-throwaway-ilm', '-n', 'ilm', 'scale', 'deployment/ntp', '--replicas=0']);
    for (const name of ['KUBECONFIG', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'KUBERNETES_SERVICE_HOST']) {
        expect(calls[0].env?.[name], `${name} is removed`).toBeUndefined();
    }
});
