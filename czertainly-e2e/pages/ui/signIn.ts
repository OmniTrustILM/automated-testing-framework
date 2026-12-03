/**
 * signIn — switches the browser to the persona account or to the administrator (the smoke user): the cookies of the earlier session go first.
 */
import { Page } from '@playwright/test';
import { LoginPage } from '../LoginPage';
import { loginAsSmokeUser } from '../../fixtures/testFixtures';
import { TestEnv } from '../../utils/env';
import { envFor } from '../../utils/epicOwnership';

export async function signInAsPersona(page: Page, env: TestEnv): Promise<void> {
    await page.context().clearCookies();
    const login = new LoginPage(page, envFor(env, 'P'));
    await login.goto();
    await login.login();
}

export async function signInAsAdministrator(page: Page, env: TestEnv): Promise<void> {
    await page.context().clearCookies();
    await loginAsSmokeUser(page, env);
}
