/**
 * sweep — one-off removal of the certificates a cleanup left behind after a gateway error (prefix e367-); removed from the branch after its run.
 */

import { test, expect, request as playwrightRequest } from '@playwright/test';
import { loadEnv } from '../../../utils/env';
import { adminApi, send, sendOk, Json } from '../../../utils/epicOwnership';

test('sweep: certificates with the prefix e367- are removed', { tag: ['@epic-367', '@sweep-e367'] }, async () => {
    test.setTimeout(240_000);
    const grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    const admin = adminApi(grant, loadEnv());
    try {
        const profiles = ((await sendOk(admin, 'POST', '/api/v1/signingProfiles/list', { itemsPerPage: 1000, pageNumber: 1, filters: [] })).json as Json).items as Json[];
        for (const profile of profiles.filter((p) => String(p.name).startsWith('e367-'))) {
            const answer = await send(admin, 'DELETE', `/api/v1/signingProfiles/${profile.uuid}`);
            console.log(`delete signing profile ${profile.name}: ${answer.status} ${answer.status >= 300 ? answer.text.slice(0, 300) : ''}`);
        }
        for (let round = 1; round <= 3; round++) {
            const body = (await sendOk(admin, 'POST', '/api/v1/certificates', {
                itemsPerPage: 100, pageNumber: 1, includeArchived: true,
                filters: [{ fieldSource: 'property', fieldIdentifier: 'COMMON_NAME', condition: 'STARTS_WITH', value: 'e367-' }],
            })).json as Json;
            const rows = (body.certificates ?? []) as Json[];
            console.log(`sweep round ${round}: ${rows.length} certificate(s): ${rows.map((r) => `${r.commonName}`).join(', ')}`);
            if (!rows.length) return;
            for (const row of rows) {
                const answer = await send(admin, 'DELETE', `/api/v1/certificates/${row.uuid}`);
                console.log(`delete ${row.commonName}: ${answer.status} ${answer.status >= 300 ? answer.text.slice(0, 400) : ''}`);
            }
        }
        const left = (await sendOk(admin, 'POST', '/api/v1/certificates', {
            itemsPerPage: 100, pageNumber: 1, includeArchived: true,
            filters: [{ fieldSource: 'property', fieldIdentifier: 'COMMON_NAME', condition: 'STARTS_WITH', value: 'e367-' }],
        })).json as Json;
        expect(left.certificates ?? []).toHaveLength(0);
    } finally {
        await admin.dispose();
        await grant.dispose();
    }
});
