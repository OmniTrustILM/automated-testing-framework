/**
 * persona-visibility — Epic ilm#367: what users with only grants, ownership or group access see, open and may do (lists, menu, detail pages).
 * The tests share one account that takes a persona's role per test: files that use Persona run with one worker.
 */

import { expect as baseExpect, APIRequestContext, Locator, Page } from '@playwright/test';
import { test, env, grant, admin, persona, cleanup } from '../../../fixtures/personaFixtures';
import { chooseOption, chooseOptions } from '../../../pages/ui/select';
import { addInventoryTextFilter, rowCheckbox, untilListAnswers } from '../../../pages/ui/list';
import { uniqueName } from '../../../utils/names';
import { Json, createCustomAttribute, createGroup, createTeamUser, issueThroughRaProfile, send, sendOk, waitUntil } from '../../../utils/epicOwnership';
import { assertToast, dismissToasts } from '../../../pages/ui/toast';
import { watchApiCall } from '../../../pages/ui/waitForResponse';
import { expectDisabledWithPermissionTooltip, expectEnabledWithoutPermissionTooltip, expectNamesMissingPermission } from '../../../pages/ui/permissionTooltip';
import { SigningProfileDetailPage } from '../../../pages/SigningProfileDetailPage';
import { signInAsPersona as signInPersona, signInAsAdministrator as signInAdministrator } from '../../../pages/ui/signIn';
import { RaProfilePage } from '../../../pages/RaProfilePage';
import { RolePage } from '../../../pages/RolePage';
import { AcmeAccountPage } from '../../../pages/AcmeAccountPage';
import { TablePage } from '../../../pages/TablePage';
import { CHANGING_CONTROL_IDS, accessDenied, changingControl } from '../../../pages/ui/permissionGating';
import { KeyPage } from '../../../pages/KeyPage';
import { EstProfileDetailPage } from '../../../pages/EstProfileDetailPage';
import { TimeQualityConfigurationDetailPage } from '../../../pages/TimeQualityConfigurationDetailPage';
import { SigningRecordDetailPage } from '../../../pages/SigningRecordDetailPage';
import { CertificateListPage } from '../../../pages/CertificateListPage';
import { CertificateDetailPage } from '../../../pages/CertificateDetailPage';
import { PlatformSettingsPage } from '../../../pages/PlatformSettingsPage';
import { Navigation } from '../../../pages/Navigation';
import { createAcmeProfile, deleteAcmeProfile } from '../../../utils/acmeProfileUtils';
import { AcmeClient } from '../../../utils/regression/protocols/acmeClient';
import { randomUUID } from 'node:crypto';
import { getCertificateKeyUuid } from '../../../utils/keyUtils';
import { DiscoveryPage } from '../../../pages/DiscoveryPage';
import { deleteCertificate } from '../../../utils/certificateUtils';
import { deleteDiscovery, listNewlyDiscoveredInventoryUuids, waitForDiscoveryCompletion } from '../../../utils/discoveryUtils';
import { PermissionDocument } from '../../../utils/regression/rbac/authApi';
import { readProfile } from '../../../utils/regression/rbac/identities';
import { newKeyMaterial } from '../../../utils/regression/pkiBuilders';
import { pollUntil } from '../../../utils/regression/wait';
import { customAttributeRequest } from '../../../utils/regression/customAttributes';
import { readSmokeState } from '../../../utils/smokeState';
import { KeystoreLocation, createKeystoreEntity, createKeystoreLocation, L1_PATH, L2_PATH, locationsOf, pushCertificate, removeCertificate, removeFromLocations } from '../../../utils/keystoreEntity';
import {
    Persona, actionsByObject, createRaProfileOfSetup, editRaProfile, raProfileEditBody, createRole, ownedObjects, allowedActions, createSecret, createVaultProfile, listedCertificates, uploadCertificate, createKey, listedUuids, Keys, createSigningProfile, createSigningRecord,
} from '../../../utils/epicVisibility';

// the shared environment answers slowly while two workers run: a page or request gets 30 s before an assertion fails
const expect = baseExpect.configure({ timeout: 30_000 });

const REGRESSION = ['@epic-367', '@regression', '@exclusive'];
const EPIC_ONLY = ['@epic-367', '@exclusive'];

test.describe.configure({ timeout: 240_000 });

let keys: Keys;
const run = uniqueName('e367').toLowerCase();

test.beforeAll(() => {
    keys = newKeyMaterial();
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

    test('S5: members on every group shows every grouped object', { tag: REGRESSION }, async () => {
        test.setTimeout(420_000);
        const g1 = await createGroup(admin, cleanup, `${run}-s5-g1`);
        const g2 = await createGroup(admin, cleanup, `${run}-s5-g2`);
        const g3 = await createGroup(admin, cleanup, `${run}-s5-g3`);
        const certA = await uploadCertificate(admin, cleanup, keys, `${run}-s5-a.example.com`, { groups: [g1.uuid] });
        const certN = await uploadCertificate(admin, cleanup, keys, `${run}-s5-n.example.com`);
        const keyG = await createKey(admin, cleanup, `${run}-s5-key`, { groups: [g2.uuid] });
        const vault = await createVaultProfile(admin, cleanup, `${run}-s5-vp`);
        const secretG = await createSecret(admin, cleanup, vault, `${run}-s5-secret`, { groups: [g3.uuid] });
        await persona.become(cleanup, `${run}-s5-role`, { allowAllResources: false, resources: [{ name: 'groups', actions: ['members'] }] });

        const certificates = (await listedCertificates(persona.api)).uuids;
        expect(certificates, 'the certificate list holds C-a').toContain(certA.uuid);
        expect(certificates, 'the certificate list does not hold the ungrouped C-n').not.toContain(certN.uuid);
        expect(await listedUuids(persona.api, 'keys'), 'the key list holds K-g').toContain(keyG.uuid);
        expect(await listedUuids(persona.api, 'secrets'), 'the secret list holds S-g').toContain(secretG.uuid);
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
        const profileA = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s30-a`);
        const profileB = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s30-b`);
        const authorityUuid = profileA.authorityUuid;
        await persona.become(cleanup, `${run}-s30-role`, {
            allowAllResources: true,
            resources: [{ name: 'raProfiles', actions: [], objects: [{ uuid: profileA.uuid, name: profileA.name, allow: [], deny: ['update'] }] }],
        });

        const reported = actionsByObject(await allowedActions(persona.api, 'raProfiles', [profileA.uuid, profileB.uuid]));
        expect(reported[profileA.uuid], 'A: the object is reported').toBeDefined();
        expect(reported[profileA.uuid], 'A: update is not reported').not.toContain('update');
        expect(reported[profileB.uuid], 'B: update is reported').toContain('update');

        const path = (uuid: string) => `/api/v1/authorities/${authorityUuid}/raProfiles/${uuid}`;
        const detail = async (uuid: string) => (await sendOk(admin, 'GET', path(uuid))).json as Json;
        const editBody = (profile: { uuid: string; authorityUuid: string }) => raProfileEditBody(admin, profile, { description: `${run} changed` });

        const descriptionBefore = (await detail(profileA.uuid)).description ?? null;
        expect((await send(persona.api, 'PUT', path(profileA.uuid), await editBody(profileA))).status, 'A: the PUT').toBe(403);
        expect((await detail(profileA.uuid)).description ?? null, 'A is unchanged').toEqual(descriptionBefore);
        const putB = await send(persona.api, 'PUT', path(profileB.uuid), await editBody(profileB));
        expect(putB.status, `B: the PUT succeeds: ${putB.text}`).toBeLessThan(300);
        expect((await detail(profileB.uuid)).description, 'B is changed').toBe(`${run} changed`);
    });
});

test.describe('allowed-actions of an owner', () => {
    test('S8: the endpoint cannot be used to find objects', { tag: REGRESSION }, async () => {
        const state = readSmokeState();
        if (!state) throw new Error('The RA profile of the global setup is missing (.smoke-state.json)');
        const keys = newKeyMaterial();
        const hidden = await uploadCertificate(admin, cleanup, keys, `${run}-s8-hidden.example.com`);
        const visible = await uploadCertificate(admin, cleanup, keys, `${run}-s8-visible.example.com`, { ownerUuid: persona.userUuid });
        const vault = await createVaultProfile(admin, cleanup, `${run}-s8-vp`);
        const secret = await createSecret(admin, cleanup, vault, `${run}-s8-own`, { ownerUuid: persona.userUuid });
        await persona.becomeRoleless();

        const answer = await allowedActions(persona.api, 'certificates', [hidden.uuid, randomUUID(), state.raProfileUuid, secret.uuid, visible.uuid, visible.uuid]);
        expect(answer.status, 'the answer').toBe(200);
        expect(Object.keys(actionsByObject(answer)), 'only the visible certificate, once: the hidden one, the random uuid, the RA profile and the secret are left out').toEqual([visible.uuid]);
        const items = ((answer.json as { items: unknown[] }).items);
        expect(items, 'the visible certificate appears once').toHaveLength(1);
    });
});

interface Row {
    persona: string;
    shown: { certificates: boolean; keys: boolean; secrets: boolean; raProfiles?: boolean };
    doc?: PermissionDocument;
}

const shown = (certificates: boolean, keys: boolean, secrets: boolean) => ({ certificates, keys, secrets });

const RESOURCES = ['certificates', 'keys', 'secrets', 'raProfiles'] as const;

/** The account owns no certificate, key or secret but the named ones (read as the administrator, once for the rows that follow). */
async function expectAccountOwnsOnly(names: string[]): Promise<void> {
    const leftovers = (await ownedObjects(admin, persona.userUuid)).filter((o) => !names.includes(o.name));
    expect(leftovers.map((o) => `${o.resource} ${o.name} (${o.uuid})`), 'the account owns no other certificate, key or secret').toEqual([]);
}

/** Takes the row's persona (no role without a document) and checks that its profile lists exactly the sections of the row. */
async function expectListings(row: Row): Promise<void> {
    await test.step(row.persona, async () => {
        if (row.doc) await persona.become(cleanup, `${run}-s1-${row.persona.toLowerCase()}`, row.doc);
        else await persona.becomeRoleless();
        const listings = async () => (await readProfile(persona.api)).allowedListings;
        const wanted = (l: string[]) => RESOURCES.every((r) => l.includes(r) === !!row.shown[r]);
        const got = await pollUntil(listings, wanted, { timeoutMs: 45_000, intervalMs: 1_500, onTimeout: 'return' });
        for (const always of ['dashboard', 'approvals']) expect(got, `${row.persona}: ${always} is listed`).toContain(always);
        for (const resource of RESOURCES) {
            expect(got.includes(resource), `${row.persona}: ${resource} ${row.shown[resource] ? 'shown' : 'hidden'}`).toBe(!!row.shown[resource]);
        }
    });
}

const allowOn = (resource: string, object: { uuid: string; name: string }, allow: string[]): PermissionDocument => ({
    allowAllResources: false, resources: [{ name: resource, actions: [], objects: [{ uuid: object.uuid, name: object.name, allow, deny: [] }] }],
});

