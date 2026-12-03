/**
 * qa-conf-secrets-screens: a one-off, not for merge. Screenshots of the Secrets list of a roleless secret owner with
 * the 403 error alerts (fe-administrator#2541), the user menu masked. Run with grep @qa-conf-secrets-screens.
 */
import { test, expect, request as playwrightRequest, APIRequestContext, Page } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, adminApi, waitUntil } from '../../../utils/epicOwnership';
import { readProfile } from '../../../utils/regression/rbac/identities';
import { signInAsPersona } from '../../../pages/ui/signIn';
import { Persona, createSecret, createVaultProfile } from '../../../utils/epicVisibility';

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
const cleanup = new Cleanup();
const run = uniqueName('qa-conf-secscr').toLowerCase();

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

async function shot(page: Page, name: string): Promise<void> {
    const body = await page.screenshot({ fullPage: false, mask: [page.locator('header'), page.getByRole('banner')], maskColor: '#0062cc' });
    await test.info().attach(name, { body, contentType: 'image/png' });
}

test('Secrets list of a roleless secret owner: screenshots of the 403 alerts', { tag: ['@qa-conf-secrets-screens'] }, async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const vault = await createVaultProfile(admin, cleanup, `${run}-vp`);
    const secret = await createSecret(admin, cleanup, vault, `${run}-own`, { ownerUuid: persona.userUuid });
    await persona.becomeRoleless();
    await waitUntil(async () => (await readProfile(persona.api)).allowedListings.includes('secrets'), 'the owner may list secrets');

    const refused: string[] = [];
    page.on('response', (r) => {
        if (r.status() === 403 && r.url().includes('/api/')) refused.push(`${r.request().method()} ${r.url().replace(/^.*\/api/, '/api')}`);
    });
    await signInAsPersona(page, env);
    await page.goto('/administrator/#/secrets');
    await expect(page.locator('main').getByText(secret.name).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId(/^alert-\d+$/).first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_500);
    const alerts = (await page.getByTestId(/^alert-\d+$/).allTextContents()).map((t) => t.trim());
    console.log(`secscreens | refused: ${JSON.stringify(refused)} | alerts: ${JSON.stringify(alerts)}`);
    await shot(page, 'secrets-list-403-alerts');
    await page.getByTestId(/^alert-\d+$/).first().hover();
    await shot(page, 'secrets-list-403-alerts-hover');
});
