/**
 * administrator-pages — Epic ilm#367: the administrator is offered every operation on the detail pages.
 * WHY: gating the controls by the allowed-actions answer must not take anything from a user who may do everything.
 * HOW: the administrator opens a certificate, an RA profile, a role and the settings; no changing control is disabled, no permission tooltip appears, and the answer reports every grantable action.
 */

import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, Json, adminApi, createCustomAttribute, issueThroughRaProfile, sendOk } from '../../../utils/epicOwnership';
import { customAttributeRequest } from '../../../utils/regression/customAttributes';
import { readSmokeState } from '../../../utils/smokeState';
import { actionsByObject, allowedActions, createRaProfileOfSetup, createRole, createSecret, createSigningProfile, createVaultProfile } from '../../../utils/epicVisibility';
import { PermissionPage } from '../../../pages/PermissionPage';
import { RaProfilePage } from '../../../pages/RaProfilePage';
import { RolePage } from '../../../pages/RolePage';
import { CertificateDetailPage } from '../../../pages/CertificateDetailPage';
import { PlatformSettingsPage } from '../../../pages/PlatformSettingsPage';
import { SigningProfileDetailPage } from '../../../pages/SigningProfileDetailPage';
import { expectEnabledWithoutPermissionTooltip } from '../../../pages/ui/permissionTooltip';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';

const REGRESSION = ['@epic-367', '@regression'];

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
const cleanup = new Cleanup();
const run = uniqueName('e367').toLowerCase();

test.beforeAll(async () => {
    test.setTimeout(90_000);
    env = loadEnv();
    grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    admin = adminApi(grant, env);
});

test.afterAll(async () => {
    test.setTimeout(300_000);
    try {
        await cleanup.run(admin);
    } finally {
        await admin?.dispose();
        await grant?.dispose();
    }
});