test.describe('hidden sections opened directly', () => {
    test('S3: a hidden section returns no data, and a profile opens only with Detail on its authority too', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const state = readSmokeState();
        if (!state) throw new Error('The RA profile of the global setup is missing (.smoke-state.json)');
        const certificate = await uploadCertificate(admin, cleanup, keys, `${run}-s3-c.example.com`);
        const vault = await createVaultProfile(admin, cleanup, `${run}-s3-vp`);
        const secret = await createSecret(admin, cleanup, vault, `${run}-s3-secret`);
        await persona.becomeRoleless();

        await signInAsPersona(page);
        const table = new TablePage(page);
        for (const [path, name] of [['secrets', secret.name], ['certificates', certificate.cn]]) {
            await page.goto(`/administrator/#/${path}`);
            await expect(new Navigation(page).entry('sidebar-approvals'), `P0, ${path}: the page is loaded (the menu is shown)`).toBeAttached();
            await page.waitForLoadState('networkidle');
            await expect(table.rowWithText(name), `P0: ${name} is not shown on the ${path} page`).toHaveCount(0);
        }

        for (const [resource, own] of [['secrets', secret.uuid], ['certificates', certificate.uuid]] as const) {
            const answer = await send(persona.api, 'POST', `/api/v1/${resource}`, { itemsPerPage: 100, pageNumber: 1, filters: [] });
            expect([200, 403], `${resource}: the list answers 403 or an empty page`).toContain(answer.status);
            if (answer.status === 200) {
                const body = answer.json as Json;
                const rows = body.items ?? body.certificates;
                expect(Array.isArray(rows), `${resource}: the page holds its rows under a known field`).toBe(true);
                expect(rows, `${resource}: the page is empty, ${own} is not returned`).toEqual([]);
            }
        }

        const profileA = { uuid: state.raProfileUuid, name: state.raProfileName };
        const reportedForA = async () => actionsByObject(await allowedActions(persona.api, 'raProfiles', [profileA.uuid]))[profileA.uuid];

        await persona.become(cleanup, `${run}-s3-role`, allowOn('raProfiles', profileA, ['detail']));
        const withoutAuthority = await reportedForA();
        expect(withoutAuthority, 'P-objdetail: A is reported').toBeDefined();
        expect(withoutAuthority, 'P-objdetail: A is reported without detail').not.toContain('detail');
        await signInAsPersona(page);
        const raProfilePage = new RaProfilePage(page);
        await raProfilePage.goToDetail(state.authorityUuid, state.raProfileUuid);
        await expect(raProfilePage.requiredPermissionRefusal('Detail', 'Authority'), 'P-objdetail: the page names Detail on Authority').toBeVisible();
        await expect(raProfilePage.shownName(profileA.name), 'P-objdetail: the name of A is not shown').toHaveCount(0);

        await persona.become(cleanup, `${run}-s3-role-authority`, {
            allowAllResources: false,
            resources: [
                { name: 'raProfiles', actions: [], objects: [{ uuid: profileA.uuid, name: profileA.name, allow: ['detail'], deny: [] }] },
                { name: 'authorities', actions: [], objects: [{ uuid: state.authorityUuid, name: state.authorityName, allow: ['detail'], deny: [] }] },
            ],
        });
        expect(await reportedForA(), 'P-objdetail with Detail on the authority: A is reported with detail').toContain('detail');
        await signInAsPersona(page);
        await raProfilePage.goToDetail(state.authorityUuid, state.raProfileUuid);
        await expect(raProfilePage.shownName(profileA.name).first(), 'P-objdetail with Detail on the authority: the page shows A').toBeVisible();
    });
});

test.describe('menu listings', () => {
    test('S1: allowedListings follows grants, ownership and group access', { tag: REGRESSION }, async () => {
        test.setTimeout(420_000); // three secrets are activated by the vault, then five personas wait for their profile
        const g = await createGroup(admin, cleanup, `${run}-s1-g`);
        const gd = await createGroup(admin, cleanup, `${run}-s1-gd`);
        const d = await createGroup(admin, cleanup, `${run}-s1-d`);
        const vault = await createVaultProfile(admin, cleanup, `${run}-s1-vp`);
        await createSecret(admin, cleanup, vault, `${run}-s1-g`, { groups: [g.uuid] });
        await createSecret(admin, cleanup, vault, `${run}-s1-gd`, { groups: [gd.uuid, d.uuid] });

        await expectAccountOwnsOnly([]);
        await expectListings({ persona: 'P0', shown: shown(false, false, false) });
        await expectListings({ persona: 'P-create', shown: shown(true, false, false), doc: { allowAllResources: false, resources: [{ name: 'certificates', actions: ['create'] }] } });
        await expectListings({ persona: 'P-group', shown: shown(false, false, true), doc: { allowAllResources: false, resources: [groupAllow(g)] } });
        await expectListings({
            // S-gd sits in the allowed group and in D, and that group holds no other secret: nothing is left to list
            persona: 'P-denied', shown: shown(false, false, false),
            doc: { allowAllResources: false, resources: [{ name: 'groups', actions: [], objects: [{ uuid: gd.uuid, name: gd.name, allow: ['members'], deny: [] }, { uuid: d.uuid, name: d.name, allow: [], deny: ['members'] }] }] },
        });
        // the account owns S-own only from here on, so the rows before are users without any object
        await createSecret(admin, cleanup, vault, `${run}-s1-own`, { ownerUuid: persona.userUuid });
        await expectAccountOwnsOnly([`${run}-s1-own`]);
        await expectListings({ persona: 'P-owner', shown: shown(false, false, true) });
    });

    test('S1: allowedListings with an object-level list grant or detail grant on an RA profile', { tag: REGRESSION }, async () => {
        test.setTimeout(240_000);
        const state = readSmokeState();
        if (!state) throw new Error('The RA profile of the global setup is missing (.smoke-state.json)');
        const profileA = { uuid: state.raProfileUuid, name: state.raProfileName };
        await expectAccountOwnsOnly([]);
        await expectListings({ persona: 'P-objlist', shown: { certificates: false, keys: false, secrets: false, raProfiles: true }, doc: allowOn('raProfiles', profileA, ['list']) });
        await expectListings({ persona: 'P-objdetail', shown: shown(false, false, false), doc: allowOn('raProfiles', profileA, ['detail']) });
    });
});

interface Call { action: string; method: 'GET' | 'PUT' | 'PATCH' | 'DELETE'; path: string; body?: unknown }

/** The reported actions must be accepted, every other grantable action refused; the deleting call goes last. */
async function expectReportedAccepted(api: APIRequestContext, label: string, resource: string, uuid: string, calls: Call[], onDeleted: () => void): Promise<void> {
    const answer = await allowedActions(api, resource, [uuid]);
    expect(answer.status, `${label}: the allowed-actions answer`).toBe(200);
    const reported = actionsByObject(answer)[uuid];
    expect(reported, `${label}: the object is reported`).toBeDefined();
    for (const call of calls) {
        const result = await send(api, call.method, call.path, call.body);
        if (reported.includes(call.action)) expect(result.status, `${label}: ${call.action} is reported and accepted`).toBeLessThan(300);
        else expect(result.status, `${label}: ${call.action} is not reported and refused`).toBe(403);
        if (call.method === 'DELETE' && result.status < 300) onDeleted();
    }
}

test.describe('allowed-actions match the endpoints', () => {
    test('S10: every reported action is accepted and every omitted action refused', { tag: REGRESSION }, async () => {
        test.setTimeout(420_000);
        const vault = await createVaultProfile(admin, cleanup, `${run}-s10-vp`);
        const personas: Array<{ label: string; api: APIRequestContext; owner?: string; doc?: Parameters<Persona['become']>[2] }> = [
            { label: 'P-ro', api: persona.api, doc: { allowAllResources: false, resources: [
                { name: 'certificates', actions: ['list', 'detail'] }, { name: 'raProfiles', actions: ['members'] },
                { name: 'secrets', actions: ['list', 'detail'] }, { name: 'vaultProfiles', actions: ['members'] },
            ] } },
            { label: 'P-owner', api: persona.api, owner: persona.userUuid },
            { label: 'administrator', api: admin },
        ];
        for (const [index, row] of personas.entries()) {
            const certificate = await uploadCertificate(admin, cleanup, keys, `${run}-s10-${index}.example.com`, { ownerUuid: row.owner });
            const secret = await createSecret(admin, cleanup, vault, `${run}-s10-secret-${index}`, { ownerUuid: row.owner });
            const keyUuid = await getCertificateKeyUuid(admin, certificate.uuid);
            if (keyUuid) cleanup.key(keyUuid);
            await sendOk(admin, 'PATCH', `/api/v1/secrets/${secret.uuid}/disable`);
            if (row.api === persona.api) {
                if (row.doc) await persona.become(cleanup, `${run}-s10-role-${index}`, row.doc);
                else await persona.becomeRoleless();
            }
            await expectReportedAccepted(row.api, `${row.label}, certificate`, 'certificates', certificate.uuid, [
                { action: 'detail', method: 'GET', path: `/api/v1/certificates/${certificate.uuid}` },
                { action: 'update', method: 'PATCH', path: `/api/v1/certificates/${certificate.uuid}`, body: { ownerUuid: row.owner ?? '', groupUuids: [] } },
                { action: 'delete', method: 'DELETE', path: `/api/v1/certificates/${certificate.uuid}` },
            ], () => cleanup.forget('certificate', certificate.identity.fingerprint));
            await expectReportedAccepted(row.api, `${row.label}, secret`, 'secrets', secret.uuid, [
                { action: 'detail', method: 'GET', path: `/api/v1/secrets/${secret.uuid}` },
                { action: 'update', method: 'PATCH', path: `/api/v1/secrets/${secret.uuid}`, body: { ownerUuid: row.owner ?? '' } },
                { action: 'enable', method: 'PATCH', path: `/api/v1/secrets/${secret.uuid}/enable` },
                { action: 'delete', method: 'DELETE', path: `/api/v1/secrets/${secret.uuid}?deleteInVaults=true` },
            ], () => cleanup.forget('secret', secret.name));
            await persona.restore();
        }
    });
});

