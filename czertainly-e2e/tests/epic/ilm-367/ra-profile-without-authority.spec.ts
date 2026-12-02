/**
 * ra-profile-without-authority — Epic ilm#367: an RA profile whose authority was force-deleted keeps its enable, disable and custom attribute actions.
 * WHY: the page decides its controls from the profile's allowed actions; a profile without an authority must still report and accept them.
 * HOW: the administrator makes an authority and a profile with a custom attribute value, force-deletes the authority, then uses the detail page.
 */

import { test, expect as baseExpect, request as playwrightRequest } from '@playwright/test';
import { loadEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, Json, adminApi, createCustomAttribute, send, sendOk } from '../../../utils/epicOwnership';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';
import { RaProfilePage } from '../../../pages/RaProfilePage';
import { readSmokeState } from '../../../utils/smokeState';
import { createAuthority, deleteAuthority } from '../../../utils/authorityUtils';
import { createRaProfileOfSetup, actionsByObject, allowedActions } from '../../../utils/epicVisibility';
import { customAttributeRequest, customAttributeValue } from '../../../utils/regression/customAttributes';

// the shared environment answers slowly while two workers run: a page or request gets 30 s before an assertion fails
const expect = baseExpect.configure({ timeout: 30_000 });

test.describe('RA profile without an authority', () => {
    test('S20: an RA profile without an authority can be enabled, disabled and edited', { tag: ['@epic-367'] }, async ({ page }) => {
        test.setTimeout(300_000);
        const env = loadEnv();
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const run = uniqueName('e367-s20').toLowerCase();
        const grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
        const admin = adminApi(grant, env);
        const cleanup = new Cleanup();
        try {
            const setupAuthority = (await sendOk(admin, 'GET', `/api/v1/authorities/${state.authorityUuid}`)).json as Json;
            const authority = await createAuthority(admin, {
                name: `${run}-authority`, connectorUuid: String(setupAuthority.connectorUuid), wsUrl: env.smoke.ejbcaWsUrl!,
                credential: { uuid: state.credentialUuid, name: state.credentialName },
            });
            cleanup.add('authority', authority.name, () => deleteAuthority(admin, authority.uuid));
            const attribute = await createCustomAttribute(admin, cleanup, `${run}-note`, ['raProfiles']);
            const profile = await createRaProfileOfSetup(admin, cleanup, env, `${run}-profile`, authority.uuid);
            cleanup.add('raProfile without authority', profile.name, async () => {
                const answer = await send(admin, 'DELETE', `/api/v1/raProfiles/${profile.uuid}`);
                if ((answer.status < 200 || answer.status >= 300) && answer.status !== 404) {
                    throw new Error(`DELETE of the RA profile answered ${answer.status}: ${answer.text.slice(0, 300)}`);
                }
            });

            const detail = (await sendOk(admin, 'GET', `/api/v1/authorities/${authority.uuid}/raProfiles/${profile.uuid}`)).json as Json;
            await sendOk(admin, 'PUT', `/api/v1/authorities/${authority.uuid}/raProfiles/${profile.uuid}`, {
                description: detail.description ?? '',
                attributes: (detail.attributes as Json[]).map((a) => ({ uuid: a.uuid, name: a.name, content: a.content })),
                customAttributes: [customAttributeRequest(attribute, `${run}-before`)],
            });
            await sendOk(admin, 'DELETE', '/api/v1/authorities/force', [authority.uuid]);
            cleanup.forget('authority', authority.name);

            const stored = async () => (await sendOk(admin, 'GET', `/api/v1/raProfiles/${profile.uuid}`)).json as Json;
            expect((await stored()).authorityInstanceUuid ?? null, 'the profile has no authority').toBeNull();
            expect(customAttributeValue(await stored(), attribute.name), 'the attribute value is set').toBe(`${run}-before`);
            expect((await stored()).enabled, 'the profile starts disabled').toBe(false);

            const reported = actionsByObject(await allowedActions(admin, 'raProfiles', [profile.uuid]))[profile.uuid];
            expect(reported, 'enable and update are reported').toEqual(expect.arrayContaining(['enable', 'update']));

            await loginAsSmokeUser(page, env);
            const raProfilePage = new RaProfilePage(page);
            await raProfilePage.goToDetail('unknown', profile.uuid);
            const main = raProfilePage.main;
            await expect(main.getByTestId('edit-button').first(), 'Edit stays disabled: the page needs an authority to edit').toBeDisabled();

            await expect(main.getByTestId('enable-button').first(), 'Enable is enabled').toBeEnabled();
            await main.getByTestId('enable-button').first().click();
            await raProfilePage.assertStatus('Enabled');
            expect((await stored()).enabled, 'Enable changed the profile').toBe(false);

            await expect(main.getByTestId('disable-button').first(), 'Disable is enabled').toBeEnabled();
            await main.getByTestId('disable-button').first().click();
            await raProfilePage.assertStatus('Disabled');
            expect((await stored()).enabled, 'Disable changed the profile').toBe(false);

            await raProfilePage.tab('Attributes').click();
            const attributeRow = main.locator('tr').filter({ hasText: attribute.name });
            await expect(attributeRow.getByTestId('edit-button'), 'custom attribute editing is enabled').toBeEnabled();
            await attributeRow.getByTestId('edit-button').click();
            const input = main.getByTestId(`text-input-${attribute.name}`);
            await input.click();
            await input.fill(`${run}-after`);
            await main.getByTestId('save-custom-value').click();
            await expect.poll(async () => customAttributeValue(await stored(), attribute.name), { message: 'the new attribute value is saved' }).toBe(`${run}-after`);
            await expect(main, 'no action ended in an error').not.toContainText(/access denied|unexpected error/i);
        } finally {
            try {
                await cleanup.run(admin);
            } finally {
                await admin.dispose();
                await grant.dispose();
            }
        }
    });
});
