/**
 * signIn — switches the browser to the persona account or to the administrator (the smoke user): the cookies of the earlier session go first.
 * Both return once the app has landed on a dashboard tab, so the caller's next page.goto is not replaced by the app's own redirect.
 */
import { Page, expect } from '@playwright/test';
import { LoginPage } from '../LoginPage';
import { loginAsSmokeUser } from '../../fixtures/testFixtures';
import { TestEnv } from '../../utils/env';
import { envFor } from '../../utils/epicOwnership';
import { SHELL_VISIBLE_MS } from '../../utils/regression/timeouts';

/**
 * After sign-in the app redirects twice: "" to /dashboard, then /dashboard to /dashboard/certificates (fe-administrator AppRouter).
 * The shell is visible after the first hop, so a page opened at that moment was replaced by the second (nightly 2026-12-17, ilm#367 S13).
 */
async function waitForDashboardLanding(page: Page): Promise<void> {
    await expect(page, 'signed in: the app has landed on a dashboard tab').toHaveURL(/#\/dashboard\/[a-z-]+$/, { timeout: SHELL_VISIBLE_MS });
}

export async function signInAsPersona(page: Page, env: TestEnv): Promise<void> {
    await page.context().clearCookies();
    const login = new LoginPage(page, envFor(env, 'P'));
    await login.goto();
    await login.login();
    await waitForDashboardLanding(page);
}

export async function signInAsAdministrator(page: Page, env: TestEnv): Promise<void> {
    await page.context().clearCookies();
    await loginAsSmokeUser(page, env);
    await waitForDashboardLanding(page);
}
