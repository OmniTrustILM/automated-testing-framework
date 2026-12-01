/**
 * qa-conf-secrets-alerts — a one-off check, not for merge: which requests the Secrets list page sends for a user who
 * owns a secret and holds no role, which of them are refused, and which error alerts the page then shows.
 * Controls: the same owner with list grants on groups and vault profiles; a roleless owner of a certificate on the
 * Certificates list. Run on the Testkube Epic workflow with grep @qa-conf-secrets-alerts. Objects carry the run's prefix
 * and are removed by the cleanup.
 */
import { test, expect, request as playwrightRequest, APIRequestContext, Page } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, adminApi, send, sendOk, waitUntil } from '../../../utils/epicOwnership';
import { LoginPage } from '../../../pages/LoginPage';
import { Persona, createSecret, createVaultProfile, newKeyMaterial, readProfileOf, restrictedCredentials, uploadCertificate } from '../../../utils/epicVisibility';

test.describe.configure({ timeout: 600_000 });

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
const cleanup = new Cleanup();
const run = uniqueName('qa-conf-secalerts').toLowerCase();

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

async function signIn(page: Page): Promise<void> {
    await page.context().clearCookies();
    const login = new LoginPage(page, { ...env, ...restrictedCredentials() });
    await login.goto();
    await login.login();
}

/** Opens a list page and returns the refused API requests sent while it loads and the alerts it then shows. */
async function openAndRead(page: Page, label: string, hash: string, shown: string): Promise<{ refused: string[]; alerts: string[] }> {
    const refused: string[] = [];
    const onResponse = (r: { status(): number; url(): string; request(): { method(): string } }) => {
        if (r.status() === 403 && r.url().includes('/api/')) refused.push(`${r.request().method()} ${r.url().replace(/^.*\/api/, '/api')}`);
    };
    page.on('response', onResponse);
    await page.goto(`/administrator/#/${hash}`);
    await expect(page.locator('main').getByText(shown).first(), `${label}: the list holds ${shown}`).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(2_000);
    const alerts = (await page.getByRole('alert').allTextContents()).map((t) => t.trim()).filter(Boolean);
    page.off('response', onResponse);
    console.log(`secalerts | ${label} | refused: ${JSON.stringify(refused)} | alerts: ${JSON.stringify(alerts)}`);
    return { refused, alerts };
}

test('Secrets list of a roleless secret owner: refused requests and alerts', { tag: ['@qa-conf-secrets-alerts'] }, async ({ page }) => {
    const info = await send(admin, 'GET', '/api/v1/info');
    console.log(`secalerts build: ${info.status} ${info.text.slice(0, 400)}`);

    const vault = await createVaultProfile(admin, cleanup, `${run}-vp`);
    const secret = await createSecret(admin, cleanup, vault, `${run}-own`, { ownerUuid: persona.userUuid });
    const certificate = await uploadCertificate(admin, cleanup, newKeyMaterial(), `${run}-own.example.com`, { ownerUuid: persona.userUuid });

    await persona.becomeRoleless();
    await waitUntil(async () => (await readProfileOf(persona.api)).allowedListings.includes('secrets'), 'the owner may list secrets');
    // a fresh sign-in before each page: alerts stay on screen across in-app navigation
    const rounds = [];
    for (const round of [1, 2]) {
        await signIn(page);
        rounds.push(await openAndRead(page, `round ${round}, roleless owner, Secrets`, 'secrets', secret.name));
    }
    await signIn(page);
    const certificates = await openAndRead(page, 'control, roleless owner, Certificates', 'certificates', certificate.cn);

    await persona.become(cleanup, `${run}-role`, {
        allowAllResources: false,
        resources: [
            { name: 'groups', actions: ['list'] },
            { name: 'vaultProfiles', actions: ['list'] },
            { name: 'vaults', actions: ['list'] },
        ],
    });
    await signIn(page);
    const granted = await openAndRead(page, 'control, owner with groups/vaultProfiles/vaults list, Secrets', 'secrets', secret.name);

    for (const [i, r] of rounds.entries()) {
        expect.soft(r.alerts, `round ${i + 1}: the Secrets page of a roleless owner shows no error alert`).toEqual([]);
        expect.soft(r.refused, `round ${i + 1}: the Secrets page of a roleless owner sends no refused request`).toEqual([]);
    }
    expect.soft(certificates.alerts.filter((a) => /Group|Vault/i.test(a)), 'control: the Certificates page shows no group or vault alert').toEqual([]);
    expect.soft(granted.alerts.filter((a) => /Group|Vault/i.test(a)), 'control: with list grants the Secrets page shows no group or vault alert').toEqual([]);
});
