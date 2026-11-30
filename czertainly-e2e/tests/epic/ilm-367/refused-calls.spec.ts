/**
 * refused-calls — Epic ilm#367: a call made directly to the API, behind a control the page disables, is refused for a read-only user.
 * WHY: the page hides what a user cannot do, but only the server enforces it.
 * HOW: the restricted account takes a read-only role; the administrator's object is called with a changing request and read back unchanged.
 */

import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, Json, adminApi, issueThroughRaProfile, send, sendOk } from '../../../utils/epicOwnership';
import { readSmokeState } from '../../../utils/smokeState';
import { Persona } from '../../../utils/epicVisibility';

const REGRESSION = ['@epic-367', '@regression'];

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
const cleanup = new Cleanup();
const run = uniqueName('e367').toLowerCase();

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

test.describe('read-only user, direct calls', () => {
    test('S11: a direct API call behind a disabled control is refused', { tag: REGRESSION }, async () => {
        test.setTimeout(240_000);
        // bug draft: Revoke without the revoke permission is accepted with 204 and refused only afterwards
        test.fail();
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const raProfile = { authorityUuid: state.authorityUuid, raProfileUuid: state.raProfileUuid };
        const certificateUuid = await issueThroughRaProfile(admin, admin, cleanup, raProfile, `${run}-s11.example.com`);
        await persona.become(cleanup, `${run}-s11-role`, {
            allowAllResources: false,
            resources: [
                { name: 'certificates', actions: ['list', 'detail'] },
                { name: 'raProfiles', actions: ['list', 'detail', 'members'] },
                { name: 'authorities', actions: ['list', 'detail'] },
            ],
        });

        const stateOf = async () => ((await sendOk(admin, 'GET', `/api/v1/certificates/${certificateUuid}`)).json as Json).state;
        expect(await stateOf(), 'the certificate is issued').toBe('issued');
        const revoke = await send(
            persona.api, 'POST',
            `/api/v2/operations/authorities/${raProfile.authorityUuid}/raProfiles/${raProfile.raProfileUuid}/certificates/${certificateUuid}/revoke`,
            { reason: 'unspecified', attributes: [] },
        );
        expect(revoke.status, `revoke a certificate: ${revoke.text}`).toBe(403);
        const settled = await expect.poll(stateOf, { timeout: 30_000 }).not.toBe('issued').then(() => true, () => false);
        expect(settled, `the certificate does not leave the issued state (now ${await stateOf()})`).toBe(false);
    });
});