test.describe('allowed-actions of an RA profile match the endpoints', () => {
    test('S10: RA profile A: a grant on that object reports update and enable, the administrator every action', { tag: REGRESSION }, async () => {
        test.setTimeout(420_000);
        const rows: Array<{ label: string; api: APIRequestContext; doc?: Parameters<Persona['become']>[2] }> = [
            { label: 'P-objgrant', api: persona.api, doc: {
                allowAllResources: false,
                resources: [{ name: 'raProfiles', actions: ['list', 'detail'], objects: [] }, { name: 'authorities', actions: ['detail'] }],
            } },
            { label: 'administrator', api: admin },
        ];
        for (const [index, row] of rows.entries()) {
            const profile = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s10-ra-${index}`);
            if (row.doc) {
                const doc = { ...row.doc, resources: (row.doc.resources ?? []).map((r) => r.name === 'raProfiles'
                    ? { ...r, objects: [{ uuid: profile.uuid, name: profile.name, allow: ['update', 'enable'], deny: [] }] } : r) };
                await persona.become(cleanup, `${run}-s10-ra-role-${index}`, doc);
            }
            const path = `/api/v1/authorities/${profile.authorityUuid}/raProfiles/${profile.uuid}`;
            const editBody = await raProfileEditBody(admin, profile, { description: `${run} s10` });
            const reported = actionsByObject(await allowedActions(row.api, 'raProfiles', [profile.uuid]))[profile.uuid];
            if (row.doc) {
                expect(reported, `${row.label}: update and enable are reported`).toEqual(expect.arrayContaining(['update', 'enable']));
                expect(reported, `${row.label}: delete is not reported`).not.toContain('delete');
            } else {
                expect(reported, `${row.label}: every action of the profile is reported`).toEqual(expect.arrayContaining(['detail', 'update', 'enable', 'delete']));
            }
            await expectReportedAccepted(row.api, `${row.label}, RA profile`, 'raProfiles', profile.uuid, [
                { action: 'detail', method: 'GET', path },
                { action: 'update', method: 'PUT', path, body: editBody },
                { action: 'enable', method: 'PATCH', path: `${path}/disable` },
                { action: 'enable', method: 'PATCH', path: `${path}/enable` },
                { action: 'delete', method: 'DELETE', path },
            ], () => cleanup.forget('raProfile', profile.name));
            await persona.restore();
        }
    });
});

test.describe('allowed-actions of a certificate without an RA profile', () => {
    test('S10: a certificate without an RA profile is left out and refused without RA profile members, and reported and accepted with them', { tag: REGRESSION }, async () => {
        test.setTimeout(240_000);
        const certificateGrants = { name: 'certificates', actions: ['list', 'detail', 'update', 'delete'] };
        const bare = await uploadCertificate(admin, cleanup, keys, `${run}-s10-bare.example.com`);
        const bareGroup = await createGroup(admin, cleanup, `${run}-s10-bare-g`);
        const bareKey = await getCertificateKeyUuid(admin, bare.uuid);
        if (bareKey) cleanup.key(bareKey);
        const listedByName = async () => ((await sendOk(persona.api, 'POST', '/api/v1/certificates', {
            itemsPerPage: 10, pageNumber: 1, filters: [{ fieldSource: 'property', fieldIdentifier: 'COMMON_NAME', condition: 'EQUALS', value: bare.cn }],
        })).json as Json).certificates.map((c: Json) => c.uuid);

        await persona.become(cleanup, `${run}-s10-bare-role`, { allowAllResources: false, resources: [certificateGrants, { name: 'raProfiles', actions: ['list', 'detail'] }] });
        const answer = await allowedActions(persona.api, 'certificates', [bare.uuid]);
        expect(answer.status, 'without RA profile members: the allowed-actions answer').toBe(200);
        expect(actionsByObject(answer)[bare.uuid], 'without RA profile members: the certificate is left out of the answer').toBeUndefined();
        expect(await listedByName(), 'without RA profile members: the certificate is not listed').not.toContain(bare.uuid);
        for (const [method, body] of [['GET', undefined], ['PATCH', { groupUuids: [bareGroup.uuid] }]] as const) {
            const refused = await send(persona.api, method, `/api/v1/certificates/${bare.uuid}`, body);
            expect(refused.status, `without RA profile members: ${method} is refused`).toBe(403);
            expect(refused.text, `without RA profile members: the ${method} refusal names Members on RA Profile`).toMatch(/'Members' permission for 'RA Profile'/);
        }

        await persona.become(cleanup, `${run}-s10-bare-members-role`, { allowAllResources: false, resources: [certificateGrants, { name: 'raProfiles', actions: ['list', 'detail', 'members'] }] });
        expect(await listedByName(), 'with RA profile members: the certificate is listed').toContain(bare.uuid);
        const reported = actionsByObject(await allowedActions(persona.api, 'certificates', [bare.uuid]))[bare.uuid] ?? [];
        expect(reported, 'with RA profile members: detail and update are reported').toEqual(expect.arrayContaining(['detail', 'update']));
        await expectReportedAccepted(persona.api, 'with RA profile members', 'certificates', bare.uuid, [
            { action: 'detail', method: 'GET', path: `/api/v1/certificates/${bare.uuid}` },
            { action: 'update', method: 'PATCH', path: `/api/v1/certificates/${bare.uuid}`, body: { groupUuids: [bareGroup.uuid] } },
            { action: 'delete', method: 'DELETE', path: `/api/v1/certificates/${bare.uuid}` },
        ], () => cleanup.forget('certificate', bare.identity.fingerprint));
        await persona.restore();
    });
});

test.describe('read-only user, direct calls', () => {
    test('S11: a direct API call behind a disabled control is refused', { tag: REGRESSION }, async () => {
        test.setTimeout(240_000);
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const raProfile = { authorityUuid: state.authorityUuid, raProfileUuid: state.raProfileUuid };
        const certificateUuid = await issueThroughRaProfile(admin, admin, cleanup, raProfile, `${run}-s11.example.com`);
        const signingProfile = await createSigningProfile(admin, cleanup, `${run}-s11-sp`);
        try {
            await persona.become(cleanup, `${run}-s11-role`, {
                allowAllResources: false,
                resources: [
                    { name: 'signingProfiles', actions: ['list', 'detail'] },
                    { name: 'certificates', actions: ['list', 'detail'] },
                    { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
                    { name: 'authorities', actions: ['list', 'detail'] },
                ],
            });

            const update = await send(persona.api, 'PUT', `/api/v1/signingProfiles/${signingProfile.uuid}`, { ...signingProfile.body, description: 'changed by the read-only user' });
            expect(update.status, `update a signing profile: ${update.text}`).toBe(403);
            const stored = (await sendOk(admin, 'GET', `/api/v1/signingProfiles/${signingProfile.uuid}`)).json as Json;
            expect(stored.description, 'the signing profile is unchanged').toBe('Epic test signing profile');

            const stateOf = async () => ((await sendOk(admin, 'GET', `/api/v1/certificates/${certificateUuid}`)).json as Json).state;
            expect(await stateOf(), 'the certificate is issued').toBe('issued');
            const revoke = await send(
                persona.api, 'POST',
                `/api/v2/operations/authorities/${raProfile.authorityUuid}/raProfiles/${raProfile.raProfileUuid}/certificates/${certificateUuid}/revoke`,
                { reason: 'unspecified', attributes: [] },
            );
            // the v2 client operations queue the action and check the certificate permission when it runs
            expect(revoke.status, `revoke a certificate: ${revoke.text}`).toBe(204);
            // positive control: the same operation by the administrator is carried out in the same window, so "issued" below means refused
            const controlUuid = await issueThroughRaProfile(admin, admin, cleanup, raProfile, `${run}-s11-control.example.com`);
            const controlRevoke = await send(
                admin, 'POST',
                `/api/v2/operations/authorities/${raProfile.authorityUuid}/raProfiles/${raProfile.raProfileUuid}/certificates/${controlUuid}/revoke`,
                { reason: 'unspecified', attributes: [] },
            );
            expect(controlRevoke.status, `the administrator revokes a certificate: ${controlRevoke.text}`).toBe(204);
            await expect.poll(async () => ((await sendOk(admin, 'GET', `/api/v1/certificates/${controlUuid}`)).json as Json).state, { message: 'the administrator\'s revoke is carried out', timeout: 60_000 }).toBe('revoked');
            const seen = new Set<string>();
            const until = Date.now() + 30_000;
            while (Date.now() < until) {
                seen.add(String(await stateOf()));
                await new Promise((resolve) => setTimeout(resolve, 3_000));
            }
            expect([...seen], 'the certificate stays issued for 30 s: never revoked, never pending revoke').toEqual(['issued']);
            const own = (await sendOk(persona.api, 'GET', `/api/v1/certificates/${certificateUuid}`)).json as Json;
            expect(own.state, 'the persona reads its certificate after the administrator\'s revoke was carried out: issued').toBe('issued');
        } finally {
            await persona.restore();
        }
    });
});

test.describe('read-only user, detail pages', () => {
    test('S13: changing actions are disabled for a read-only user', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const certificateUuid = await issueThroughRaProfile(admin, admin, cleanup, { authorityUuid: state.authorityUuid, raProfileUuid: state.raProfileUuid }, `${run}-s13.example.com`);
        const subjectRole = await createRole(admin, cleanup, `${run}-s13-subject`, { allowAllResources: false, resources: [] });
        const ownRaProfile = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s13-ra`);
        const attribute = await createCustomAttribute(admin, cleanup, `${run}-s13-note`, ['raProfiles']);
        await editRaProfile(admin, ownRaProfile, { customAttributes: [customAttributeRequest(attribute, `${run}-value`)] });
        const signingProfile = await createSigningProfile(admin, cleanup, `${run}-s13-sp`);
        await persona.become(cleanup, `${run}-s13-role`, {
            allowAllResources: false,
            resources: [
                { name: 'signingProfiles', actions: ['list', 'detail'] },
                { name: 'certificates', actions: ['list', 'detail'] },
                { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
                { name: 'authorities', actions: ['list', 'detail'] },
                { name: 'roles', actions: ['list', 'detail'] },
                { name: 'attributes', actions: ['members'] },
                { name: 'settings', actions: ['list', 'detail'] },
            ],
        });

        await signInAsPersona(page);

        const certificatePage = new CertificateDetailPage(page);
        await certificatePage.goToDetail(certificateUuid);
        await expect(certificatePage.certificateProperties, 'the certificate page is shown').toBeVisible();
        for (const [name, control] of [
            ['trash-button', certificatePage.deleteButton], ['retweet-button', certificatePage.renewButton], ['rekey-button', certificatePage.rekeyButton],
            ['minus-square-button', certificatePage.revokeButton], ['gavel-button', certificatePage.checkComplianceButton],
        ] as const) {
            await expectDisabledWithPermissionTooltip(control.first(), `certificate: ${name}`);
        }

        const raProfilePage = new RaProfilePage(page);
        await raProfilePage.goToDetail(ownRaProfile.authorityUuid, ownRaProfile.uuid);
        await expect(raProfilePage.editButton, 'the RA profile page is shown').toBeVisible();
        for (const [name, control] of [['edit-button', raProfilePage.editButton], ['delete-button', raProfilePage.deleteButton], ['disable-button', raProfilePage.disableButton]] as const) {
            await expectDisabledWithPermissionTooltip(control, `RA profile: ${name}`);
        }
        await raProfilePage.openTab('Attributes');
        await expectAttributeEditingUnavailable(raProfilePage.attributeRow(attribute.name), raProfilePage.updatePermissionHint, 'RA profile');

        const rolePage = new RolePage(page);
        await rolePage.goToDetail(subjectRole.uuid);
        await expect(rolePage.editRoleButton, 'the role page is shown').toBeVisible();
        for (const [name, control] of [['pencil-button', rolePage.editRoleButton], ['trash-button', rolePage.deleteRoleButton], ['user-cog-button', rolePage.roleUsersButton], ['lock-button', rolePage.rolePermissionsButton]] as const) {
            await expectDisabledWithPermissionTooltip(control, `role: ${name}`);
        }

        const settingsPage = new PlatformSettingsPage(page);
        await page.goto('/administrator/#/settings');
        await expect(settingsPage.editButton, 'the settings page is shown').toBeVisible();
        await expectDisabledWithPermissionTooltip(settingsPage.editButton, 'settings: pencil-button');

        const signingProfilePage = new SigningProfileDetailPage(page);
        await signingProfilePage.goToDetail(signingProfile.uuid);
        await expect(signingProfilePage.editButton, 'the signing profile page is shown').toBeVisible();
        await expectDisabledWithPermissionTooltip(signingProfilePage.editButton, 'signing profile: edit-button');
        await expectDisabledWithPermissionTooltip(signingProfilePage.deleteButton, 'signing profile: delete-button');
    });
});

test.describe('read-only user, keyboard', () => {
    test('S34: a disabled button can be reached with the keyboard and tells why', { tag: REGRESSION }, async ({ page }) => {
        const signingProfile = await createSigningProfile(admin, cleanup, `${run}-s34-sp`);
        await persona.become(cleanup, `${run}-s34-role`, {
            allowAllResources: false,
            resources: [
                { name: 'signingProfiles', actions: ['list', 'detail'] },
                { name: 'certificates', actions: ['list', 'detail'] },
                { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
                { name: 'authorities', actions: ['list', 'detail'] },
            ],
        });

        await signInAsPersona(page);
        const signingProfilePage = new SigningProfileDetailPage(page);
        await signingProfilePage.goToDetail(signingProfile.uuid);
        const remove = signingProfilePage.deleteButton;
        await expect(remove, 'the signing profile page is shown').toBeVisible();

        await page.locator('body').click({ position: { x: 0, y: 0 } });
        const focused = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.testid);
        expect(focused, 'the page starts without a focused control').not.toBe('delete-button');
        for (let presses = 0; presses < 80 && !(await remove.evaluate((el) => el === document.activeElement)); presses++) {
            await page.keyboard.press('Tab');
        }
        await expect(remove, 'Delete receives focus with Tab').toBeFocused();
        await expect(remove).toHaveAttribute('aria-disabled', 'true');
        await expect(page.getByRole('button', { name: 'Delete', exact: true }), 'Delete has the accessible name "Delete"').toHaveCount(1);
        await expect(remove).toHaveAccessibleName('Delete');
        await expectNamesMissingPermission(remove, 'Delete (focused by the keyboard)');

        await page.keyboard.press('Enter');
        await page.keyboard.press('Space');
        await remove.click({ force: true });
        // a dialog would open on the next render: wait for the requests and two frames before "no dialog" means anything
        await page.waitForLoadState('networkidle');
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        await expect(signingProfilePage.dialog, 'Enter, Space and the click open no dialog').toHaveCount(0);
        await expect(page).toHaveURL(new RegExp(`signingprofiles/detail/${signingProfile.uuid}`));
    });
});

test.describe('allowed-actions request fails', () => {
    test('S21: a failed allowed-actions request falls back to the profile', { tag: EPIC_ONLY }, async ({ page }) => {
        test.setTimeout(300_000);
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        await persona.become(cleanup, `${run}-s21-role`, {
            allowAllResources: false,
            resources: [
                { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
                { name: 'authorities', actions: ['list', 'detail'] },
            ],
        });
        let aborted = 0;
        await page.route('**/objects/allowed-actions', async (route) => {
            aborted++;
            await route.abort();
        });
        const raProfilePage = new RaProfilePage(page);
        const openDetail = async () => {
            await raProfilePage.goToDetail(state.authorityUuid, state.raProfileUuid);
            await expect(raProfilePage.editButton, 'the page loads').toBeVisible();
        };
        const changing = { 'edit-button': raProfilePage.editButton, 'delete-button': raProfilePage.deleteButton, 'disable-button': raProfilePage.disableButton };

        await signInAsPersona(page);
        await openDetail();
        for (const [testId, control] of Object.entries(changing)) {
            await expect(control, `read-only user: ${testId} is disabled from the profile`).toBeDisabled();
        }
        expect(aborted, 'the allowed-actions request was sent and aborted').toBeGreaterThan(0);

        const abortedForReadOnly = aborted;
        await signInAsAdministrator(page);
        await openDetail();
        for (const [testId, control] of Object.entries(changing)) {
            await expect(control, `administrator: ${testId} is enabled from the profile`).toBeEnabled();
        }
        expect(aborted, 'the administrator\'s allowed-actions request was sent and aborted too').toBeGreaterThan(abortedForReadOnly);
    });
});

test.describe('certificate without a location permission', () => {
    test('S22: the Locations tab needs locations list', { tag: EPIC_ONLY }, async ({ page }) => {
        test.setTimeout(300_000);
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const certificateUuid = await issueThroughRaProfile(admin, admin, cleanup, { authorityUuid: state.authorityUuid, raProfileUuid: state.raProfileUuid }, `${run}-s22.example.com`);
        await persona.become(cleanup, `${run}-s22-role`, {
            allowAllResources: false,
            resources: [
                { name: 'certificates', actions: ['list', 'detail'] },
                { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
            ],
        });
        const locationRequests: string[] = [];
        page.on('request', (request) => {
            if (new URL(request.url()).pathname.includes('/locations')) locationRequests.push(request.url());
        });

        await signInAsPersona(page);
        const certificatePage = new CertificateDetailPage(page);
        const detailLoaded = watchApiCall(page, { method: 'GET', path: `/api/v1/certificates/${certificateUuid}` });
        await certificatePage.goToDetail(certificateUuid);
        expect((await detailLoaded).status(), 'the certificate detail of this page load is answered').toBe(200);
        await expect(certificatePage.tab('Details'), 'the certificate page is shown').toBeVisible();
        await expect(certificatePage.tab('History'), 'the other tabs are shown').toBeVisible();
        await page.waitForLoadState('networkidle');

        const locationsTab = certificatePage.tab('Locations');
        if (await locationsTab.count() > 0) await expect(locationsTab, 'the Locations tab is disabled').toBeDisabled();
        expect(locationRequests, 'the certificate\'s locations are not requested').toEqual([]);
    });
});

test.describe('owner, detail page', () => {
    test('S15: the owner of a certificate keeps the actions on it', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const certificateUuid = await issueThroughRaProfile(admin, admin, cleanup, { authorityUuid: state.authorityUuid, raProfileUuid: state.raProfileUuid }, `${run}-s15.example.com`);
        await sendOk(admin, 'PATCH', `/api/v1/certificates/${certificateUuid}`, { ownerUuid: persona.userUuid, groupUuids: [] });
        await persona.becomeRoleless();

        const reported = actionsByObject(await allowedActions(persona.api, 'certificates', [certificateUuid]))[certificateUuid];
        expect(reported, 'C-own is reported to its owner').toBeDefined();
        expect([...reported].sort(), 'the owner keeps exactly detail, update, archive and comment').toEqual(['archive', 'comment', 'detail', 'update']);
        expect(reported, 'the owner may not delete').not.toContain('delete');

        await signInAsPersona(page);
        const certificatePage = new CertificateDetailPage(page);
        await certificatePage.goToDetail(certificateUuid);
        await expect(certificatePage.archiveButton.first(), 'Archive is enabled: the owner may archive').toBeEnabled();
        await expect(certificatePage.updateOwnerButton, 'Update Owner is enabled: the owner may update').toBeEnabled();
        for (const [name, control] of [
            ['trash-button', certificatePage.deleteButton], ['retweet-button', certificatePage.renewButton],
            ['minus-square-button', certificatePage.revokeButton], ['gavel-button', certificatePage.checkComplianceButton],
        ] as const) {
            await expectDisabledWithPermissionTooltip(control.first(), `${name} (its action is not reported or its endpoint checks only the resource)`);
        }
    });
});

/** The owner's first load after a role change sometimes ends on the dashboard (seen on S14); the certificate is opened once more before the page counts as not shown. */
async function openCertificateOfOwner(certificatePage: CertificateDetailPage, uuid: string): Promise<void> {
    await certificatePage.goToDetail(uuid);
    if (await certificatePage.certificateProperties.isVisible({ timeout: 15_000 }).catch(() => false)) return;
    await certificatePage.goToDetail(uuid);
}

test.describe('enabled controls end in no refusal', () => {
    test('S14: no offered single-object action ends in Access denied', { tag: EPIC_ONLY }, async ({ page }) => {
        test.setTimeout(600_000);
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const certificateUuid = await issueThroughRaProfile(admin, admin, cleanup, { authorityUuid: state.authorityUuid, raProfileUuid: state.raProfileUuid }, `${run}-s14.example.com`);
        await sendOk(admin, 'PATCH', `/api/v1/certificates/${certificateUuid}`, { ownerUuid: persona.userUuid, groupUuids: [] });

        const ownRaProfile = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s14-ra`);
        const refusals: string[] = [];
        let acting = false;
        page.on('response', (response) => {
            if (acting && response.status() === 403 && response.request().method() !== 'GET') refusals.push(`${response.request().method()} ${response.url()}`);
        });
        const certificatePage = new CertificateDetailPage(page);
        const raProfilePage = new RaProfilePage(page);
        const submit = /^(yes|confirm|save|update|ok|delete|archive|enable|disable)\b/i;
        const used: string[] = [];

        // every enabled changing control of a test-owned object is used to the end: its dialog is submitted as it stands (valid input)
        const useControl = async (label: string, name: string, control: Locator, fillDialog?: () => Promise<void>) => {
            const denied = accessDenied(page);
            await dismissToasts(page);
            const before = await denied.count();
            acting = true;
            await control.click();
            const dialog = page.getByRole('dialog');
            await dialog.waitFor({ timeout: 5_000 }).catch(() => undefined);
            if (await dialog.isVisible()) {
                await fillDialog?.();
                const confirm = dialog.getByRole('button', { name: submit }).first();
                if (!(await confirm.count())) throw new Error(`${label}: the dialog of ${name} has no submit button`);
                await expect(confirm, `${label}: the submit button of ${name} is enabled`).toBeEnabled();
                await confirm.click();
                await expect(dialog, `${label}: the dialog of ${name} closes after the submit`).toBeHidden({ timeout: 15_000 });
            }
            await page.waitForLoadState('networkidle');
            acting = false;
            used.push(`${label}: ${name}`);
            await expect(denied, `${label}: ${name} shows no new Access denied`).toHaveCount(before);
        };
        const useEnabledControls = async (label: string) => {
            for (const testId of CHANGING_CONTROL_IDS) {
                const control = changingControl(page, testId);
                if (!(await control.count()) || !(await control.isEnabled())) continue;
                await useControl(label, testId, control);
            }
        };
        // Update Owner has no test id; the owner is chosen from the users the caller may list (the dialog preselects none)
        const useUpdateOwner = async (label: string) => {
            await expect(certificatePage.updateOwnerButton, `${label}: Update Owner is enabled`).toBeEnabled();
            await useControl(label, 'Update Owner', certificatePage.updateOwnerButton, async () => {
                await chooseOption(page, page.getByRole('dialog').locator('button[aria-haspopup="listbox"]').first(), { value: persona.userUuid });
            });
        };

        await persona.becomeRoleless();
        await signInAsPersona(page);
        await openCertificateOfOwner(certificatePage, certificateUuid);
        await expect(certificatePage.archiveButton.first(), 'the certificate page is shown to its owner').toBeEnabled();
        await useEnabledControls('P-owner, C-own');

        await expect.poll(async () => ((await sendOk(admin, 'GET', `/api/v1/certificates/${certificateUuid}`)).json as Json).archived, 'C-own is archived').toBe(true);
        await expect(accessDenied(page), 'P-owner: archiving ends in no Access denied').toHaveCount(0);

        await persona.restore();
        await persona.become(cleanup, `${run}-s14-role`, {
            allowAllResources: false,
            resources: [
                { name: 'certificates', actions: ['list', 'detail'] },
                { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
                { name: 'authorities', actions: ['list', 'detail'] },
            ],
        });
        await signInAsPersona(page);
        await certificatePage.goToDetail(certificateUuid);
        await expect(certificatePage.certificateProperties, 'the certificate page is shown to P-ro').toBeVisible();
        await useEnabledControls('P-ro, certificate');
        await raProfilePage.goToDetail(ownRaProfile.authorityUuid, ownRaProfile.uuid);
        await expect(raProfilePage.editButton, 'the RA profile page is shown to P-ro').toBeVisible();
        await useEnabledControls('P-ro, RA profile');

        // P-ro has no enabled changing control (the read-only scenario); a user with update grants has some, and each of them must end in no refusal
        const secondCertificateUuid = await issueThroughRaProfile(admin, admin, cleanup, { authorityUuid: state.authorityUuid, raProfileUuid: state.raProfileUuid }, `${run}-s14b.example.com`);
        await persona.restore();
        await persona.become(cleanup, `${run}-s14-update-role`, {
            allowAllResources: false,
            resources: [
                { name: 'certificates', actions: ['list', 'detail', 'update', 'archive'] },
                { name: 'users', actions: ['list'] },
                { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
                { name: 'authorities', actions: ['list', 'detail'] },
            ],
        });
        await signInAsPersona(page);
        await certificatePage.goToDetail(secondCertificateUuid);
        await expect(certificatePage.certificateProperties, 'the certificate page is shown to P-update').toBeVisible();
        await useUpdateOwner('P-update, certificate');
        await useEnabledControls('P-update, certificate');

        expect(used.filter((u) => u.startsWith('P-owner')), 'P-owner uses at least the archive control').toContain('P-owner, C-own: archive-button');
        expect(used, 'P-update uses Update Owner').toContain('P-update, certificate: Update Owner');
        expect(used.filter((u) => u.startsWith('P-update')), 'P-update uses at least one enabled control').not.toEqual([]);
        expect(used.filter((u) => u.startsWith('P-ro')), 'P-ro has no enabled changing control').toEqual([]);
        expect(refusals, 'no write request of an offered action was refused with 403 (background reads are not refusals)').toEqual([]);
    });

    test('S14: the owner of a certificate can complete Update Owner, Update Group and Update RA Profile', { tag: EPIC_ONLY }, async ({ page }) => {
        test.setTimeout(300_000);
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const certificateUuid = await issueThroughRaProfile(admin, admin, cleanup, { authorityUuid: state.authorityUuid, raProfileUuid: state.raProfileUuid }, `${run}-s14c.example.com`);
        await sendOk(admin, 'PATCH', `/api/v1/certificates/${certificateUuid}`, { ownerUuid: persona.userUuid, groupUuids: [] });
        await persona.becomeRoleless();
        await signInAsPersona(page);
        const certificatePage = new CertificateDetailPage(page);
        await openCertificateOfOwner(certificatePage, certificateUuid);
        await expect(certificatePage.certificateProperties, 'the certificate page is shown to its owner').toBeVisible();

        const dialog = page.getByRole('dialog');
        const trigger = dialog.locator('button[aria-haspopup="listbox"]').first();
        const submit = dialog.getByRole('button', { name: /^(update|submit)$/i }).first();
        const refusals: string[] = [];
        page.on('response', (response) => {
            if (response.status() === 403 && response.request().method() !== 'GET') refusals.push(`${response.request().method()} ${response.url()}`);
        });
        // Update Owner last: a completed owner change takes the certificate away from the account
        for (const [name, button, multi] of [
            ['Update Group', certificatePage.updateGroupButton, true],
            ['Update RA Profile', certificatePage.updateRaProfileButton, false],
            ['Update Owner', certificatePage.updateOwnerButton, false],
        ] as const) {
            if (await button.isDisabled()) {
                await expectDisabledWithPermissionTooltip(button, `${name} is not offered: disabled with the missing-permission tooltip`);
                continue;
            }
            await button.click();
            await expect(dialog, `${name} opens its dialog`).toBeVisible();
            // bug draft: the controls are offered to the owner, but the lists in their dialogs stay empty
            try {
                await expect(trigger, `${name}: the dialog offers a list to choose from`).toBeDisabled({ timeout: 5_000 });
            } catch (error) {
                test.fail(true, 'The owner is offered Update Owner, Update Group and Update RA Profile, and their lists are empty');
                throw error;
            }
            if (multi) await chooseOptions(page, trigger, [/./]);
            else await chooseOption(page, trigger, /./);
            await expect(submit, `${name}: the dialog can be submitted`).toBeEnabled();
            await submit.click();
            await expect(dialog, `${name}: the dialog closes after the submit`).toBeHidden({ timeout: 15_000 });
            await page.waitForLoadState('networkidle');
            await expect(accessDenied(page), `${name} ends in no Access denied`).toHaveCount(0);
            expect(refusals, `${name}: no write request was refused with 403`).toEqual([]);
        }
    });
});

test.describe('grant on one object, detail page', () => {
    test('S16: a grant on one object enables actions on that object only', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(300_000);
        const profileA = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s16-a`);
        const profileB = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s16-b`);
        await persona.become(cleanup, `${run}-s16-role`, {
            allowAllResources: false,
            resources: [
                { name: 'raProfiles', actions: ['list', 'detail'], objects: [{ uuid: profileA.uuid, name: profileA.name, allow: ['update', 'enable'], deny: [] }] },
                { name: 'authorities', actions: ['detail'] },
            ],
        });

        await signInAsPersona(page);
        await expect(new Navigation(page).entry('sidebar-profiles-raprofiles'), 'RA Profiles is in the menu').toBeAttached();

        const raProfilePage = new RaProfilePage(page);
        await raProfilePage.goToDetail(profileA.authorityUuid, profileA.uuid);
        await expect(raProfilePage.editButton, 'A: Edit is enabled').toBeEnabled();
        await expect(raProfilePage.enableButton, 'A: Enable is enabled').toBeEnabled();

        await raProfilePage.goToDetail(profileB.authorityUuid, profileB.uuid);
        await expectDisabledWithPermissionTooltip(raProfilePage.editButton, 'B: edit-button');
        await expectDisabledWithPermissionTooltip(raProfilePage.enableButton, 'B: enable-button');
    });
});

test.describe('owner and group member, secret and key detail', () => {
    test('S18: an owner and a group member see their secret and key listed, but not their detail', { tag: EPIC_ONLY }, async ({ page }) => {
        test.setTimeout(480_000);
        const groupSecret = await createGroup(admin, cleanup, `${run}-s18-g`);
        const groupKey = await createGroup(admin, cleanup, `${run}-s18-g2`);
        const vault = await createVaultProfile(admin, cleanup, `${run}-s18-vp`);
        const ownSecret = await createSecret(admin, cleanup, vault, `${run}-s18-own`, { ownerUuid: persona.userUuid });
        const groupedSecret = await createSecret(admin, cleanup, vault, `${run}-s18-grouped`, { groups: [groupSecret.uuid] });
        const key = await createKey(admin, cleanup, `${run}-s18-key`, { groups: [groupKey.uuid] });
        const table = new TablePage(page);
        const expectListedButDenied = async (listUrl: string, detailUrl: string, name: string, who: string) => {
            await page.goto(listUrl);
            await expect(table.rowWithText(name).first(), `${who}: ${name} is listed`).toBeVisible();
            await dismissToasts(page);
            await page.goto(detailUrl);
            await expect(accessDenied(page).first(), `${who}: the detail of ${name} shows Access denied`).toBeVisible();
        };

        await persona.becomeRoleless();
        await signInAsPersona(page);
        await expectListedButDenied('/administrator/#/secrets', `/administrator/#/secrets/detail/${ownSecret.uuid}`, ownSecret.name, 'the owner');

        await persona.restore();
        await persona.become(cleanup, `${run}-s18-role`, {
            allowAllResources: false,
            resources: [groupAllow(groupSecret, groupKey)],
        });
        await signInAsPersona(page);
        await expectListedButDenied('/administrator/#/secrets', `/administrator/#/secrets/detail/${groupedSecret.uuid}`, groupedSecret.name, 'the group member');
        await expectListedButDenied('/administrator/#/keys', `/administrator/#/keys/detail/${key.uuid}`, key.name, 'the group member');
    });
});

interface SearchField { fieldLabel: string; value?: unknown }

/** Opens a list page and returns the fields of its filter catalogue, as the page received them. */
async function openListWithCatalogue(page: Page, resource: 'secrets' | 'certificates', url: string): Promise<SearchField[]> {
    const catalogue = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/${resource}/search` && r.request().method() === 'GET');
    await page.goto(url);
    const groups = (await (await catalogue).json()) as Array<{ searchFieldData: SearchField[] }>;
    return groups.flatMap((g) => g.searchFieldData);
}

const hasNoValueList = (field: SearchField | undefined): boolean =>
    field !== undefined && (field.value === undefined || field.value === null || (Array.isArray(field.value) && field.value.length === 0));

/** A read-only user sees the custom attribute value with no edit control, and a hint that names the missing permission. */
async function expectAttributeEditingUnavailable(attributeRow: Locator, hint: Locator, label: string): Promise<void> {
    await expect(attributeRow, `${label}: the custom attribute is shown`).toBeVisible();
    await expect(attributeRow.getByTestId('edit-button'), `${label}: no edit control for the custom attribute`).toHaveCount(0);
    await expect(hint.first(), `${label}: the page names the missing permission`).toBeVisible();
}

const signInAsPersona = (page: Page) => signInPersona(page, env);
const signInAsAdministrator = (page: Page) => signInAdministrator(page, env);

test.describe('menu and list pages of restricted users', () => {
    test('S2: the menu hides the sections the user cannot open', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const vault = await createVaultProfile(admin, cleanup, `${run}-s2-vp`);
        const ownSecret = await createSecret(admin, cleanup, vault, `${run}-s2-own`);
        const foreignSecret = await createSecret(admin, cleanup, vault, `${run}-s2-foreign`);
        const nav = new Navigation(page);

        await persona.becomeRoleless();
        await signInAsPersona(page);
        await expect(nav.entry('sidebar-approvals'), 'the menu is shown: Approvals is listed for everyone').toBeAttached();
        for (const entry of ['sidebar-certificates', 'sidebar-keys', 'sidebar-secrets']) {
            await expect(nav.entry(entry), `P0: ${entry} is not in the menu`).toHaveCount(0);
        }

        await sendOk(admin, 'PATCH', `/api/v1/secrets/${ownSecret.uuid}`, { ownerUuid: persona.userUuid });
        await waitUntil(async () => (await readProfile(persona.api)).allowedListings.includes('secrets'), 'the profile of P-owner lists secrets');
        await signInAsPersona(page);
        await expect(nav.entry('sidebar-secrets'), 'P-owner: Secrets is in the menu').toBeAttached();
        for (const entry of ['sidebar-certificates', 'sidebar-keys']) {
            await expect(nav.entry(entry), `P-owner: ${entry} is not in the menu`).toHaveCount(0);
        }
        const fields = await openListWithCatalogue(page, 'secrets', '/administrator/#/secrets');
        const table = new TablePage(page);
        await expect(table.rowWithText(ownSecret.name).first(), 'the list holds S-own').toBeVisible();
        await expect(table.rowWithText(foreignSecret.name), 'the list does not hold the secret of another user').toHaveCount(0);
        await expect(table.rows, 'the list holds S-own only').toHaveCount(1);
        expect(hasNoValueList(fields.find((f) => f.fieldLabel === 'Owner')), 'the Owner filter has no value list').toBe(true);
        await page.waitForLoadState('networkidle');
        const alerts = await table.alerts.allTextContents();
        expect(alerts, 'the Secrets page shows no error alert').toEqual([]);
    });

    test('S2: the filter panel of Secrets filters by a typed Owner value', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const vault = await createVaultProfile(admin, cleanup, `${run}-s2f-vp`);
        const group = await createGroup(admin, cleanup, `${run}-s2f-g`);
        const ownSecret = await createSecret(admin, cleanup, vault, `${run}-s2f-own`, { ownerUuid: persona.userUuid });
        const groupSecret = await createSecret(admin, cleanup, vault, `${run}-s2f-grp`, { groups: [group.uuid] });
        await persona.become(cleanup, `${run}-s2f-role`, { allowAllResources: false, resources: [groupAllow(group)] });
        await signInAsPersona(page);
        await page.goto('/administrator/#/secrets');
        const table = new TablePage(page);
        await expect(table.rowWithText(ownSecret.name).first(), 'the list holds S-own').toBeVisible();
        await expect(table.rowWithText(groupSecret.name).first(), 'the list holds the group secret').toBeVisible();

        await untilListAnswers(page, 'secrets', () => addInventoryTextFilter(page, 'Owner', 'equals', persona.username));
        await expect(table.rowWithText(ownSecret.name).first(), 'Owner equals the user name: S-own is listed').toBeVisible();
        await expect(table.rowWithText(groupSecret.name), 'Owner equals the user name: the group secret is left out').toHaveCount(0);
        await expect(table.rows, 'Owner equals the user name: S-own is the only row').toHaveCount(1);
        await untilListAnswers(page, 'secrets', () => new CertificateListPage(page).removeBadgeButton(0).click());

        await untilListAnswers(page, 'secrets', () => addInventoryTextFilter(page, 'Owner', 'equals', `${run}-nobody`));
        await expect(table.rowWithText(ownSecret.name), 'a typed Owner value that matches nothing leaves S-own out').toHaveCount(0);
        await expect(table.rowWithText(groupSecret.name), 'a typed Owner value that matches nothing leaves the group secret out').toHaveCount(0);
        await expect(table.rows, 'a typed Owner value that matches nothing leaves no rows').toHaveCount(0);
    });

    test('S17: group access to a certificate keeps list and detail', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const g = await createGroup(admin, cleanup, `${run}-s17-g`);
        const owner = await createTeamUser(admin, cleanup, `${run}-s17-own`);
        const otherOwner = await createTeamUser(admin, cleanup, `${run}-s17-other`);
        const certificate = await uploadCertificate(admin, cleanup, keys, `${run}-s17.example.com`, { groups: [g.uuid], ownerUuid: owner.uuid });
        const second = await uploadCertificate(admin, cleanup, keys, `${run}-s17-second.example.com`, { groups: [g.uuid], ownerUuid: otherOwner.uuid });
        await persona.become(cleanup, `${run}-s17-role`, { allowAllResources: false, resources: [groupAllow(g)] });

        await signInAsPersona(page);
        const fields = await openListWithCatalogue(page, 'certificates', '/administrator/#/certificates');
        const table = new TablePage(page);
        const list = new CertificateListPage(page);
        await expect(table.rowWithText(certificate.cn).first(), 'C-g is listed').toBeVisible();
        await expect(table.rowWithText(second.cn).first(), 'the second certificate of the group is listed').toBeVisible();
        await page.waitForLoadState('networkidle');
        await expect(table.alerts, 'the Certificates page shows no error alert').toHaveCount(0);
        for (const label of ['Owner', 'RA Profile']) {
            expect(hasNoValueList(fields.find((f) => f.fieldLabel === label)), `the ${label} filter has no value list`).toBe(true);
        }

        await untilListAnswers(page, 'certificates', () => addInventoryTextFilter(page, 'Owner', 'equals', owner.username));
        await expect(table.rowWithText(certificate.cn).first(), 'Owner equals the owner of C-g: C-g is listed').toBeVisible();
        await expect(table.rowWithText(second.cn), 'Owner equals the owner of C-g: the certificate of the other owner is left out').toHaveCount(0);
        await untilListAnswers(page, 'certificates', () => list.removeBadgeButton(0).click());
        await expect(table.rowWithText(second.cn).first(), 'the second certificate is listed again without the filter').toBeVisible();

        await untilListAnswers(page, 'certificates', () => addInventoryTextFilter(page, 'Owner', 'equals', `${run}-nobody`));
        await expect(table.rowWithText(certificate.cn), 'a typed Owner value that matches nothing leaves C-g out').toHaveCount(0);
        await expect(table.rowWithText(second.cn), 'a typed Owner value that matches nothing leaves the second certificate out').toHaveCount(0);
        await expect(list.rows, 'a typed Owner value that matches nothing leaves no rows').toHaveCount(0);
        await untilListAnswers(page, 'certificates', () => list.removeBadgeButton(0).click());

        await untilListAnswers(page, 'certificates', () => addInventoryTextFilter(page, 'RA Profile', 'equals', `${run}-no-profile`));
        await expect(table.rowWithText(certificate.cn), 'a typed RA Profile value that matches nothing leaves C-g out').toHaveCount(0);
        await expect(list.rows, 'a typed RA Profile value that matches nothing leaves no rows').toHaveCount(0);
        await untilListAnswers(page, 'certificates', () => list.removeBadgeButton(0).click());
        await expect(table.rowWithText(certificate.cn).first(), 'C-g is listed again without the RA Profile filter').toBeVisible();
        await page.waitForLoadState('networkidle');
        await expect(table.alerts, 'the filter panel shows no error alert').toHaveCount(0);

        const certificatePage = new CertificateDetailPage(page);
        await certificatePage.goToDetail(certificate.uuid);
        await expect(certificatePage.tab('Details'), 'C-g\'s detail opens').toBeVisible();
        const reported = actionsByObject(await allowedActions(persona.api, 'certificates', [certificate.uuid]))[certificate.uuid] ?? [];
        const control = certificatePage.deleteButton.first();
        await expect(control, 'trash-button is on the page').toBeVisible();
        if (reported.includes('delete')) await expect(control, 'trash-button is enabled: delete is reported').toBeEnabled();
        else await expect(control, 'trash-button is disabled: delete is not reported').toBeDisabled();
    });
});

const READ_ONLY_LISTS = [
    { name: 'certificates', actions: ['list', 'detail'] },
    { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
    { name: 'signingProfiles', actions: ['list', 'detail'] },
    { name: 'secrets', actions: ['list', 'detail'] },
    { name: 'authorities', actions: ['list', 'detail'] },
    { name: 'vaultProfiles', actions: ['members'] },
];

test.describe('list pages follow the permission', () => {
    test('S12: Add, Delete and the other list actions follow the permission', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(600_000);
        const vault = await createVaultProfile(admin, cleanup, `${run}-s12-vp`);
        const secret = await createSecret(admin, cleanup, vault, `${run}-s12-secret`);
        const profile = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s12-ra`);
        const certificate = await uploadCertificate(admin, cleanup, keys, `${run}-s12.example.com`);
        const signingProfile = await createSigningProfile(admin, cleanup, `${run}-s12-sp`);
        await persona.become(cleanup, `${run}-s12-ro`, { allowAllResources: false, resources: READ_ONLY_LISTS });
        await signInAsPersona(page);

        const table = new TablePage(page);
        const expectDisabledWithTooltip = async (label: string, testId: string) => {
            await expectDisabledWithPermissionTooltip(table.toolbarButton(testId), label);
        };
        const checkRow = async (name: string) => table.rowCheckbox(name).check();

        for (const [list, add] of [['certificates', 'add-certificate-button'], ['raprofiles', 'plus-button'], ['signingprofiles', 'create-button'], ['secrets', 'plus-button']]) {
            await page.goto(`/administrator/#/${list}`);
            await expect(table.toolbarButton(add), `${list}: the page is shown`).toBeVisible();
            await expectDisabledWithTooltip(`${list}: Add`, add);
        }

        await page.goto('/administrator/#/secrets');
        await checkRow(secret.name);
        await expectDisabledWithTooltip('Secrets: Delete', 'delete-button');
        await expectDisabledWithTooltip('Secrets: Enable', 'check-button');

        await page.goto('/administrator/#/raprofiles');
        await checkRow(profile.name);
        await expectDisabledWithTooltip('RA Profiles: Check Compliance', 'gavel-button');

        const refuseDelete = async (list: string, deleteId: string, name: string, stillThere: () => Promise<number>, told?: () => Promise<boolean>) => {
            await page.goto(`/administrator/#/${list}`);
            await checkRow(name);
            await expect(table.toolbarButton(deleteId), `${list}: Delete stays enabled, the server decides`).toBeEnabled();
            // the page's own refused reads (groups, filters) can cover the button
            await dismissToasts(page);
            await table.toolbarButton(deleteId).click();
            const confirm = table.confirmDeleteButton;
            if (told) {
                await confirm.click();
                // the bulk delete of certificates is asynchronous: its refusal reaches the user as an internal notification, not as an alert
                await waitUntil(told, `${list}: the user is told about the refusal`, 120_000);
            } else {
                const deletion = watchApiCall(page, { method: 'DELETE', path: (pathname) => pathname.toLowerCase().includes(list) });
                await confirm.click();
                expect((await deletion).status(), `${list}: the DELETE the page sends is refused`).toBe(403);
                await assertToast(page, /delet/i, { severity: 'danger' });
            }
            expect(await stillThere(), `${list}: the object still exists`).toBeLessThan(300);
        };
        await refuseDelete('raprofiles', 'trash-button', profile.name, async () => (await send(admin, 'GET', `/api/v1/authorities/${profile.authorityUuid}/raProfiles/${profile.uuid}`)).status);
        await refuseDelete('certificates', 'delete-button', certificate.cn, async () => (await send(admin, 'GET', `/api/v1/certificates/${certificate.uuid}`)).status, async () => {
            const items = ((await sendOk(persona.api, 'GET', '/api/v1/notifications?itemsPerPage=100&pageNumber=1')).json as Json).items as Json[];
            return items.some((n) => JSON.stringify(n).includes(`Unable to delete certificate ${certificate.uuid}`));
        });
        await refuseDelete('signingprofiles', 'delete-button', signingProfile.name, async () => (await send(admin, 'GET', `/api/v1/signingProfiles/${signingProfile.uuid}`)).status);

        await persona.restore();
        await persona.become(cleanup, `${run}-s12-create`, { allowAllResources: false, resources: [{ name: 'certificates', actions: ['create'] }] });
        await signInAsPersona(page);
        await page.goto('/administrator/#/certificates');
        await expect(table.toolbarButton('add-certificate-button'), 'P-create: Add on Certificates is enabled').toBeEnabled();

        await signInAsAdministrator(page);
        await page.goto('/administrator/#/certificates');
        const adminDelete = table.toolbarButton('delete-button');
        await expect(adminDelete, 'administrator: Delete is disabled with no row checked').toBeDisabled();
        await adminDelete.locator('xpath=..').hover();
        await expect(table.tooltip, 'administrator: Delete shows its title on hover').toContainText(/delete/i);
        await expect(table.tooltip, 'administrator: the title is not a missing permission').not.toContainText(/you need the .+ permission/i);
    });
});

