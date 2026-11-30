/**
 * menu — Epic ilm#367: allowedListings of the profile follow grants, ownership and group access (S1).
 * WHY: the menu shows Certificates, Keys and Secrets only to a user who can open them; Core decides through allowedListings.
 * HOW: the restricted account takes the persona of each row of the decision table; its own profile is read and compared with the row.
 */

import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { pollUntil } from '../../../utils/regression/wait';
import { PermissionDocument } from '../../../utils/regression/rbac/authApi';
import { Cleanup, adminApi, createGroup } from '../../../utils/epicOwnership';
import { Persona, createSecret, createVaultProfile, newKeyMaterial, readProfileOf, uploadCertificate } from '../../../utils/epicVisibility';

const REGRESSION = ['@epic-367', '@regression'];

test.describe.configure({ timeout: 360_000 });

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
let cleanup = new Cleanup();
const run = uniqueName('e367').toLowerCase();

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
        try {
            await persona?.restore();
        } finally {
            await cleanup.run(admin);
        }
    } finally {
        cleanup = new Cleanup();
        try {
            await persona?.dispose();
        } finally {
            await admin?.dispose();
            await grant?.dispose();
        }
    }
});

interface Row {
    persona: string;
    shown: { certificates: boolean; keys: boolean; secrets: boolean };
}

const shown = (certificates: boolean, keys: boolean, secrets: boolean) => ({ certificates, keys, secrets });

test.describe('menu listings', () => {
    test('S1: allowedListings follows grants, ownership and group access', { tag: REGRESSION }, async () => {
        const g = await createGroup(admin, cleanup, `${run}-s1-g`);
        const gd = await createGroup(admin, cleanup, `${run}-s1-gd`);
        const d = await createGroup(admin, cleanup, `${run}-s1-d`);
        const vault = await createVaultProfile(admin, cleanup, `${run}-s1-vp`);
        const keys = newKeyMaterial();
        const c1 = await uploadCertificate(admin, cleanup, keys, `${run}-s1-c1.example.com`);
        await createSecret(admin, cleanup, vault, `${run}-s1-g`, { groups: [g.uuid] });
        await createSecret(admin, cleanup, vault, `${run}-s1-gd`, { groups: [gd.uuid, d.uuid] });

        const alone = (doc: PermissionDocument): PermissionDocument => doc;
        const cases: Array<Row & { doc?: PermissionDocument }> = [
            { persona: 'P0', shown: shown(false, false, false) },
            { persona: 'P-create', shown: shown(true, false, false), doc: alone({ allowAllResources: false, resources: [{ name: 'certificates', actions: ['create'] }] }) },
            {
                persona: 'P-group', shown: shown(false, false, true),
                doc: alone({ allowAllResources: false, resources: [{ name: 'groups', actions: [], objects: [{ uuid: g.uuid, name: g.name, allow: ['members'], deny: [] }] }] }),
            },
            {
                // S-gd sits in the allowed group and in D, and that group holds no other secret: nothing is left to list
                persona: 'P-denied', shown: shown(false, false, false),
                doc: alone({ allowAllResources: false, resources: [{ name: 'groups', actions: [], objects: [{ uuid: gd.uuid, name: gd.name, allow: ['members'], deny: [] }, { uuid: d.uuid, name: d.name, allow: [], deny: ['members'] }] }] }),
            },
            {
                persona: 'P-objgrant', shown: shown(true, false, false),
                doc: alone({ allowAllResources: false, resources: [{ name: 'certificates', actions: [], objects: [{ uuid: c1.uuid, name: c1.cn, allow: ['list'], deny: [] }] }] }),
            },
            {
                persona: 'P-objgrant-detail', shown: shown(false, false, false),
                doc: alone({ allowAllResources: false, resources: [{ name: 'certificates', actions: [], objects: [{ uuid: c1.uuid, name: c1.cn, allow: ['detail'], deny: [] }] }] }),
            },
            { persona: 'P-owner', shown: shown(false, false, true) },
        ];

        for (const row of cases) {
            await test.step(row.persona, async () => {
                // the account owns S-own only from its own row on, so the rows before it are users without any object
                if (row.persona === 'P-owner') await createSecret(admin, cleanup, vault, `${run}-s1-own`, { ownerUuid: persona.userUuid });
                if (row.doc) await persona.become(cleanup, `${run}-s1-${row.persona.toLowerCase()}`, row.doc);
                else await persona.becomeRoleless();
                const listings = async () => (await readProfileOf(persona.api)).allowedListings;
                const wanted = (l: string[]) => (['certificates', 'keys', 'secrets'] as const).every((r) => l.includes(r) === row.shown[r]);
                const got = await pollUntil(listings, wanted, { timeoutMs: 45_000, intervalMs: 1_500, onTimeout: 'return' });
                for (const always of ['dashboard', 'approvals']) expect(got, `${row.persona}: ${always} is listed`).toContain(always);
                for (const resource of ['certificates', 'keys', 'secrets'] as const) {
                    expect(got.includes(resource), `${row.persona}: ${resource} ${row.shown[resource] ? 'shown' : 'hidden'}`).toBe(row.shown[resource]);
                }
            });
        }
    });
});
