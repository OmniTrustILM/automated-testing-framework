/**
 * signIn — switches the browser to the persona account or to the administrator (the smoke user): the cookies of the earlier session go first.
 * It returns when the app has finished its own redirect to the dashboard: a page opened by URL before that is sent to the dashboard (seen in the traces of failed runs).
 */
import { Page, expect } from '@playwright/test';
import { LoginPage } from '../LoginPage';
import { loginAsSmokeUser } from '../../fixtures/testFixtures';
import { TestEnv } from '../../utils/env';
import { envFor } from '../../utils/epicOwnership';

export async function signInAsPersona(page: Page, env: TestEnv): Promise<void> {
    await page.context().clearCookies();
    const login = new LoginPage(page, envFor(env, 'P'));
    await login.goto();
    await login.login();
    await expectDashboard(page);
}

export async function signInAsAdministrator(page: Page, env: TestEnv): Promise<void> {
    await page.context().clearCookies();
    await loginAsSmokeUser(page, env);
    await expectDashboard(page);
}

const expectDashboard = (page: Page) => expect(page, 'the app has opened the dashboard after the sign-in').toHaveURL(/#\/dashboard/, { timeout: 30_000 });
