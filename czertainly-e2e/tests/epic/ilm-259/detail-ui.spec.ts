/**
 * detail-ui — Epic ilm#259: the detail page of an issued X.509 certificate offers its actions.
 * WHY: the page decides its buttons from the certificate's supported operations; X.509 declares the full set, so nothing may disappear.
 * HOW: issue a certificate on EJBCA-NG, open its detail page and check the buttons.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';
import { CertificateDetailPage } from '../../../pages/CertificateDetailPage';
import { getCertificate } from '../../../utils/regression/apiReads';
import { test } from '../../../utils/epic259Utils';

test.describe('Certificate detail page', () => {
    test.describe.configure({ timeout: 240_000 });

    test('S24: the detail page of an issued X.509 certificate offers revoke, renew, rekey, check compliance, validate and push', { tag: ['@epic-259', '@regression'] }, async ({ env, page, made }) => {
        const ra = await made.raProfile('ejbca');
        const issued = await made.issue(ra, { suffix: 's24', sans: { ip: [] } });

        await loginAsSmokeUser(page, env);
        const detail = new CertificateDetailPage(page);
        await detail.goToDetail(issued.uuid);
        await expect(detail.certificateProperties, 'the properties table is shown').toBeVisible();
        for (const [name, button] of [['Revoke', detail.revokeButton], ['Renew', detail.renewButton], ['Rekey', detail.rekeyButton], ['Check compliance', detail.checkComplianceButton]] as const) {
            await expect(button, `${name} is offered and enabled`).toBeEnabled();
        }
        await detail.openTab('Validation');
        await expect(detail.main.getByRole('heading', { name: 'Validation Status' }).or(detail.main.getByText('Validation Status')).first(), 'Validate is offered: the Validation Status widget is shown').toBeVisible();
        await detail.openTab('Locations');
        // The page leaves the button out when the type lacks the operation; whether it is enabled depends on the account's grants on locations, not on the type.
        await expect(detail.addLocationButton, 'Push to location is offered').toBeVisible();
    });

    test('S22: one properties table holds the common and the X.509 rows with the values of the API', { tag: ['@epic-259', '@regression'] }, async ({ env, page, made }) => {
        const ra = await made.raProfile('ejbca');
        const issued = await made.issue(ra, { suffix: 's22', sans: { ip: [] } });
        const api = await getCertificate(made.admin, issued.uuid);

        await loginAsSmokeUser(page, env);
        const detail = new CertificateDetailPage(page);
        await detail.goToDetail(issued.uuid);
        await expect(detail.certificateProperties, 'the properties table is shown').toBeVisible();
        const valueOf = (id: string) => detail.certificateProperties.locator(`tr[data-id="${id}"] td`).nth(1);
        const shown: Record<string, unknown> = {
            commonName: api.commonName, issuerDN: api.issuerDn, subjectDN: api.subjectDn, publicKeyAlgorithm: api.publicKeyAlgorithm,
            signatureAlgorithm: api.signatureAlgorithm, fingerprint: api.fingerprint, keySize: api.keySize,
        };
        for (const [id, value] of Object.entries(shown)) {
            await expect(valueOf(id), `row ${id}`).toContainText(String(value));
        }
        for (const id of ['serialNumber', 'key', 'certState', 'validationStatus', 'complianceStatus', 'keyUsage', 'subjectType', 'asn1structure']) {
            await expect(detail.certificateProperties.locator(`tr[data-id="${id}"]`), `row ${id} is in the same table`).toBeVisible();
        }
    });
});
