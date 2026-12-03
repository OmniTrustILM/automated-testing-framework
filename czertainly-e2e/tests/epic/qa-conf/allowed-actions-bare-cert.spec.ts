/**
 * qa-conf-bare-cert: a one-off, not for merge. For a certificate without an RA profile, compares the allowed-actions
 * answer with what the endpoints do (list, detail, update) for a user with certificate grants and RA profile detail but
 * not members, and two controls: the same user with RA profile members, and the administrator. Grep @qa-conf-bare-cert.
 */
import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, Json, adminApi, createGroup, send } from '../../../utils/epicOwnership';
import { getCertificateKeyUuid } from '../../../utils/keyUtils';
import { Persona, actionsByObject, allowedActions, uploadCertificate } from '../../../utils/epicVisibility';
import { newKeyMaterial } from '../../../utils/regression/pkiBuilders';

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
const cleanup = new Cleanup();
const run = uniqueName('qa-conf-barecert').toLowerCase();

test.beforeAll(async () => {
    test.setTimeout(90_000);
    env = loadEnv();
    grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    admin = adminApi(grant, env);
    persona = await Persona.open(admin, grant, env);
});

test.afterAll(async () => {
    test.setTimeout(300_000);
    try {
        await persona?.restore();
    } finally {
        await cleanup.run(admin);
        await persona?.dispose();
        await admin?.dispose();
        await grant?.dispose();
    }
});

async function probe(api: APIRequestContext, label: string, uuid: string, cn: string, groupUuid: string): Promise<Record<string, unknown>> {
    const answer = await allowedActions(api, 'certificates', [uuid]);
    const listed = await send(api, 'POST', '/api/v1/certificates', {
        itemsPerPage: 10, pageNumber: 1, filters: [{ fieldSource: 'property', fieldIdentifier: 'COMMON_NAME', condition: 'EQUALS', value: cn }],
    });
    const detail = await send(api, 'GET', `/api/v1/certificates/${uuid}`);
    const update = await send(api, 'PATCH', `/api/v1/certificates/${uuid}`, { groupUuids: [groupUuid] });
    const result = {
        allowedActionsStatus: answer.status,
        reported: answer.status === 200 ? (actionsByObject(answer)[uuid] ?? 'LEFT OUT') : answer.text.slice(0, 200),
        listStatus: listed.status,
        listed: listed.status === 200 ? ((listed.json as Json).certificates ?? []).some((c: Json) => c.uuid === uuid) : listed.text.slice(0, 200),
        detail: `${detail.status} ${detail.status >= 300 ? detail.text.slice(0, 200) : ''}`.trim(),
        update: `${update.status} ${update.status >= 300 ? update.text.slice(0, 200) : ''}`.trim(),
    };
    console.log(`barecert | ${label} | ${JSON.stringify(result)}`);
    return result;
}

test('allowed-actions of a certificate without an RA profile against the endpoints', { tag: ['@qa-conf-bare-cert'] }, async () => {
    test.setTimeout(420_000);
    const keys = newKeyMaterial();
    const bare = await uploadCertificate(admin, cleanup, keys, `${run}-bare.example.com`);
    const key = await getCertificateKeyUuid(admin, bare.uuid);
    if (key) cleanup.key(key);
    const group = await createGroup(admin, cleanup, `${run}-g`);
    const info = await send(admin, 'GET', '/api/v1/info');
    console.log(`barecert build | ${info.text.slice(0, 300)}`);
    const raProfileOf = await send(admin, 'GET', `/api/v1/certificates/${bare.uuid}`);
    console.log(`barecert | certificate raProfile: ${JSON.stringify((raProfileOf.json as Json)?.raProfile ?? null)} owner: ${JSON.stringify((raProfileOf.json as Json)?.ownerUuid ?? null)}`);

    const certGrants = { name: 'certificates', actions: ['list', 'detail', 'update', 'delete'] };
    const results: Record<string, unknown>[] = [];
    for (const round of [1, 2]) {
        await persona.become(cleanup, `${run}-detail-r${round}`, { allowAllResources: false, resources: [certGrants, { name: 'raProfiles', actions: ['list', 'detail'] }] });
        results.push(await probe(persona.api, `round ${round}: RA profile detail, no members`, bare.uuid, bare.cn, group.uuid));
    }
    await persona.become(cleanup, `${run}-members`, { allowAllResources: false, resources: [certGrants, { name: 'raProfiles', actions: ['list', 'detail', 'members'] }] });
    results.push(await probe(persona.api, 'control: RA profile detail and members', bare.uuid, bare.cn, group.uuid));
    await persona.restore();
    results.push(await probe(admin, 'control: administrator', bare.uuid, bare.cn, group.uuid));
    expect(results.length).toBe(4);
});
