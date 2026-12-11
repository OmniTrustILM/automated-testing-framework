/**
 * acme — Epic ilm#259: certificates issued over ACME, first order and a second order of the same account (an ACME renewal is a new order), are X.509.
 * WHY: ACME issuance goes through the certificate type handlers; the protocol must keep working and the stored certificates must carry the type.
 * HOW: an RFC 8555 client orders two pre-authorized names on an own RA profile, finalizes each with its own CSR; the inventory detail is read by fingerprint.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { apiJson, searchCertificates } from '../../../utils/regression/apiReads';
import { acmeOrderName, orderAndFinalize, startAcmeRun } from '../../../utils/regression/lifecycle/acmeOrders';
import { csrWithSan, firstPem, sha256FingerprintOfPem } from '../../../utils/regression/pkiBuilders';
import { ACME_ORDER_MS } from '../../../utils/regression/timeouts';
import { test } from '../../../utils/epic259Utils';

test.describe('ACME on the certificate types', () => {
    test('S25: an ACME order and a second order of the same account are issued and stored as X.509', { tag: ['@epic-259', '@regression'] }, async ({ api, own }) => {
        test.setTimeout(2 * ACME_ORDER_MS);
        const run = await startAcmeRun(api, own.spec);

        for (const label of ['first', 'renewal']) {
            const name = acmeOrderName(`s25-${label}`);
            const csr = csrWithSan(name, [name]);
            const { done, mine } = await orderAndFinalize(api, run, csr, own.spec, name);
            expect(done?.status, `the ${label} order: ${JSON.stringify(done)}`).toBe('valid');

            const pem = firstPem(await run.client.downloadCertificate(done!.certificate));
            const found = await searchCertificates(api, [{ fieldSource: 'property', fieldIdentifier: 'FINGERPRINT', condition: 'EQUALS', value: sha256FingerprintOfPem(pem) }]);
            expect(found.length, `the ${label} certificate is in the inventory`).toBe(1);
            expect(mine, 'the certificate this order made').toContain(found[0].uuid);
            const detail = await apiJson<Record<string, any>>(api, 'GET', `/api/v1/certificates/${found[0].uuid}`);
            expect(detail.certificateType, `type of the ${label} certificate`).toBe('X.509');
            expect(String(detail.protocolInfo?.protocol ?? ''), `protocol of the ${label} certificate`).toMatch(/acme/i);
        }
    });
});