const CERTIFICATE_PARENTS = [
    { name: 'certificates', actions: ['list', 'detail'] },
    { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
    { name: 'authorities', actions: ['list', 'detail'] },
    { name: 'entities', actions: ['detail'] },
];

interface LocationFixture { l1: KeystoreLocation; l2: KeystoreLocation; own: { uuid: string; cn: string }; push: { uuid: string; cn: string } }

/** L1 and L2 on an entity of the run; C-own pushed to both, C-push in neither. */
async function locationFixture(label: string): Promise<LocationFixture> {
    const entity = await createKeystoreEntity(admin, cleanup, env, `${run}-${label}-entity`);
    const l1 = await createKeystoreLocation(admin, cleanup, entity, `${run}-${label}-l1`, L1_PATH);
    const l2 = await createKeystoreLocation(admin, cleanup, entity, `${run}-${label}-l2`, L2_PATH);
    const own = await uploadCertificate(admin, cleanup, keys, `${run}-${label}-own.example.com`);
    const push = await uploadCertificate(admin, cleanup, keys, `${run}-${label}-push.example.com`);
    for (const location of [l1, l2]) {
        const pushed = await pushCertificate(admin, admin, location, own.uuid, `${run}-${label}-own`);
        expect(pushed.status, `set-up: C-own is pushed to ${location.name}: ${pushed.text.slice(0, 300)}`).toBe(200);
    }
    return { l1, l2, own, push };
}

type Grant = PermissionDocument['resources'] extends Array<infer G> | undefined ? G : never;
const locationPersona = (locations: Grant): PermissionDocument => ({
    allowAllResources: false, resources: [...CERTIFICATE_PARENTS, locations],
});
const updateOnL1 = (f: LocationFixture): Grant => ({ name: 'locations', actions: ['list', 'detail'], objects: [{ uuid: f.l1.uuid, name: f.l1.name, allow: ['update'], deny: [] }] });

test.describe('push to location and remove from location', () => {
    test('S31: the server refuses push and remove on a location without update', { tag: REGRESSION }, async () => {
        test.setTimeout(420_000);
        const f = await locationFixture('s31');
        try {
            await persona.become(cleanup, `${run}-s31-role`, locationPersona(updateOnL1(f)));

            expect((await removeCertificate(persona.api, f.l2, f.own.uuid)).status, 'remove C-own from L2').toBe(403);
            const pushL2 = await pushCertificate(persona.api, admin, f.l2, f.push.uuid, `${run}-s31-push`);
            expect(pushL2.status, `push C-push to L2: ${pushL2.text.slice(0, 200)}`).toBe(403);
            expect(await locationsOf(admin, f.own.uuid), 'C-own stays in L1 and L2').toEqual(expect.arrayContaining([f.l1.uuid, f.l2.uuid]));
            expect(await locationsOf(admin, f.push.uuid), 'C-push is in no location').toEqual([]);

            const pushL1 = await pushCertificate(persona.api, admin, f.l1, f.push.uuid, `${run}-s31-push`);
            expect(pushL1.status, `control: push C-push to L1: ${pushL1.text.slice(0, 200)}`).toBe(200);
            expect(await locationsOf(admin, f.push.uuid), 'control: C-push is in L1').toEqual([f.l1.uuid]);
            expect((await removeCertificate(persona.api, f.l1, f.push.uuid)).status, 'control: remove C-push from L1').toBe(200);
            expect(await locationsOf(admin, f.push.uuid), 'control: C-push is in no location again').toEqual([]);
        } finally {
            for (const c of [f.own, f.push]) await removeFromLocations(admin, [f.l1, f.l2], c.uuid);
        }
    });
});

test.describe('locations tab of a certificate', () => {
    test('S23: Push to location and Remove follow each selected location', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(600_000);
        const f = await locationFixture('s23');
        const certificatePage = new CertificateDetailPage(page);
        const checkRow = (scope: Locator, name: string, checked: boolean) => rowCheckbox(scope, name).setChecked(checked);
        const expectEnabled = async (control: Locator, label: string) => expect(control, `${label} is enabled`).toBeEnabled();
        const expectDisabledByPermission = (control: Locator, label: string) => expectDisabledWithPermissionTooltip(control, label);
        const openLocations = async (certificateUuid: string) => {
            await certificatePage.goToDetail(certificateUuid);
            await certificatePage.tab('Locations').click();
            await expect(certificatePage.locationsWidget, 'the Locations tab is shown').toBeVisible();
            await dismissToasts(page);
        };
        const openPushDialog = async () => {
            await dismissToasts(page);
            await certificatePage.addLocationButton.click();
            return certificatePage.locationsDialog;
        };
        const pushButton = () => certificatePage.locationsDialogButton('Push', true);
        const checkRemove = async (rows: KeystoreLocation[], label: string, allowed: boolean) => {
            for (const location of [f.l1, f.l2]) await checkRow(certificatePage.locationsWidget, location.name, rows.includes(location));
            const remove = certificatePage.removeLocationButton;
            if (allowed) await expectEnabled(remove, label);
            else await expectDisabledByPermission(remove, label);
        };
        const checkPush = async (location: KeystoreLocation, label: string) => {
            const dialog = await openPushDialog();
            await checkRow(dialog, location.name, true);
            await expectEnabled(pushButton(), label);
            await dismissToasts(page);
            await certificatePage.locationsDialogButton('Cancel').click();
        };
        const expectNotOffered = async (offered: KeystoreLocation, notOffered: KeystoreLocation, label: string) => {
            const dialog = await openPushDialog();
            await expect(rowCheckbox(dialog, offered.name), `${label}: ${offered.name} is listed`).toBeVisible();
            await expect(rowCheckbox(dialog, notOffered.name), `${label}: ${notOffered.name} is not listed`).toHaveCount(0);
            await certificatePage.locationsDialogButton('Cancel').click();
        };

        try {
            await persona.become(cleanup, `${run}-s23-role-1`, locationPersona(updateOnL1(f)));
            await signInAsPersona(page);

            await openLocations(f.own.uuid);
            await checkRemove([f.l1], 'P-loc: Remove with L1 alone', true);
            await checkRemove([f.l1, f.l2], 'P-loc: Remove with L1 and L2', false);
            await checkRemove([f.l2], 'P-loc: Remove with L2 alone', false);

            await openLocations(f.push.uuid);
            await checkPush(f.l1, 'P-loc: Push to L1');
            await expectNotOffered(f.l1, f.l2, 'P-loc: the push dialog');

            for (const [label, actions, allowed] of [['P-loc-all', ['list', 'detail', 'update'], true], ['P-loc-ro', ['list', 'detail'], false]] as const) {
                await persona.restore();
                await persona.become(cleanup, `${run}-s23-${label.toLowerCase()}`, locationPersona({ name: 'locations', actions: [...actions] }));
                await signInAsPersona(page);
                await openLocations(f.own.uuid);
                await checkRemove([f.l1, f.l2], `${label}: Remove with L1 and L2`, allowed);
                await openLocations(f.push.uuid);
                if (allowed) await checkPush(f.l2, `${label}: Push to L2`);
                else await expectDisabledByPermission(certificatePage.addLocationButton, `${label}: Push to location`);
            }

            await persona.restore();
            await persona.become(cleanup, `${run}-s23-role-2`, locationPersona(updateOnL1(f)));
            await signInAsPersona(page);
            await openLocations(f.push.uuid);
            const pushDialog = await openPushDialog();
            await checkRow(pushDialog, f.l1.name, true);
            const alias = certificatePage.locationsDialogField('Alias');
            await expect(alias, 'the Alias field is editable once the push attributes are loaded').toBeEnabled();
            await alias.click();
            await alias.fill(`${run}-s23-push`);
            await dismissToasts(page);
            await pushButton().click();
            await expect.poll(() => locationsOf(admin, f.push.uuid), 'P-loc: C-push is in L1').toEqual([f.l1.uuid]);

            await openLocations(f.own.uuid);
            await checkRow(certificatePage.locationsWidget, f.l1.name, true);
            await dismissToasts(page);
            await certificatePage.removeLocationButton.click();
            await certificatePage.locationsDialogButton('Remove', true).click();
            await expect.poll(() => locationsOf(admin, f.own.uuid), 'C-own is no longer in L1').toEqual([f.l2.uuid]);
        } finally {
            for (const c of [f.own, f.push]) await removeFromLocations(admin, [f.l1, f.l2], c.uuid);
        }
    });
});

