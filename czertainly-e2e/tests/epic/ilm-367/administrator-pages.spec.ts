/**
 * administrator-pages — Epic ilm#367: the administrator is offered every operation on the detail pages.
 * WHY: gating the controls by the allowed-actions answer must not take anything from a user who may do everything.
 * HOW: the administrator opens a certificate, an RA profile, a role and the settings; no changing control is disabled, no permission tooltip appears, and the answer reports every grantable action.
 */

import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, adminApi, issueThroughRaProfile, sendOk } from '../../../utils/epicOwnership';
import { readSmokeState } from '../../../utils/smokeState';
import { actionsByObject, allowedActions, createRole, createSecret, createSigningProfile, createVaultProfile } from '../../../utils/epicVisibility';
import { PermissionPage } from '../../../pages/PermissionPage';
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
            for (const testId of testIds) await expectEnabledWithoutPermissionTooltip(page, ui.control(testId).first(), `${label}: ${testId}`);
        };

        // the S12 lists: Add is enabled
        for (const [list, add] of [['certificates', 'add-certificate-button'], ['raprofiles', 'plus-button'], ['signingprofiles', 'create-button'], ['secrets', 'plus-button']]) {
            await page.goto(`/administrator/#/${list}`);
            await expect(ui.control(add).first(), `${list}: the page is shown`).toBeVisible();
            await expectEnabled(`${list} list`, [add]);
        }

        await page.goto(`/administrator/#/signingprofiles/detail/${signingProfile.uuid}`);
        await expect(ui.control('edit-button'), 'the signing profile page is shown').toBeVisible();
        await expectEnabled('signing profile', ['edit-button', 'delete-button']);

        await page.goto(`/administrator/#/certificates/detail/${certificateUuid}`);
        await expect(ui.control('trash-button'), 'the certificate page is shown').toBeVisible();
        await expectEnabled('certificate', ['trash-button', 'retweet-button', 'rekey-button', 'minus-square-button', 'gavel-button', 'archive-button']);
        await expect(ui.control('minus-square-button').first(), 'MUTATION').toBeDisabled();

        await page.goto(`/administrator/#/raprofiles/detail/${state.authorityUuid}/${state.raProfileUuid}`);
        await expect(ui.control('edit-button'), 'the RA profile page is shown').toBeVisible();
        await expectEnabled('RA profile', ['edit-button', 'delete-button', 'disable-button']);

        await page.goto(`/administrator/#/roles/detail/${role.uuid}`);
        await expect(ui.control('pencil-button'), 'the role page is shown').toBeVisible();
        await expectEnabled('role', ['pencil-button', 'trash-button', 'user-cog-button', 'lock-button']);

        await page.goto('/administrator/#/settings');
        await expect(ui.control('pencil-button'), 'the settings page is shown').toBeVisible();
        await expectEnabled('settings', ['pencil-button']);
    });
});
