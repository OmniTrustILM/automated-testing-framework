import { test as base, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../utils/env';
import { Cleanup, adminApi } from '../utils/epicOwnership';
import { Persona } from '../utils/epicVisibility';

/**
 * personaFixtures — `test` for the specs that give the personas' shared account a role per test.
 * Every worker opens the account once; after each test the account gets its own roles back first, then the test's objects are removed.
 * `env`, `grant` (a plain request context), `admin`, `persona` and `cleanup` are live bindings, set before the first test of the worker and replaced (`cleanup`) for each test.
 * The account is one for the whole environment: tag every test that uses it `@exclusive`.
 */
export let env: TestEnv;
export let grant: APIRequestContext;
export let admin: APIRequestContext;
export let persona: Persona;
export let cleanup: Cleanup;

const SETUP_TIMEOUT_MS = 90_000;
const TEARDOWN_MARGIN_MS = 300_000;

export const test = base.extend<{ testCleanup: void }, { personaAccount: void }>({
    personaAccount: [async ({}, use) => {
        env = loadEnv();
        grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true, baseURL: env.baseUrl });
        admin = adminApi(grant, env);
        try {
            persona = await Persona.open(admin, grant, env);
            await use();
        } finally {
            try {
                await persona?.dispose();
            } finally {
                await admin.dispose();
                await grant.dispose();
            }
        }
    }, { scope: 'worker', auto: true, timeout: SETUP_TIMEOUT_MS + TEARDOWN_MARGIN_MS }],

    testCleanup: [async ({}, use, testInfo) => {
        cleanup = new Cleanup();
        await use();
        testInfo.setTimeout(testInfo.timeout + TEARDOWN_MARGIN_MS);
        try {
            await persona.restore();
        } finally {
            await cleanup.run(admin);
        }
    }, { auto: true }],
});

export { expect } from '@playwright/test';
