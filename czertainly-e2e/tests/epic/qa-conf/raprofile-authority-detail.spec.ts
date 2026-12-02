/**
 * qa-conf-raprofile-authority — a one-off check, not for merge: what a user whose only grant is Detail on one RA profile gets from
 * the RA profile endpoints, from allowed-actions and from the RA profile page, opened with its authority in the route and without
 * ("unknown"). Control: the same user with Detail on the profile's authority as well. Run on the Testkube Epic workflow with
 * grep @qa-conf-raprofile-authority. Objects carry the run's prefix and are removed by the cleanup.
 */
import { test, expect, request as playwrightRequest, APIRequestContext, Page } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, Json, adminApi, envFor, send, sendOk } from '../../../utils/epicOwnership';
import { LoginPage } from '../../../pages/LoginPage';
import { PermissionDocument } from '../../../utils/regression/rbac/authApi';
import { Persona, actionsByObject, allowedActions, createRaProfileOfSetup } from '../../../utils/epicVisibility';

test.describe.configure({ timeout: 600_000 });

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
const cleanup = new Cleanup();
const run = uniqueName('qa-conf-rapauth').toLowerCase();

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
    const login = new LoginPage(page, envFor(env, 'P'));
    await login.goto();
    await login.login();
}

/** Opens the RA profile page and returns the refused API requests, whether the Authority denial and the profile name are shown. */
async function openPage(page: Page, route: string, name: string): Promise<{ refused: string[]; denied: boolean; named: boolean }> {
    const refused: string[] = [];
    const onResponse = (r: { status(): number; url(): string; request(): { method(): string } }) => {
        if (r.status() === 403 && r.url().includes('/api/')) refused.push(`${r.request().method()} ${r.url().replace(/^.*\/api/, '/api')}`);
    };
    page.on('response', onResponse);
    await page.goto(`/administrator/#/raprofiles/detail/${route}`);
    const main = page.locator('main');
    const denied = main.getByText(/Required 'Detail' permission for 'Authority'/).first();
    const named = main.getByText(name).first();
    await expect(denied.or(named).first(), `${route}: the page has loaded`).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState('networkidle');
    page.off('response', onResponse);
    return { refused, denied: await denied.isVisible(), named: await named.isVisible() };
}

test('RA profile page for a user with Detail on the RA profile only', { tag: ['@qa-conf-raprofile-authority'] }, async ({ page }) => {
    const profile = await createRaProfileOfSetup(admin, cleanup, env, `${run}-a`);
    const authority = (await sendOk(admin, 'GET', `/api/v1/authorities/${profile.authorityUuid}`)).json as Json;
    const onProfile: PermissionDocument = {
        allowAllResources: false,
        resources: [{ name: 'raProfiles', actions: [], objects: [{ uuid: profile.uuid, name: profile.name, allow: ['detail'], deny: [] }] }],
    };

    await persona.become(cleanup, `${run}-role-profile`, onProfile);
    const plain = await send(persona.api, 'GET', `/api/v1/raProfiles/${profile.uuid}`);
    const underAuthority = await send(persona.api, 'GET', `/api/v1/authorities/${profile.authorityUuid}/raProfiles/${profile.uuid}`);
    const reported = actionsByObject(await allowedActions(persona.api, 'raProfiles', [profile.uuid]));
    console.log(`P-objdetail API: GET /raProfiles/{uuid} ${plain.status}; GET /authorities/{a}/raProfiles/{uuid} ${underAuthority.status}; `
        + `allowed-actions ${JSON.stringify(reported)}`);

    await signIn(page);
    const withAuthority = await openPage(page, `${profile.authorityUuid}/${profile.uuid}`, profile.name);
    const withoutAuthority = await openPage(page, `unknown/${profile.uuid}`, profile.name);
    console.log(`P-objdetail UI, route with authority: ${JSON.stringify(withAuthority)}`);
    console.log(`P-objdetail UI, route "unknown": ${JSON.stringify(withoutAuthority)}`);

    await persona.become(cleanup, `${run}-role-both`, {
        allowAllResources: false,
        resources: [
            ...(onProfile.resources ?? []),
            { name: 'authorities', actions: [], objects: [{ uuid: profile.authorityUuid, name: String(authority.name), allow: ['detail'], deny: [] }] },
        ],
    });
    const bothApi = await send(persona.api, 'GET', `/api/v1/authorities/${profile.authorityUuid}/raProfiles/${profile.uuid}`);
    const bothReported = actionsByObject(await allowedActions(persona.api, 'raProfiles', [profile.uuid]));
    await signIn(page);
    const control = await openPage(page, `${profile.authorityUuid}/${profile.uuid}`, profile.name);
    console.log(`Control (Detail on profile and authority): GET under authority ${bothApi.status}; allowed-actions ${JSON.stringify(bothReported)}; `
        + `UI ${JSON.stringify(control)}`);

    expect.soft(plain.status, 'P-objdetail: GET /raProfiles/{uuid}').toBe(200);
    expect.soft(underAuthority.status, 'P-objdetail: GET /authorities/{a}/raProfiles/{uuid} (claim: 403)').toBe(403);
    expect.soft(withAuthority.denied, 'P-objdetail, route with authority: the Authority denial is shown (the claim)').toBe(true);
    expect.soft(withAuthority.named, 'P-objdetail, route with authority: the profile name is shown').toBe(false);
    expect.soft(control.denied, 'control: no Authority denial with Detail on the authority').toBe(false);
    expect.soft(control.named, 'control: the profile name is shown').toBe(true);
});
