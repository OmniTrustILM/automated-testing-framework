/**
 * cvc — Epic ilm#259: a second certificate type. An uploaded CVC certificate shows how ILM treats a type that is not X.509.
 * WHY: no authority issues CVC, so the upload is the only way in; its operations, refusals and inspection must follow the type.
 * HOW: upload the CVCA of the product's test material through the API; each test removes its certificate at the end.
 * The uploaded certificate has no run-prefixed name, so its reads go through the administrator's context, not the run guard.
 */
import { request as playwrightRequest } from '@playwright/test';
import { expect } from '../../../fixtures/regressionFixtures';
import { getCertificate } from '../../../utils/regression/apiReads';
import { expectRefused } from '../../../utils/regression/errorContract';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { importBody, inspectionBody, ROUTES } from '../../../utils/regression/inventory/importFixtures';
import { send as sendGuarded } from '../../../utils/regression/inventory/searchApi';
import { CVCA_DER } from '../../../utils/cvcFixtures';
import { Cleanup, adminApi, send } from '../../../utils/epicOwnership';
import { createKeystoreEntity, createKeystoreLocation, L1_PATH, pushCertificate } from '../../../utils/keystoreEntity';
import { loadEnv } from '../../../utils/env';
import { associateOwnComplianceProfile, createOwnComplianceProfile, patchOwnComplianceRule } from '../../../utils/regression/platform/complianceProfiles';
import { Made, keyLengthRule, test } from '../../../utils/epic259Utils';

// All CVC tests upload the same file, and the product stores one certificate per fingerprint: they must not run in parallel (@exclusive: own execution, one worker).
const REGRESSION = ['@epic-259', '@regression', '@exclusive'];
const uploadedCvc = async (made: Made): Promise<string> => {
    const answer = await made.upload(CVCA_DER, 'cvca.cvc-der');
    expect(answer.status, answer.text.slice(0, 300)).toBe(201);
    return String((answer.json as { uuid: string }).uuid);
};

test.describe('CVC certificates', () => {
    test.describe.configure({ timeout: 240_000 });

    test('S40: an uploaded CVC certificate is stored with its type and exactly validate, renew, rekey', { tag: REGRESSION }, async ({ made }) => {
        // bug draft: The operations of a CVC certificate include validateChain
        test.fail();
        const detail = await getCertificate(made.admin, await uploadedCvc(made));
        expect(detail.certificateType).toBe('CVC');
        expect([...(detail.supportedOperations as string[])].sort()).toEqual(['rekey', 'renew', 'validate']);
    });

    test('S41: the chain of a CVC certificate is refused with 422 "Validate chain is not supported"', { tag: REGRESSION }, async ({ made }) => {
        // bug draft: The chain of a CVC certificate is served although the scenario says it is refused
        test.fail();
        const uuid = await uploadedCvc(made);
        const chain = await send(made.admin, 'GET', `/api/v1/certificates/${uuid}/chain`);
        expectRefused(chain, { status: 422, text: 'The operation Validate chain is not supported for certificates of type CVC' });
    });

    test('S41: a compliance check and a push to a location of a CVC certificate are refused with 422', { tag: REGRESSION }, async ({ made }) => {
        const uuid = await uploadedCvc(made);
        const compliance = await send(made.admin, 'POST', '/api/v2/compliance/certificates', [uuid]);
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

    test('S41: a compliance check on an X.509 and a CVC certificate together is accepted and leaves the CVC unchecked', { tag: REGRESSION }, async ({ api, own, made }) => {
        const cvc = await uploadedCvc(made);
        const ra = await made.raProfile('ejbca');
        const issued = await made.issue(ra, { suffix: 's41-x509', sans: { ip: [] } });
        const rule = await keyLengthRule(api, 2048);
        test.skip(!rule, 'no connected x509 compliance provider with the key length rule');
        const profile = await createOwnComplianceProfile(api, own.spec, 's41');
        expect((await associateOwnComplianceProfile(api, profile, 'raProfiles', ra)).status(), 'the compliance profile is associated with the RA profile').toBeLessThan(300);
        expect((await patchOwnComplianceRule(api, profile, rule!.ref, rule!.attributes)).status(), 'the rule key length equals 2048 is added').toBeLessThan(300);
        const answer = await send(made.admin, 'POST', '/api/v2/compliance/certificates', [issued.uuid, cvc]);
        expect(answer.status, answer.text.slice(0, 300)).toBe(204);
        await expect.poll(async () => String((await getCertificate(api, issued.uuid)).complianceStatus).toLowerCase(), { timeout: 15_000, message: 'the X.509 certificate was checked' }).toBe('nok');
        expect((await getCertificate(made.admin, cvc)).complianceStatus ?? 'not_checked', 'the CVC certificate was skipped').toBe('not_checked');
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
        expect((await getCertificate(made.admin, firstResult.certificateUuid!)).certificateType).toBe('CVC');

        const second = await sendGuarded(api, 'POST', ROUTES.import, { data: importBody(CVCA_DER, [entries[0].entryReference]) });
        expect(second.status, second.text.slice(0, 300)).toBe(200);
        const secondResult = (second.json as { results: Array<{ certificateOutcome: string; certificateUuid?: string }> }).results[0];
        if (secondResult.certificateUuid && secondResult.certificateUuid !== firstResult.certificateUuid) made.trackUpload(secondResult.certificateUuid);
        expect(secondResult.certificateOutcome, 'the second import answers that it already exists').toBe('existing');
        expect(secondResult.certificateUuid, 'the second import points at the first certificate').toBe(firstResult.certificateUuid);
    });
});
