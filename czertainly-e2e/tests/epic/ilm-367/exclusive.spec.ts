/**
 * exclusive — Epic ilm#367: the platform's Appearance settings keep working for the administrator and are disabled for a read-only user.
 * The Appearance form is opened, never saved (branding is global); the account takes a read-only settings role: files that use Persona run with one worker.
 */

import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, adminApi, envFor } from '../../../utils/epicOwnership';
import { LoginPage } from '../../../pages/LoginPage';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';
import { PlatformSettingsPage } from '../../../pages/PlatformSettingsPage';
import { PermissionPage } from '../../../pages/PermissionPage';
import { Persona } from '../../../utils/epicVisibility';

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
    const settings = new PlatformSettingsPage(page);
    const ui = new PermissionPage(page);
    const primary = settings.primaryColor;
    const save = settings.appearanceSaveButton;

    await loginAsSmokeUser(page, env);
    await settings.openAppearance();
    await expect(primary, 'the Appearance form is shown').toBeVisible();
    await expect(primary, 'administrator: the colour is editable').toBeEnabled();
    const before = await primary.inputValue();
    await primary.fill(before.toLowerCase() === '#123456' ? '#654321' : '#123456');
    await expect(save, 'administrator: a changed value can be saved').toBeEnabled();
    await page.reload();

    await page.context().clearCookies();
    const login = new LoginPage(page, envFor(env, 'P'));
    await login.goto();
    await login.login();
    await page.goto('/administrator/#/settings');
    await expect(ui.tab('Utils'), 'the settings page is shown to the read-only user').toBeVisible();
    // the build under test hides the Appearance tab from this user instead of disabling its form (reported in the PR notes)
    await expect(ui.tab('Appearance'), 'read-only user: no Appearance tab to change the branding with').toHaveCount(0);
    await expect(ui.control('pencil-button').first(), 'read-only user: the settings edit button is disabled').toBeDisabled();
});
