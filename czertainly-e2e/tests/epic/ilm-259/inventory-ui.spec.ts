/**
 * inventory-ui — Epic ilm#259: the Type column and the Type filter of the certificate inventory.
 * WHY: the inventory shows what type each certificate has and filters by it; X.509 certificates must show "X.509" and pass the X.509 filter.
 * HOW: upload two X.509 certificates of this test, isolate them by common name, add the Type filter and read the Type cells.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';
import { CertificateListPage } from '../../../pages/CertificateListPage';
import { certificate } from '../../../utils/regression/inventory/importFixtures';
import { PlatformLabels } from '../../../utils/regression/inventory/fieldLabels';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { test } from '../../../utils/epic259Utils';

const TYPE_COLUMN = 'property:CERTIFICATE_TYPE';

test.describe('Type column and filter in the inventory', () => {
    test('S21: the Type column shows X.509 for the test certificates and the Type = X.509 filter lists them', { tag: ['@epic-259', '@regression'] }, async ({ api, env, page, made }) => {
        // bug draft: The certificate inventory filter does not offer the Type field
        test.fail();
        const prefix = ownCommonName('s21').split('.')[0];
        const names = [`${prefix}-a.example.test`, `${prefix}-b.example.test`];
        for (const name of names) {
            const answer = await made.upload(Buffer.from(certificate(name).pem), name);
            expect(answer.status, answer.text.slice(0, 300)).toBe(201);
        }
        const labels = await PlatformLabels.read(api);

        await loginAsSmokeUser(page, env);
        const inventory = new CertificateListPage(page);
        await inventory.goToList();
        await inventory.filterByCommonNamePrefix(prefix, labels);
        await expect.poll(() => inventory.commonNames(), { message: 'the two certificates of this test are listed' }).toEqual(expect.arrayContaining(names));
        expect(await inventory.cellTexts(TYPE_COLUMN), 'the Type column').toEqual(['X.509', 'X.509']);

        await inventory.addFilter({ source: labels.source('property'), field: 'Type', condition: labels.condition('EQUALS'), value: 'X.509' });
        await expect.poll(() => inventory.commonNames(), { message: 'the filter keeps the X.509 certificates of this test' }).toEqual(expect.arrayContaining(names));
        expect(await inventory.cellTexts(TYPE_COLUMN), 'every row is X.509').toEqual(['X.509', 'X.509']);
    });
});
