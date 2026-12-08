/**
 * token-keys — Epic ilm#259: issue, renew and rekey with a request that ILM builds from a key on a token.
 * WHY: without an external CSR the platform builds the request itself and signs it with the token's key; the certificate type must not change that.
 * HOW: two keys on a software token profile of this test; issue with the first key, renew without a key, rekey with the second; read the key each certificate is linked to.
 */
import { request as playwrightRequest } from '@playwright/test';
import { expect } from '../../../fixtures/regressionFixtures';
import { getCertificate } from '../../../utils/regression/apiReads';
import { opsBase } from '../../../utils/regression/lifecycle/certificateLabels';
import { sendRaw } from '../../../utils/regression/lifecycle/rawAnswers';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { waitIssued } from '../../../utils/regression/ownCertificates';
import { signingOperationAttributes } from '../../../utils/timestamping/provision/attributes';
import { Cleanup, adminApi, send, sendOk } from '../../../utils/epicOwnership';
import { createKey } from '../../../utils/epicVisibility';
import { loadEnv } from '../../../utils/env';
import { test } from '../../../utils/epic259Utils';

interface Json { [key: string]: any }

test.describe('Requests built from a token key', () => {
    test.describe.configure({ timeout: 360_000 });

    test('S37: issue with the first key, renew without a key and rekey with the second are X.509 and carry the expected keys', { tag: ['@epic-259', '@regression'] }, async ({ api, made }) => {
        const ra = await made.raProfile('ejbca');
        const env = loadEnv();
        const grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
        const admin = adminApi(grant, env);
        const cleanup = new Cleanup();
        const issued: string[] = [];
        try {
            const name = ownCommonName('s37').split('.')[0];
            const first = await createKey(admin, cleanup, `${name}-k1`);
            const second = await createKey(admin, cleanup, `${name}-k2`, { tokenProfileUuid: first.tokenProfileUuid });
            const signing = async (keyUuid: string): Promise<Json[]> => {
                const key = (await sendOk(admin, 'GET', `/api/v1/keys/${keyUuid}`)).json as Json;
                const privateItem = (key.items as Json[]).find((item) => String(item.type).toLowerCase().includes('private'));
                const definitions = (await sendOk(admin, 'GET', `/api/v1/operations/tokens/${key.tokenInstanceUuid}/tokenProfiles/${first.tokenProfileUuid}/keys/${keyUuid}/items/${privateItem!.uuid}/sign/attributes`)).json as Json[];
                return signingOperationAttributes(definitions as any, 'PKCS1-v1_5', 'SHA-256');
            };
            const csrDefinitions = (await sendOk(admin, 'GET', '/api/v1/certificates/csr/attributes')).json as Json[];
            const commonName = csrDefinitions.find((d) => d.name === 'commonName' && d.contentType === 'string');
            const cn = ownCommonName('s37');
            const track = (uuid: string): string => { issued.push(uuid); made.track('certificate', uuid); return uuid; };

            const issue = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates`, {
                format: 'pkcs10',
                attributes: [],
                csrAttributes: [{ name: 'commonName', uuid: commonName?.uuid, version: 'v3', contentType: 'string', content: [{ data: cn, contentType: 'string' }] }],
                signatureAttributes: await signing(first.uuid),
                keyUuid: first.uuid,
                tokenProfileUuid: first.tokenProfileUuid,
                customAttributes: [],
            });
            expect(issue.status, issue.text.slice(0, 300)).toBe(200);
            const issuedUuid = track(String((issue.json as Json).uuid));
            await waitIssued(api, issuedUuid);

            const renew = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates/${issuedUuid}/renew`, { attributes: [] });
            expect(renew.status, renew.text.slice(0, 300)).toBe(200);
            const renewedUuid = track(String((renew.json as Json).uuid));
            await waitIssued(api, renewedUuid);

            const rekey = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates/${issuedUuid}/rekey`, {
                attributes: [],
                signatureAttributes: await signing(second.uuid),
                keyUuid: second.uuid,
                tokenProfileUuid: first.tokenProfileUuid,
            });
            expect(rekey.status, rekey.text.slice(0, 300)).toBe(200);
            const rekeyedUuid = track(String((rekey.json as Json).uuid));
            await waitIssued(api, rekeyedUuid);

            for (const [what, uuid, key] of [['issued', issuedUuid, first.uuid], ['renewed', renewedUuid, first.uuid], ['rekeyed', rekeyedUuid, second.uuid]] as const) {
                const detail = await getCertificate(api, uuid);
                expect(detail.certificateType, `${what} certificate type`).toBe('X.509');
                expect((detail.key as Json | undefined)?.uuid, `${what} certificate is linked to the expected key`).toBe(key);
            }
        } finally {
            for (const uuid of issued) await send(admin, 'DELETE', `/api/v1/certificates/${uuid}`);
            await cleanup.run(admin);
            await grant.dispose();
        }
    });
});
