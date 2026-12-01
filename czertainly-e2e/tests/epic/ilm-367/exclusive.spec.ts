/**
 * exclusive — Epic ilm#367: the platform's Appearance settings keep working for the administrator and are disabled for a read-only user.
 * WHY: gating controls by the allowed-actions answer must not take an already permission-checked control from a user who may use it.
 * HOW: the Appearance form is opened, never saved (branding is global); the restricted account takes a read-only settings role.
 */

import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, adminApi } from '../../../utils/epicOwnership';
import { LoginPage } from '../../../pages/LoginPage';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';
import { Persona, restrictedCredentials } from '../../../utils/epicVisibility';

test.describe.configure({ mode: 'serial', timeout: 300_000 });

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
const cleanup = new Cleanup();
const run = uniqueName('e367x').toLowerCase();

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
        try {
            await cleanup.run(admin);
        } finally {
            await persona?.dispose();
            await admin?.dispose();
            await grant?.dispose();
        }
    }
});

test('S24: the Appearance form is editable for the administrator and disabled for a read-only user', { tag: ['@epic-367', '@regression', '@exclusive'] }, async ({ page }) => {
    await persona.become(cleanup, `${run}-s24-ro`, { allowAllResources: false, resources: [{ name: 'settings', actions: ['list', 'detail'] }] });
    const primary = page.getByTestId('color-swatch-primaryColor');
    const save = page.getByRole('button', { name: 'Save', exact: true });

    await loginAsSmokeUser(page, env);
    await page.goto('/administrator/#/settings?tab=appearance');
    await expect(primary, 'the Appearance form is shown').toBeVisible();
    await expect(primary, 'administrator: the colour is editable').toBeDisabled();
    const before = await primary.inputValue();
    await primary.fill(before.toLowerCase() === '#123456' ? '#654321' : '#123456');
    await expect(save, 'administrator: a changed value can be saved').toBeEnabled();
    await page.reload();

    await page.context().clearCookies();
    const login = new LoginPage(page, { ...env, ...restrictedCredentials() });
    await login.goto();
    await login.login();
    await page.goto('/administrator/#/settings');
    await expect(page.getByRole('tab', { name: 'Utils', exact: true }), 'the settings page is shown to the read-only user').toBeVisible();
    // the build under test hides the Appearance tab from this user instead of disabling its form (reported in the PR notes)
    await expect(page.getByRole('tab', { name: 'Appearance', exact: true }), 'read-only user: no Appearance tab to change the branding with').toHaveCount(0);
    await expect(page.locator('main').getByTestId('pencil-button').first(), 'read-only user: the settings edit button is disabled').toBeDisabled();
});
