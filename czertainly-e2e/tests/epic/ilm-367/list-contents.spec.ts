/**
 * list-contents — Epic ilm#367: which certificates a group member, an owner or a list-grant holder sees and opens (S4, S6, S29), and the allowed actions of an all-resources role with one denied object (S30).
 * WHY: the list filter joins ownership, grants and group access; a group deny removes only the access gained through the group.
 * HOW: the restricted account takes a persona's role per test; objects are made by the administrator and removed by the cleanup.
 */

import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, Json, adminApi, createGroup, send, sendOk } from '../../../utils/epicOwnership';
import { Persona, actionsByObject, allowedActions, listedCertificates, newKeyMaterial, uploadCertificate, Keys } from '../../../utils/epicVisibility';

const REGRESSION = ['@epic-367', '@regression'];

test.describe.configure({ timeout: 240_000 });

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
let keys: Keys;
let cleanup = new Cleanup();
const run = uniqueName('e367').toLowerCase();

test.beforeAll(async () => {
    test.setTimeout(90_000);
    env = loadEnv();
    grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    admin = adminApi(grant, env);
    persona = await Persona.open(admin, grant, env);
    keys = newKeyMaterial();
});

test.afterEach(async () => {
    test.setTimeout(test.info().timeout + 300_000);
    try {
        await persona.restore();
    } finally {
        await cleanup.run(admin);
        cleanup = new Cleanup();
    }
});

test.afterAll(async () => {
    try {
        await persona?.dispose();
    } finally {
        await admin?.dispose();
        await grant?.dispose();
    }
});

const groupAllow = (...groups: Array<{ uuid: string; name: string }>) => ({
    name: 'groups', actions: [], objects: groups.map((g) => ({ uuid: g.uuid, name: g.name, allow: ['members'] })),
});