test.describe('administrator, detail pages', () => {
    test('S19: the administrator is offered every operation', { tag: REGRESSION }, async ({ page }) => {
        test.setTimeout(300_000);
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const certificateUuid = await issueThroughRaProfile(admin, admin, cleanup, { authorityUuid: state.authorityUuid, raProfileUuid: state.raProfileUuid }, `${run}-s19.example.com`);
        const role = await createRole(admin, cleanup, `${run}-s19-subject`, { allowAllResources: false, resources: [] });

        const signingProfile = await createSigningProfile(admin, cleanup, `${run}-s19-sp`);
        const vault = await createVaultProfile(admin, cleanup, `${run}-s19-vp`);
        const secret = await createSecret(admin, cleanup, vault, `${run}-s19-secret`);

        const ownRaProfile = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s19-ra`);
        const attribute = await createCustomAttribute(admin, cleanup, `${run}-s19-note`, ['raProfiles']);
        const profilePath = `/api/v1/authorities/${ownRaProfile.authorityUuid}/raProfiles/${ownRaProfile.uuid}`;
        const profileDetail = (await sendOk(admin, 'GET', profilePath)).json as Json;
        await sendOk(admin, 'PUT', profilePath, {
            description: profileDetail.description ?? '',
            attributes: (profileDetail.attributes as Json[]).map((a) => ({ uuid: a.uuid, name: a.name, content: a.content })),
            customAttributes: [customAttributeRequest(attribute, `${run}-value`)],
        });

        const resources = (await sendOk(admin, 'GET', '/api/v1/auth/resources')).json as Array<{ name: string; actions: unknown[] }>;
        const reportedFor = async (resource: string, uuid: string) => actionsByObject(await allowedActions(admin, resource, [uuid]))[uuid];
        const grantable = async (resource: string) => ((resources.find((r) => r.name === resource)?.actions ?? []) as Array<{ name: string }>).map((a) => a.name);
        // list, create and register make new objects: they belong to the resource, not to one object
        for (const [label, resource, uuid] of [
            ['certificate', 'certificates', certificateUuid], ['RA profile', 'raProfiles', state.raProfileUuid],
            ['signing profile', 'signingProfiles', signingProfile.uuid], ['secret', 'secrets', secret.uuid],
        ] as const) {
            const answer = await reportedFor(resource, uuid);
            const objectActions = (await grantable(resource)).filter((a) => !['list', 'create', 'register'].includes(a));
            expect(objectActions, `${label}: the platform lists its grantable actions`).toEqual(expect.arrayContaining(['detail', 'update', 'delete']));
            expect(answer, `${label}: every grantable action of the object is reported`).toEqual(expect.arrayContaining(objectActions));
        }

        await loginAsSmokeUser(page, env);
        const ui = new PermissionPage(page);
        const expectEnabled = async (label: string, testIds: string[]) => {
            for (const testId of testIds) await expectEnabledWithoutPermissionTooltip(ui.control(testId).first(), `${label}: ${testId}`);
        };

        // the S12 lists: Add is enabled
        for (const [list, add] of [['certificates', 'add-certificate-button'], ['raprofiles', 'plus-button'], ['signingprofiles', 'create-button'], ['secrets', 'plus-button']]) {
            await page.goto(`/administrator/#/${list}`);
            await expect(ui.control(add).first(), `${list}: the page is shown`).toBeVisible();
            await expectEnabled(`${list} list`, [add]);
        }

        // with a row checked, Delete is enabled on each list
        for (const [list, name, remove] of [
            ['certificates', `${run}-s19.example.com`, 'delete-button'], ['raprofiles', ownRaProfile.name, 'trash-button'],
            ['signingprofiles', signingProfile.name, 'delete-button'], ['secrets', secret.name, 'delete-button'],
        ]) {
            await page.goto(`/administrator/#/${list}`);
            await ui.rowCheckbox(name).check();
            await expectEnabled(`${list} list`, [remove]);
        }

        await page.goto(`/administrator/#/secrets/detail/${secret.uuid}`);
        await expect(ui.control('pencil-button'), 'the secret page is shown').toBeVisible();
        await expectEnabled('secret', ['pencil-button', 'trash-button', 'times-button']);
        const reportedForSecret = await reportedFor('secrets', secret.uuid);
        expect(reportedForSecret, 'the secret page is opened for the secret whose actions were asked for').toEqual(expect.arrayContaining(['detail', 'update', 'delete']));

        const signingProfilePage = new SigningProfileDetailPage(page);
        await signingProfilePage.goToDetail(signingProfile.uuid);
        await expect(signingProfilePage.editButton, 'the signing profile page is shown').toBeVisible();
        await expectEnabledWithoutPermissionTooltip(signingProfilePage.editButton, 'signing profile: edit-button');
        await expectEnabledWithoutPermissionTooltip(signingProfilePage.deleteButton, 'signing profile: delete-button');

        const certificatePage = new CertificateDetailPage(page);
        await certificatePage.goToDetail(certificateUuid);
        await expect(certificatePage.deleteButton.first(), 'the certificate page is shown').toBeVisible();
        for (const [name, control] of [
            ['trash-button', certificatePage.deleteButton], ['retweet-button', certificatePage.renewButton], ['rekey-button', certificatePage.rekeyButton],
            ['minus-square-button', certificatePage.revokeButton], ['gavel-button', certificatePage.checkComplianceButton], ['archive-button', certificatePage.archiveButton],
        ] as const) {
            await expectEnabledWithoutPermissionTooltip(control.first(), `certificate: ${name}`);
        }

        const raProfilePage = new RaProfilePage(page);
        await raProfilePage.goToDetail(state.authorityUuid, state.raProfileUuid);
        await expect(raProfilePage.editButton, 'the RA profile page is shown').toBeVisible();
        for (const [name, control] of [['edit-button', raProfilePage.editButton], ['delete-button', raProfilePage.deleteButton], ['disable-button', raProfilePage.disableButton]] as const) {
            await expectEnabledWithoutPermissionTooltip(control, `RA profile: ${name}`);
        }

        await raProfilePage.goToDetail(ownRaProfile.authorityUuid, ownRaProfile.uuid);
        await expect(raProfilePage.editButton, 'the RA profile page with a custom attribute is shown').toBeVisible();
        await raProfilePage.openTab('Attributes');
        await expect(raProfilePage.attributeRow(attribute.name), 'the custom attribute is shown').toBeVisible();
        await expect(raProfilePage.customValueEditButton(attribute.name), 'the custom attribute has an edit control').toHaveCount(1);
        await expectEnabledWithoutPermissionTooltip(raProfilePage.customValueEditButton(attribute.name), 'custom attribute: edit-button');
        await expect(raProfilePage.updatePermissionHint, 'no permission hint is shown').toHaveCount(0);

        const rolePage = new RolePage(page);
        await rolePage.goToDetail(role.uuid);
        await expect(rolePage.editRoleButton, 'the role page is shown').toBeVisible();
        for (const [name, control] of [['pencil-button', rolePage.editRoleButton], ['trash-button', rolePage.deleteRoleButton], ['user-cog-button', rolePage.roleUsersButton], ['lock-button', rolePage.rolePermissionsButton]] as const) {
            await expectEnabledWithoutPermissionTooltip(control, `role: ${name}`);
        }

        const settingsPage = new PlatformSettingsPage(page);
        await page.goto('/administrator/#/settings');
        await expect(settingsPage.editButton, 'the settings page is shown').toBeVisible();
        await expectEnabledWithoutPermissionTooltip(settingsPage.editButton, 'settings: pencil-button');
    });
});