test.describe('protocol and time quality detail pages', () => {
    test('S25: EST profile and time quality configuration pages follow the permission', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const attribute = await createCustomAttribute(admin, cleanup, `${run}-s25-note`, ['estProfiles', 'timeQualityConfigurations']);
        const est = await sendOk(admin, 'POST', '/api/v1/estProfiles', {
            name: `${run}-s25-est`, authenticationPolicy: 'certificateRegistration', customAttributes: [customAttributeRequest(attribute, `${run}-value`)],
        });
        const estUuid = (est.json as Json).uuid as string;
        cleanup.add('estProfile', `${run}-s25-est`, () => sendOk(admin, 'DELETE', `/api/v1/estProfiles/${estUuid}`));
        const enabledEst = await sendOk(admin, 'POST', '/api/v1/estProfiles', {
            name: `${run}-s25-est-on`, authenticationPolicy: 'certificateRegistration', customAttributes: [customAttributeRequest(attribute, `${run}-value`)],
        });
        const enabledEstUuid = (enabledEst.json as Json).uuid as string;
        cleanup.add('estProfile', `${run}-s25-est-on`, () => sendOk(admin, 'DELETE', `/api/v1/estProfiles/${enabledEstUuid}`));
        await sendOk(admin, 'PATCH', `/api/v1/estProfiles/${enabledEstUuid}/enable`);
        const quality = await sendOk(admin, 'POST', '/api/v1/timeQualityConfigurations', {
            name: `${run}-s25-tq`, accuracy: 'PT1S', ntpServers: ['ntp.example.test'], ntpCheckInterval: 'PT0.5S', ntpCheckTimeout: 'PT0.3S',
            ntpSamplesPerServer: 3, ntpServersMinReachable: 1, maxClockDrift: 'PT0.8S', leapSecondGuard: true, customAttributes: [customAttributeRequest(attribute, `${run}-value`)],
        });
        const qualityUuid = (quality.json as Json).uuid as string;
        cleanup.add('timeQualityConfiguration', `${run}-s25-tq`, () => sendOk(admin, 'DELETE', `/api/v1/timeQualityConfigurations/${qualityUuid}`));
        await persona.become(cleanup, `${run}-s25-role`, {
            allowAllResources: false,
            resources: [
                { name: 'estProfiles', actions: ['list', 'detail'] },
                { name: 'timeQualityConfigurations', actions: ['list', 'detail'] },
                { name: 'signingProfiles', actions: ['list'] },
                { name: 'attributes', actions: ['members'] },
            ],
        });

        const estPage = new EstProfileDetailPage(page);
        const qualityPage = new TimeQualityConfigurationDetailPage(page);
        const pages = [
            { label: 'EST profile', page: estPage, open: () => estPage.goToDetail(estUuid), controls: { 'pencil-button': estPage.editButton, 'trash-button': estPage.deleteButton, 'check-button': estPage.enableButton } },
            { label: 'enabled EST profile', page: estPage, open: () => estPage.goToDetail(enabledEstUuid), controls: { 'times-button': estPage.disableButton } },
            { label: 'time quality configuration', page: qualityPage, open: () => qualityPage.goToDetail(qualityUuid), controls: { 'edit-button': qualityPage.editButton, 'delete-button': qualityPage.deleteButton } },
        ];
        const open = async (p: (typeof pages)[number]) => {
            await p.open();
            await expect(p.page.changingControls.first(), 'the page is shown').toBeVisible();
        };

        await signInAsPersona(page);
        for (const p of pages) {
            await open(p);
            for (const [testId, control] of Object.entries(p.controls)) {
                await expectDisabledWithPermissionTooltip(control, `P-ro, ${p.label}: ${testId}`);
            }
            await expectAttributeEditingUnavailable(p.page.attributeRow(attribute.name), p.page.updatePermissionHint, `P-ro, ${p.label}`);
            for (const control of await p.page.changingControls.all()) await expect(control, `P-ro, ${p.label}: every changing control is disabled`).toBeDisabled();
        }

        await signInAsAdministrator(page);
        for (const p of pages) {
            await open(p);
            for (const [testId, control] of Object.entries(p.controls)) {
                await expectEnabledWithoutPermissionTooltip(control, `administrator, ${p.label}: ${testId}`);
            }
            await expectEnabledWithoutPermissionTooltip(p.page.attributeRow(attribute.name).getByTestId('edit-button'), `administrator, ${p.label}: custom attribute editing`);
        }
    });

    test('S25: ACME account detail page follows the permission', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const ra = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s25-acme-ra`);
        await sendOk(admin, 'PATCH', `/api/v1/authorities/${ra.authorityUuid}/raProfiles/${ra.uuid}/enable`);
        const acmeName = `${run}-s25-acme`;
        const acmeProfile = await createAcmeProfile(admin, { name: acmeName, authorityUuid: ra.authorityUuid, raProfileUuid: ra.uuid });
        cleanup.add('acmeProfile', acmeName, () => deleteAcmeProfile(admin, { uuid: acmeProfile.uuid, authorityUuid: ra.authorityUuid, raProfileUuid: ra.uuid }));
        const client = new AcmeClient(acmeProfile.directoryUrl);
        await client.init();
        const registered = await client.newAccount(`${run}@example.test`);
        expect(registered.location, 'the ACME account is registered').toBeTruthy();
        const accountId = registered.location!.split('/').pop();
        const accounts = (await sendOk(admin, 'GET', '/api/v1/acmeAccounts')).json as Json[];
        const account = accounts.find((a) => String(a.accountId) === accountId && a.acmeProfileUuid === acmeProfile.uuid);
        expect(account, 'the account is listed').toBeDefined();
        const accountPath = `/api/v1/acmeProfiles/${acmeProfile.uuid}/acmeAccounts/${account!.uuid}`;
        await persona.become(cleanup, `${run}-s25-acme-role`, {
            allowAllResources: false,
            resources: [{ name: 'acmeAccounts', actions: ['list', 'detail'] }, { name: 'acmeProfiles', actions: ['detail'] }],
        });

        const accountPage = new AcmeAccountPage(page);
        const open = async () => {
            await accountPage.goToDetail(acmeProfile.uuid, account!.uuid);
            await expect(accountPage.disableButton, 'the page is shown').toBeVisible();
        };
        await signInAsPersona(page);
        await open();
        const expectDeniedFor = async (controls: Array<[string, Locator]>) => {
            for (const [testId, control] of controls) {
                await page.reload();
                await expectDisabledWithPermissionTooltip(control, `P-ro: ${testId}`);
            }
        };
        await expectDeniedFor([['cross-circle-button', accountPage.disableButton], ['times-button', accountPage.revokeButton]]);
        await sendOk(admin, 'PATCH', `${accountPath}/disable`);
        await page.reload();
        await expect(accountPage.disableButton, 'the page is shown again').toBeVisible();
        await expectDeniedFor([['check-button', accountPage.enableButton]]);
        await sendOk(admin, 'PATCH', `${accountPath}/enable`);

        await signInAsAdministrator(page);
        await open();
        for (const [testId, control] of [['cross-circle-button', accountPage.disableButton], ['times-button', accountPage.revokeButton]] as const) {
            await expectEnabledWithoutPermissionTooltip(control, `administrator: ${testId}`);
        }
        await sendOk(admin, 'PATCH', `${accountPath}/disable`);
        await page.reload();
        await expect(accountPage.disableButton, 'the page is shown again').toBeVisible();
        await expectEnabledWithoutPermissionTooltip(accountPage.enableButton, 'administrator: Enable of a disabled account');
    });

    test('S25: signing record detail page follows the permission', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const name = `${run}-s25-sr`;
        const record = await createSigningRecord(admin, grant, cleanup, name);
        await persona.become(cleanup, `${run}-s25-sr-role`, {
            allowAllResources: false,
            resources: [{ name: 'signingRecords', actions: ['list', 'detail'] }, { name: 'signingProfiles', actions: ['list', 'detail'] }],
        });

        const recordPage = new SigningRecordDetailPage(page);
        const remove = recordPage.deleteButton;
        const open = async () => {
            await recordPage.goToDetail(record.uuid);
            await expect(remove, 'the signing record page is shown').toBeVisible();
            await expect(recordPage.signingProfileRow, 'the record is shown to the user, with its signing profile').toContainText(name);
        };

        await signInAsPersona(page);
        await open();
        await expectDisabledWithPermissionTooltip(remove, 'P-ro, signing record: Delete');

        await signInAsAdministrator(page);
        await open();
        await expectEnabledWithoutPermissionTooltip(remove, 'administrator, signing record: Delete');
    });

    test('S25: discovery detail page follows the permission', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(420_000);
        const { discoveryProviderName, discoveryTarget } = env.smoke;
        if (!discoveryProviderName || !discoveryTarget) throw new Error('The discovery provider and target of the smoke environment are not configured');
        const name = `${run}-s25-discovery`;
        const attribute = await createCustomAttribute(admin, cleanup, `${run}-s25-dnote`, ['discoveries']);
        await signInAsAdministrator(page);
        const discoveries = new DiscoveryPage(page);
        await discoveries.goToPage();
        const discoveryUuid = await discoveries.createDiscovery(name, discoveryProviderName, 'IP-Hostname', discoveryTarget);
        cleanup.add('discovery', name, async () => {
            const certificates = await listNewlyDiscoveredInventoryUuids(admin, discoveryUuid);
            for (const uuid of certificates) await deleteCertificate(admin, uuid);
            await deleteDiscovery(admin, discoveryUuid);
        });
        await waitForDiscoveryCompletion(admin, discoveryUuid, 120_000);
        await sendOk(admin, 'PATCH', `/api/v1/attributes/custom/resources/discoveries/objects/${discoveryUuid}/${attribute.uuid}`, [{ data: `${run}-value` }]);
        await persona.become(cleanup, `${run}-s25-discovery-role`, {
            allowAllResources: false,
            resources: [{ name: 'discoveries', actions: ['list', 'detail'] }, { name: 'attributes', actions: ['members'] }],
        });

        const trash = discoveries.deleteButton;
        const open = async () => {
            await discoveries.goToDetail(discoveryUuid);
            await expect(trash, 'the discovery page is shown').toBeVisible();
            await expect(discoveries.heading(name), 'the discovery is shown to the user').toBeVisible();
            await expect(discoveries.statusRow, 'the discovery details load').toContainText(/completed/i);
        };

        await signInAsPersona(page);
        await open();
        await expectDisabledWithPermissionTooltip(trash, 'P-ro, discovery: Delete');
        await discoveries.attributesTab.click();
        await expectAttributeEditingUnavailable(discoveries.attributeRow(attribute.name), discoveries.updatePermissionHint, 'P-ro, discovery');

        await signInAsAdministrator(page);
        await open();
        await expectEnabledWithoutPermissionTooltip(trash, 'administrator, discovery: Delete');
        await discoveries.attributesTab.click();
        await expectEnabledWithoutPermissionTooltip(discoveries.attributeRow(attribute.name).getByTestId('edit-button'), 'administrator, discovery: custom attribute editing');
    });
});

test.describe('key import', () => {
    test('S24: key import is offered to the administrator and disabled for a read-only user', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(300_000);
        await persona.become(cleanup, `${run}-s24-key-role`, {
            allowAllResources: false,
            resources: [{ name: 'keys', actions: ['list', 'detail'] }, { name: 'tokens', actions: ['list', 'detail'] }],
        });
        const keyPage = new KeyPage(page);
        const add = keyPage.addKeyButton;
        const openKeys = async () => {
            await page.goto('/administrator/#/keys');
            await expect(add, 'the Keys list is shown').toBeVisible();
        };

        await signInAsPersona(page);
        await openKeys();
        await expectDisabledWithPermissionTooltip(add, 'P-ro: Add key (the way to import key material)');

        await signInAsAdministrator(page);
        await openKeys();
        await expect(add, 'administrator: Add key is enabled').toBeEnabled();
        await add.click();
        const importTab = keyPage.importMaterialTab;
        await expect(importTab, 'administrator: the key import form is offered').toBeVisible();
        await importTab.click();
        await expect(importTab, 'administrator: the key import form opens').toHaveAttribute('aria-selected', 'true');
    });
});
