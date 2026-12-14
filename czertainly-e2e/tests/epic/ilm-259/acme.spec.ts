/**
 * acme — Epic ilm#259: certificates issued over ACME, first order and a second order of the same account (an ACME renewal is a new order), are X.509.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { fingerprintFilter, getCertificate, searchCertificates } from '../../../utils/regression/apiReads';
import { acmeOrderName, orderAndFinalize, startAcmeRun } from '../../../utils/regression/lifecycle/acmeOrders';
import { csrWithSan, firstPem, sha256FingerprintOfPem } from '../../../utils/regression/pkiBuilders';
import { ACME_ORDER_MS } from '../../../utils/regression/timeouts';
import { test } from '../../../utils/epic259Utils';

test.describe('ACME on the certificate types', () => {
    // The reason is the `fixme` annotation: it reaches the report (a fixme body never runs).
    test.fixme('S25: an ACME order and a second order of the same account are issued and stored as X.509', { tag: ['@epic-259', '@regression'], annotation: [{ type: 'fixme', description: 'automated-testing-framework#212: the test creates the shared run RA profile qa-reg-adhoc-ra in its own worker and Epic runs never remove run-ledger objects, so a second night fails on the duplicate' }] }, async ({ api, own }) => {
        test.setTimeout(2 * ACME_ORDER_MS);
        const run = await startAcmeRun(api, own.spec);

        for (const label of ['first', 'renewal']) {
            const name = acmeOrderName(`s25-${label}`);
            const csr = csrWithSan(name, [name]);
            const { done, mine } = await orderAndFinalize(api, run, csr, own.spec, name);
            expect(done?.status, `the ${label} order: ${JSON.stringify(done)}`).toBe('valid');

            const pem = firstPem(await run.client.downloadCertificate(done!.certificate));
            const found = await searchCertificates(api, fingerprintFilter(sha256FingerprintOfPem(pem)));
            expect(found.length, `the ${label} certificate is in the inventory`).toBe(1);
            expect(mine, 'the certificate this order made').toContain(found[0].uuid);
            const detail = await getCertificate(api, found[0].uuid);
            expect(detail.certificateType, `type of the ${label} certificate`).toBe('X.509');
            expect(String(detail.protocolInfo?.protocol ?? ''), `protocol of the ${label} certificate`).toMatch(/acme/i);
        }
    });
});
