/**
 * webhookDefinitions through the real guard against a loopback core: the content-type template callback is sent for JSON and XML
 * only, to the webhook connector the helper finds itself; a connector the caller hands in is never registered as a callback target.
 */
import { APIRequestContext, expect, test } from '@playwright/test';
import { guardApiWithSeams } from '../../utils/regression/guard/createGuard';
import { webhookDefinitions } from '../../utils/regression/events/notificationConnector';
import { OwnObjectViolation } from '../../utils/regression/ledger/ownership';
import { LoopbackServer } from './helpers/loopbackServer';
import { registerGuardRig } from './helpers/guardRig';

const RUN = 'qa-reg-20261217-120000-wh01';
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HOOK = U(41);
const OTHER = U(42);
const GROUP = U(50);
const TEMPLATE = { JSON: U(51), XML: U(52) };
const HOOK_ROW = { uuid: HOOK, name: 'webhook-np', status: 'connected', functionGroups: [{ functionGroupCode: 'notificationProvider', kinds: ['WEBHOOK'] }] };
const DEFS = [{ uuid: U(60), name: 'data_webhookUrl' }, { uuid: U(61), name: 'data_contentType' }, { uuid: GROUP, name: 'group_contentTemplate' }];
const callbackPath = (uuid: string) => `/api/v1/connectors/${uuid}/notificationProvider/WEBHOOK/callback`;

let callbackStatus = 200;
const get: Record<string, unknown> = {
    '/api/v1/connectors': [HOOK_ROW],
    [`/api/v2/connectors/${HOOK}`]: { uuid: HOOK, version: 'v1' },
    [`/api/v1/connectors/${HOOK}/health`]: { status: 'ok' },
    [`/api/v1/connectors/${HOOK}/attributes/notificationProvider/WEBHOOK`]: DEFS,
    [`/api/v1/connectors/${OTHER}/attributes/notificationProvider/WEBHOOK`]: DEFS,
};

let A: LoopbackServer;
let raw: APIRequestContext;
let BASE_URL: string;

registerGuardRig({
    answer: (a) => {
        if (a.method === 'GET' || a.method === 'HEAD') return get[a.url] ? { status: 200, body: get[a.url] } : { status: 404, body: {} };
        if (a.method === 'POST' && a.url === callbackPath(HOOK)) {
            const contentType = JSON.parse(a.body).pathVariable.contentType as 'JSON' | 'XML';
            return { status: callbackStatus, body: [{ uuid: TEMPLATE[contentType], name: `data_contentTemplate_${contentType.toLowerCase()}` }] };
        }
        return undefined;
    },
    beforeEachTest: () => { callbackStatus = 200; },
}, (rig) => {
    A = rig.A;
    raw = rig.raw;
    BASE_URL = rig.BASE_URL;
});

const guard = () => guardApiWithSeams(raw, { lines: [], runId: RUN, tier: null, env: { BASE_URL } });
const hook = { uuid: HOOK, name: 'webhook-np', kind: 'WEBHOOK' as const };
const callbacks = () => A.mutations().map((a) => ({ url: a.url, body: JSON.parse(a.body) }));

test('JSON and XML: the template callback goes to the found connector and its definition is added; RAW_JSON sends nothing', async () => {
    for (const contentType of ['JSON', 'XML'] as const) {
        A.reset();
        const defs = await webhookDefinitions(guard(), hook, contentType);
        expect(defs.map((d) => d.uuid), contentType).toEqual([...DEFS.map((d) => d.uuid), TEMPLATE[contentType]]);
        expect(callbacks(), contentType).toEqual([{ url: callbackPath(HOOK), body: { uuid: GROUP, name: 'group_contentTemplate', pathVariable: { contentType } } }]);
    }
    A.reset();
    expect(await webhookDefinitions(guard(), hook, 'RAW_JSON')).toEqual(DEFS);
    expect(A.mutations(), 'RAW_JSON has no template callback').toEqual([]);
});

test('a connector the caller hands in, or another kind, is refused before anything is registered or sent', async () => {
    const g = guard();
    await expect(webhookDefinitions(g, { uuid: OTHER, name: 'someone-else', kind: 'WEBHOOK' }, 'JSON')).rejects.toThrow(/not the webhook notification connector/);
    await expect(webhookDefinitions(g, { ...hook, kind: 'EMAIL' }, 'JSON')).rejects.toThrow(/not the webhook notification connector/);
    expect(A.mutations()).toEqual([]);
    const refused = await g.post(callbackPath(OTHER), { data: { uuid: GROUP, name: 'group_contentTemplate', pathVariable: { contentType: 'JSON' } } }).then(() => 'sent', (e) => (e instanceof OwnObjectViolation ? e.kind : String(e)));
    expect(refused, 'the handed-in connector was not registered').toBe('request');
    expect(A.mutations()).toEqual([]);
});

test('a callback that does not answer 200 fails the helper with the status', async () => {
    callbackStatus = 500;
    await expect(webhookDefinitions(guard(), hook, 'XML')).rejects.toThrow(/XML template callback of webhook-np answered 500/);
});
