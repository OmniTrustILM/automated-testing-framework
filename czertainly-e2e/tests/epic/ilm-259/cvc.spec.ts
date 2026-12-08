/**
 * cvc — Epic ilm#259: a second certificate type. An uploaded CVC certificate shows how ILM treats a type that is not X.509.
 * WHY: no authority issues CVC, so the upload is the only way in; its operations, refusals and inspection must follow the type.
 * HOW: upload the CVCA of the product's test material through the API; each test removes its certificate at the end.
 */
import { request as playwrightRequest } from '@playwright/test';
import { expect } from '../../../fixtures/regressionFixtures';
import { getCertificate } from '../../../utils/regression/apiReads';
import { expectRefused } from '../../../utils/regression/errorContract';
import { sendRaw } from '../../../utils/regression/lifecycle/rawAnswers';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { importBody, inspectionBody, ROUTES } from '../../../utils/regression/inventory/importFixtures';
import { send as sendGuarded } from '../../../utils/regression/inventory/searchApi';
import { CVCA_DER } from '../../../utils/cvcFixtures';
import { Cleanup, adminApi } from '../../../utils/epicOwnership';
import { createKeystoreEntity, createKeystoreLocation, L1_PATH, pushCertificate } from '../../../utils/keystoreEntity';
import { loadEnv } from '../../../utils/env';
import { pollUntil } from '../../../utils/regression/wait';
import { test } from '../../../utils/epic259Utils';

const REGRESSION = ['@epic-259', '@regression'];
const uploadedCvc = async (made: { upload(file: Buffer, name: string): Promise<{ status: number; text: string; json?: unknown }> }): Promise<string> => {
    const answer = await made.upload(CVCA_DER, 'cvca.cvc-der');
    expect(answer.status, answer.text.slice(0, 300)).toBe(201);
    return String((answer.json as { uuid: string }).uuid);
};

test.describe('CVC certificates', () => {
    test('S40: an uploaded CVC certificate is stored with its type and exactly validate, renew, rekey', { tag: REGRESSION }, async ({ api, made }) => {
        const uuid = await uploadedCvc(made);
        const detail = await getCertificate(api, uuid);
        expect(detail.certificateType).toBe('CVC');
        expect([...(detail.supportedOperations as string[])].sort()).toEqual(['rekey', 'renew', 'validate']);
    });

    test('S41: X.509-only operations on a CVC certificate are refused with 422 and a clear message', { tag: REGRESSION }, async ({ api, made }) => {
        const uuid = await uploadedCvc(made);

        const chain = await sendRaw(api, 'GET', `/api/v1/certificates/${uuid}/chain`);
        expectRefused(chain, { status: 422, text: 'The operation Validate chain is not supported for certificates of type CVC' });

        const compliance = await sendRaw(api, 'POST', '/api/v2/compliance/certificates', [uuid]);
        expectRefused(compliance, { status: 422, text: 'The operation Check compliance is not supported for certificates of type CVC' });

        const env = loadEnv();
        const grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
        const admin = adminApi(grant, env);
        const cleanup = new Cleanup();
        try {
            const entity = await createKeystoreEntity(admin, cleanup, env, ownCommonName('s41-entity').split('.')[0]);
            const location = await createKeystoreLocation(admin, cleanup, entity, `${entity.name}-location`, L1_PATH);
            const push = await pushCertificate(admin, admin, location, uuid, `${entity.name}-alias`);
            expectRefused({ status: push.status, text: push.text, contentType: 'application/json' }, { status: 422, text: 'The operation Push to location is not supported for certificates of type CVC' });
        } finally {
            await cleanup.run(admin);
            await grant.dispose();
        }
    });

    test('S41: a compliance check on an X.509 and a CVC certificate together succeeds and skips the CVC', { tag: REGRESSION }, async ({ api, made }) => {
        const cvc = await uploadedCvc(made);
        const ra = await made.raProfile('ejbca');
        const issued = await made.issue(ra, { suffix: 's41-x509', sans: { ip: [] } });
        const answer = await sendRaw(api, 'POST', '/api/v2/compliance/certificates', [issued.uuid, cvc]);
        expect(answer.status, answer.text.slice(0, 300)).toBe(204);
        const checked = await pollUntil(() => getCertificate(api, issued.uuid), (detail) => !!detail.complianceStatus && detail.complianceStatus !== 'notChecked', { timeoutMs: 60_000, intervalMs: 3000, tolerateErrors: 0, onTimeout: 'return' });
        expect(checked?.complianceStatus, 'the X.509 certificate was checked').not.toBe('notChecked');
        expect((await getCertificate(api, cvc)).complianceStatus ?? 'notChecked', 'the CVC certificate was skipped').toBe('notChecked');
    });

    test('S43: inspect lists one CVC entry; the first import registers it, the second says it exists and creates nothing', { tag: REGRESSION }, async ({ api, made }) => {
        const inspected = await sendGuarded(api, 'POST', ROUTES.inspect, { data: inspectionBody(CVCA_DER) });
        expect(inspected.status, inspected.text.slice(0, 300)).toBe(200);
        const entries = (inspected.json as { entries: Array<{ certificateType?: string; entryReference: string }> }).entries;
        expect(entries).toHaveLength(1);
        expect(entries[0].certificateType).toBe('CVC');

        const first = await sendGuarded(api, 'POST', ROUTES.import, { data: importBody(CVCA_DER, [entries[0].entryReference]) });
        expect(first.status, first.text.slice(0, 300)).toBe(200);
        const firstResult = (first.json as { results: Array<{ certificateOutcome: string; certificateUuid?: string }> }).results[0];
        if (firstResult.certificateUuid) made.trackUpload(firstResult.certificateUuid);
        expect(firstResult.certificateOutcome).toBe('created');
        expect((await getCertificate(api, firstResult.certificateUuid!)).certificateType).toBe('CVC');

        const second = await sendGuarded(api, 'POST', ROUTES.import, { data: importBody(CVCA_DER, [entries[0].entryReference]) });
        expect(second.status, second.text.slice(0, 300)).toBe(200);
        const secondResult = (second.json as { results: Array<{ certificateOutcome: string; certificateUuid?: string }> }).results[0];
        if (secondResult.certificateUuid && secondResult.certificateUuid !== firstResult.certificateUuid) made.trackUpload(secondResult.certificateUuid);
        expect(secondResult.certificateOutcome, 'the second import creates nothing').not.toBe('created');
        expect(secondResult.certificateUuid ?? firstResult.certificateUuid).toBe(firstResult.certificateUuid);
    });
});
