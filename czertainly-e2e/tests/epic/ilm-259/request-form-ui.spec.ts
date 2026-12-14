/**
 * request-form-ui — Epic ilm#259: the Add Certificate form offers the certificate type, and only X.509, read-only.
 * WHY: the form reads the supported types of the RA profile; with one type it preselects it and has no format choice, and the request stays PKCS#10.
 * HOW: open the form on an own EJBCA-NG RA profile, check the Certificate Type field, issue with an external CSR and read the result through the API.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';
import { CertificatePage } from '../../../pages/CertificatePage';
import { getCertificate } from '../../../utils/regression/apiReads';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { csrWithSan } from '../../../utils/regression/pkiBuilders';
import { waitIssued } from '../../../utils/regression/ownCertificates';
import { test } from '../../../utils/epic259Utils';

test.describe('Add Certificate form', () => {
    test.describe.configure({ timeout: 300_000 });

    test('S23: the Certificate Type field shows X.509, read-only, there is no format choice and the issued certificate is X.509 with a PKCS#10 request', { tag: ['@epic-259', '@regression'] }, async ({ env, page, made }) => {
        const ra = await made.raProfile('ejbca');
        const cn = ownCommonName('s23');
        const csr = csrWithSan(cn, [cn]);

        await loginAsSmokeUser(page, env);
        const form = new CertificatePage(page);
        await form.goToList();
        await form.openIssuePage();
        await form.selectRequestTypeIssue();
        await form.selectRaProfile(ra.name);
        await form.selectKeySourceExternal();

        await expect(form.certificateTypeTrigger, 'the Certificate Type field is preselected with X.509').toContainText('X.509');
        await expect(form.certificateTypeTrigger, 'the Certificate Type field is read-only').toBeDisabled();
        await expect(form.main.getByText(/request format/i), 'there is no format choice').toHaveCount(0);
        await expect(form.main.getByText(/\b(pkcs\s?#?10|crmf)\b/i), 'neither request format is offered as a choice').toHaveCount(0);
        await expect(form.main.getByRole('combobox').filter({ hasText: /pkcs|crmf/i }), 'no format selector').toHaveCount(0);

        await form.pasteCsr(csr.pem);
        const uuid = await form.submitIssue({ acceptWarnings: true });
        made.track({ status: 200, uuid, text: '' }, cn, 'S23 certificate issued through the form');
        await waitIssued(made.admin, uuid);

        const detail = await getCertificate(made.admin, uuid);
        expect(detail.certificateType).toBe('X.509');
        expect((detail.certificateRequest as { certificateRequestFormat?: string }).certificateRequestFormat).toBe('pkcs10');
    });
});
