/**
 * qa-conf-ded-user — a one-off, not for merge: the nightly uses its second identity only when its own run created that
 * ILM user, so a user left behind by another test makes it skip. Removes the ILM user named by REG_RESTRICTED_USERNAME
 * (default below) when it exists, and checks it is gone. The Keycloak account is not touched.
 */
import { test, expect, request as playwrightRequest } from '@playwright/test';
import { loadEnv } from '../../../utils/env';
import { Json, adminApi, send, sendOk } from '../../../utils/epicOwnership';

const USERNAME = (process.env.REG_RESTRICTED_USERNAME || 'qa-ded-user').toLowerCase();

test('remove the nightly second identity left behind', { tag: ['@qa-conf-ded-user'] }, async () => {
    const env = loadEnv();
    const grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    const admin = adminApi(grant, env);
    try {
        const users = (await sendOk(admin, 'GET', '/api/v1/users')).json as Json[];
        const found = users.filter((u) => String(u.username).toLowerCase() === USERNAME);
        console.log(`ILM users named ${USERNAME}: ${JSON.stringify(found.map((u) => ({ uuid: u.uuid, enabled: u.enabled, description: u.description })))}`);
        for (const user of found) {
            const answer = await send(admin, 'DELETE', `/api/v1/users/${user.uuid}`);
            console.log(`DELETE ${user.uuid}: ${answer.status}`);
            expect(answer.status, 'the delete').toBeLessThan(300);
        }
        const after = ((await sendOk(admin, 'GET', '/api/v1/users')).json as Json[]).filter((u) => String(u.username).toLowerCase() === USERNAME);
        console.log(`after: ${after.length} user(s) named ${USERNAME}`);
        expect(after, 'no ILM user of that name is left').toEqual([]);
    } finally {
        await admin.dispose();
        await grant.dispose();
    }
});
