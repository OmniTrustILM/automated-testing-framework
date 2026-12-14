/**
 * inventory-ui — Epic ilm#259: the Type column and the Type filter of the certificate inventory.
 * WHY: the inventory shows what type each certificate has and filters by it; X.509 certificates must show "X.509" and pass the X.509 filter.
 * HOW: upload two X.509 certificates of this test, isolate them by common name, add the Type filter and read the Type cells.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';
import { CertificateListPage } from '../../../pages/CertificateListPage';
import { InventoryViewTabs } from '../../../pages/InventoryViewTabs';
import { certificate } from '../../../utils/regression/inventory/importFixtures';
import { PlatformLabels } from '../../../utils/regression/inventory/fieldLabels';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { recordCleanupFailure } from '../../../utils/cleanupLedger';
import { send } from '../../../utils/epicOwnership';
import { test } from '../../../utils/epic259Utils';

const TYPE_COLUMN = 'property:CERTIFICATE_TYPE';

test.describe('Type column and filter in the inventory', () => {
    test('S21: the Type column shows X.509 for the test certificates and the Type = X.509 filter lists them', { tag: ['@epic-259', '@regression'] }, async ({ api, env, page, made }) => {
        const prefix = ownCommonName('s21').split('.')[0];
        const names = [`${prefix}-a.example.test`, `${prefix}-b.example.test`];
        for (const name of names) await made.uploadCreated(Buffer.from(certificate(name).pem), name);
        const labels = await PlatformLabels.read(api);

        await loginAsSmokeUser(page, env);
        const inventory = new CertificateListPage(page);
        await inventory.goToList();
        await inventory.filterByCommonNamePrefix(prefix, labels);
        await expect.poll(() => inventory.commonNames(), { message: 'the two certificates of this test are listed' }).toEqual(expect.arrayContaining(names));
        expect(await inventory.cellTexts(TYPE_COLUMN), 'the Type column').toEqual(['X.509', 'X.509']);

        const typeFilter = (value: string) => ({ source: labels.source('property'), field: 'Type', condition: labels.condition('EQUALS'), value });
        await inventory.addFilter(typeFilter('CVC'));
        await expect.poll(() => inventory.commonNames(), { message: 'the Type = CVC filter removes the X.509 certificates of this test' }).toEqual([]);
        const cvcBadge = (await inventory.filterBadgeTexts()).find((text) => /Type.*CVC/.test(text));
        expect(cvcBadge, 'the Type = CVC badge').toBeDefined();
        await inventory.removeFilterBadge(cvcBadge!);
        await inventory.addFilter(typeFilter('X.509'));
        await expect.poll(() => inventory.commonNames(), { message: 'the filter keeps the X.509 certificates of this test' }).toEqual(expect.arrayContaining(names));
        expect(await inventory.cellTexts(TYPE_COLUMN), 'every row is X.509').toEqual(['X.509', 'X.509']);
    });

    test('S21: a saved view keeps the moved Type column, the Type filter and the sort after a reload', { tag: ['@epic-259', '@regression'] }, async ({ api, env, page, made }) => {
        const prefix = ownCommonName('s21v').split('.')[0];
        const viewName = `${prefix}-view`;
        const names = [`${prefix}-a.example.test`, `${prefix}-b.example.test`];
        for (const name of names) await made.uploadCreated(Buffer.from(certificate(name).pem), name);
        const labels = await PlatformLabels.read(api);

        try {
            await loginAsSmokeUser(page, env);
            const inventory = new CertificateListPage(page);
            const views = new InventoryViewTabs(page);
            await inventory.goToList();
            await views.createView(viewName);
            await inventory.filterByCommonNamePrefix(prefix, labels);
            await inventory.addFilter({ source: labels.source('property'), field: 'Type', condition: labels.condition('EQUALS'), value: 'X.509' });
            await inventory.sortBy(TYPE_COLUMN);
            await inventory.assertSortedBy(TYPE_COLUMN, 'asc');
            const before = await inventory.visibleColumns();
            const moveTo = before.at(-1) === TYPE_COLUMN ? 'start' : 'end';
            await inventory.moveColumn(TYPE_COLUMN, moveTo);
            const moved = [...before.filter((id) => id !== TYPE_COLUMN)];
            if (moveTo === 'start') moved.unshift(TYPE_COLUMN); else moved.push(TYPE_COLUMN);
            await inventory.assertColumns(moved);
            await views.saveChanges(viewName);

            await page.reload();
            await inventory.waitForTableLoaded();
            await views.openView(viewName);
            await expect(views.unsavedNote, 'the reopened view has no unsaved changes').toHaveCount(0);
            const badges = (await inventory.filterBadgeTexts()).join(' | ');
            expect(badges, 'the saved Type filter').toMatch(/Type.*X\.509/);
            await inventory.assertSortedBy(TYPE_COLUMN, 'asc');
            await expect.poll(() => inventory.commonNames(), { message: 'the saved view lists the certificates of this test' }).toEqual(expect.arrayContaining(names));
            await inventory.assertColumns(moved);
            expect(await inventory.cellTexts(TYPE_COLUMN), 'the Type column is in the saved view').toEqual(['X.509', 'X.509']);
        } finally {
            const listed = await send(made.admin, 'GET', '/api/v1/listViews?resource=certificates');
            if (listed.status < 200 || listed.status >= 300 || !Array.isArray(listed.json)) {
                recordCleanupFailure({ resource: 'listView', name: viewName, status: listed.status, message: `the saved views could not be listed: ${listed.text.slice(0, 300)}` });
            } else {
                for (const view of (listed.json as Array<{ uuid: string; name: string }>).filter((v) => v.name === viewName)) {
                    const removed = await send(made.admin, 'DELETE', `/api/v1/listViews/${view.uuid}`);
                    if ((removed.status < 200 || removed.status >= 300) && removed.status !== 404) recordCleanupFailure({ resource: 'listView', uuid: view.uuid, name: viewName, status: removed.status, message: removed.text.slice(0, 300) });
                }
            }
        }
    });
});