test.describe('certificate list contents', () => {
    test('S4: an object in two allowed groups is listed once, and counts match', { tag: REGRESSION }, async () => {
        const g1 = await createGroup(admin, cleanup, `${run}-s4-g1`);
        const g2 = await createGroup(admin, cleanup, `${run}-s4-g2`);
        const certA = await uploadCertificate(admin, cleanup, keys, `${run}-s4-a.example.com`, { groups: [g1.uuid, g2.uuid] });
        const certB = await uploadCertificate(admin, cleanup, keys, `${run}-s4-b.example.com`, { groups: [g1.uuid] });
        await persona.become(cleanup, `${run}-s4-role`, { allowAllResources: false, resources: [groupAllow(g1, g2)] });

        for (const itemsPerPage of [1, 2, 10]) {
            const listed = await listedCertificates(persona.api, itemsPerPage);
            expect([...listed.uuids].sort(), `page size ${itemsPerPage}: every certificate once over all pages`).toEqual([certA.uuid, certB.uuid].sort());
            expect(listed.totalItems, `page size ${itemsPerPage}: the count`).toBe(2);
        }
        const twoPerPage = await listedCertificates(persona.api, 2);
        expect(twoPerPage.pages[0].sort(), 'both certificates fit the first page of two').toEqual([certA.uuid, certB.uuid].sort());

        const statistics = (await sendOk(persona.api, 'GET', '/api/v1/statistics')).json as Json;
        expect(statistics.totalCertificates, 'the dashboard statistics count').toBe(2);
    });

    test('S6: an object in an allowed and a denied group is neither listed nor opened', { tag: REGRESSION }, async () => {
        const g = await createGroup(admin, cleanup, `${run}-s6-g`);
        const d = await createGroup(admin, cleanup, `${run}-s6-d`);
        const certD = await uploadCertificate(admin, cleanup, keys, `${run}-s6-d.example.com`, { groups: [g.uuid, d.uuid] });
        const certG = await uploadCertificate(admin, cleanup, keys, `${run}-s6-g.example.com`, { groups: [g.uuid] });
        const denyD = { uuid: d.uuid, name: d.name, allow: [], deny: ['members'] };

        await persona.become(cleanup, `${run}-s6-role-1`, {
            allowAllResources: false,
            resources: [{ name: 'groups', actions: [], objects: [{ uuid: g.uuid, name: g.name, allow: ['members'], deny: [] }, denyD] }],
        });
        let listed = (await listedCertificates(persona.api)).uuids;
        expect(listed, 'members on G, deny members on D: C-d is not listed').not.toContain(certD.uuid);
        expect(listed, 'members on G, deny members on D: C-g stays listed').toContain(certG.uuid);
        expect((await send(persona.api, 'GET', `/api/v1/certificates/${certD.uuid}`)).status, 'the detail of C-d').toBe(403);

        await persona.restore();
        await persona.become(cleanup, `${run}-s6-role-2`, {
            allowAllResources: false, resources: [{ name: 'groups', actions: ['members'], objects: [denyD] }],
        });
        listed = (await listedCertificates(persona.api)).uuids;
        expect(listed, 'members on the whole resource, deny members on D: C-d is not listed').not.toContain(certD.uuid);
        expect(listed, 'members on the whole resource, deny members on D: C-g stays listed').toContain(certG.uuid);
    });

    test('S29: a group deny does not hide an object from its owner or from a list grant', { tag: REGRESSION }, async () => {
        const g = await createGroup(admin, cleanup, `${run}-s29-g`);
        const d = await createGroup(admin, cleanup, `${run}-s29-d`);
        const denyD = { uuid: d.uuid, name: d.name, allow: [], deny: ['members'] };

        const owned = await uploadCertificate(admin, cleanup, keys, `${run}-s29-owned.example.com`, { groups: [g.uuid, d.uuid], ownerUuid: persona.userUuid });
        await persona.become(cleanup, `${run}-s29-role-1`, {
            allowAllResources: false,
            resources: [{ name: 'groups', actions: [], objects: [{ uuid: g.uuid, name: g.name, allow: ['members'], deny: [] }, denyD] }],
        });
        expect((await listedCertificates(persona.api)).uuids, 'the owner: C-d is listed').toContain(owned.uuid);
        expect((await send(persona.api, 'GET', `/api/v1/certificates/${owned.uuid}`)).status, 'the owner: the detail of C-d').toBe(200);

        await persona.restore();
        const foreign = await uploadCertificate(admin, cleanup, keys, `${run}-s29-foreign.example.com`, { groups: [g.uuid, d.uuid] });
        await persona.become(cleanup, `${run}-s29-role-2`, {
            allowAllResources: false,
            resources: [
                { name: 'certificates', actions: ['list', 'detail'] },
                { name: 'raProfiles', actions: ['members'] },
                { name: 'groups', actions: [], objects: [denyD] },
            ],
        });
        expect((await listedCertificates(persona.api)).uuids, 'a list grant: C-d is listed').toContain(foreign.uuid);
        expect((await send(persona.api, 'GET', `/api/v1/certificates/${foreign.uuid}`)).status, 'a list grant: the detail of C-d').toBe(200);
    });
});

test.describe('all-resources role with an object deny', () => {
    test('S30: an all-resources role with a deny on one object', { tag: REGRESSION }, async () => {
        const certX = await uploadCertificate(admin, cleanup, keys, `${run}-s30-x.example.com`);
        const certY = await uploadCertificate(admin, cleanup, keys, `${run}-s30-y.example.com`);
        await persona.become(cleanup, `${run}-s30-role`, {
            allowAllResources: true,
            resources: [{ name: 'certificates', actions: [], objects: [{ uuid: certX.uuid, name: certX.cn, allow: [], deny: ['update'] }] }],
        });

        const reported = actionsByObject(await allowedActions(persona.api, 'certificates', [certX.uuid, certY.uuid]));
        expect(reported[certX.uuid], 'C-x: update is not reported').not.toContain('update');
        expect(reported[certY.uuid], 'C-y: update is reported').toContain('update');

        const ownerOf = async (uuid: string) => ((await sendOk(admin, 'GET', `/api/v1/certificates/${uuid}`)).json as Json).owner ?? null;
        const ownerBefore = await ownerOf(certX.uuid);
        expect((await send(persona.api, 'PATCH', `/api/v1/certificates/${certX.uuid}`, { ownerUuid: persona.userUuid })).status, 'C-x: the PATCH').toBe(403);
        expect(await ownerOf(certX.uuid), 'C-x is unchanged').toEqual(ownerBefore);
        expect((await send(persona.api, 'PATCH', `/api/v1/certificates/${certY.uuid}`, { ownerUuid: persona.userUuid })).status, 'C-y: the PATCH succeeds').toBeLessThan(300);
    });
});
