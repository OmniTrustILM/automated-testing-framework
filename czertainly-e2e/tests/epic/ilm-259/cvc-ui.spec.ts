/**
 * cvc-ui — Epic ilm#259: the detail page of an uploaded CVC certificate.
 * WHY: the page shows what the certificate's type supports; a CVC certificate has no SAN, no ASN.1 structure and none of the X.509-only actions.
 * HOW: upload the CVCA of the product's test material through the API, open its detail page and check the rows, the widget and the actions.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';
import { CertificateDetailPage } from '../../../pages/CertificateDetailPage';
import { widgetTitled } from '../../../pages/ui/widget';
import { CVCA_DER } from '../../../utils/cvcFixtures';
import { certificate } from '../../../utils/regression/inventory/importFixtures';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { test } from '../../../utils/epic259Utils';

test.describe('CVC certificate detail page', () => {
    test.describe.configure({ timeout: 240_000 });

    test('S42: the CVC detail opens with the shared properties and offers Download and no X.509-only action', { tag: ['@epic-259', '@exclusive'] }, async ({ env, page, made }) => {
        const answer = await made.upload(CVCA_DER, 'cvca.cvc-der');
        expect(answer.status, answer.text.slice(0, 300)).toBe(201);
        const uuid = String((answer.json as { uuid: string }).uuid);

        const x509 = await made.upload(Buffer.from(certificate(`${ownCommonName('s42').split('.')[0]}.example.test`).pem), 's42-x509');
        expect(x509.status, x509.text.slice(0, 300)).toBe(201);

        await loginAsSmokeUser(page, env);
        const detail = new CertificateDetailPage(page);
        await detail.goToDetail(String((x509.json as { uuid: string }).uuid));
        await expect(detail.certificateProperties, 'control: the X.509 detail loaded').toBeVisible();
        await detail.header.openMenu();
        await expect(detail.revokeButton, 'control: the X.509 detail offers Revoke').toHaveCount(1);
        await expect(detail.checkComplianceButton, 'control: the X.509 detail offers Check compliance').toHaveCount(1);
        await detail.header.closeMenu();

        await detail.goToDetail(uuid);
        await expect(detail.certificateProperties, 'the shared properties are shown').toBeVisible();
        await expect(page.getByRole('alert'), 'the page opened without an error').toHaveCount(0);
        for (const row of [/^State Issued/, /^Fingerprint [0-9a-f]{64}/, /^Public Key Algorithm /]) {
            await expect(detail.certificateProperties.getByRole('row', { name: row }), `shared row ${row}`).toBeVisible();
        }
        await expect(widgetTitled(detail.main, 'Subject Alternative Names'), 'no SAN widget').toHaveCount(0);
        await expect(detail.certificateProperties.locator('tr[data-id="asn1structure"]'), 'no ASN.1 row').toHaveCount(0);

        await detail.header.openMenu();
        try {
            for (const [name, button] of [
                ['Revoke', detail.revokeButton],
                ['Copy', page.getByRole('button', { name: /^Copy/ })],
            ] as const) {
                await expect(button, `${name} is not offered`).toHaveCount(0);
            }
            await expect(page.getByRole('button', { name: 'Download' }).first(), 'Download is offered').toBeVisible();
        } finally {
            await detail.header.closeMenu();
        }

        await detail.openTab('Locations');
        await expect(detail.locationsWidget, 'the locations widget is shown').toBeVisible();
        await expect(detail.addLocationButton, 'Push to location is not offered').toHaveCount(0);
    });

    test('S42: the CVC detail does not offer Check compliance', { tag: ['@epic-259', '@exclusive'] }, async ({ env, page, made }) => {
        // bug draft: the CVC detail page offers Check compliance
        test.fail();
        const answer = await made.upload(CVCA_DER, 'cvca.cvc-der');
        expect(answer.status, answer.text.slice(0, 300)).toBe(201);
        await loginAsSmokeUser(page, env);
        const detail = new CertificateDetailPage(page);
        await detail.goToDetail(String((answer.json as { uuid: string }).uuid));
        await expect(detail.certificateProperties, 'the shared properties are shown').toBeVisible();
        await detail.header.openMenu();
        try {
            await expect(detail.checkComplianceButton, 'Check compliance is not offered').toHaveCount(0);
        } finally {
            await detail.header.closeMenu();
        }
    });
});
