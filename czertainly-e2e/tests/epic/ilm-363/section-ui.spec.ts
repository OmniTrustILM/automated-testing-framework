/**
 * section-ui — Epic ilm#363: Settings > Trusted Certificates and the certificate detail, as the administrator uses them.
 * WHY: the section is where trust is managed: the picker must offer only what can be trusted, refusals must be shown next to the certificate, and the
 * self-hosted deployment's platform trust must be visibly read-only.
 * HOW: the administrator uploads certificates generated for the test (through the API), works in the section filtered to the test's subject prefix,
 * and reads the result back through the API.
 */
import type { Page } from '@playwright/test';
import { loginAsSmokeUser } from '../../../fixtures/testFixtures';
import { sendOk } from '../../../utils/epicOwnership';
import { createRaProfileOfSetup } from '../../../utils/epicVisibility';
import { PlatformLabels } from '../../../utils/regression/inventory/fieldLabels';
import { CertificateDetailPage } from '../../../pages/CertificateDetailPage';
import { TrustedCertificatesPage, trustRow } from '../../../pages/TrustedCertificatesPage';
import { assertToast } from '../../../pages/ui/toast';
import {
    DAY, EPIC_ONLY, archive, deleteRefusal, expect, inventoryByFingerprint, listTrusted, ownRows, pki, platform, property, sortedPurposes, test, trust, trustOf, validationSettings,
    type Kit,
} from '../../../utils/epic363Utils';

test.describe.configure({ timeout: 300_000 });

async function openSection(page: Page, kit: Kit): Promise<{ section: TrustedCertificatesPage; labels: PlatformLabels }> {
    const labels = await PlatformLabels.read(kit.admin);
    await loginAsSmokeUser(page, kit.env);
    const section = new TrustedCertificatesPage(page);
    await section.open();
    return { section, labels };
}

test.describe('Add', () => {
    test('#3 #21 QA-S16: the picker offers untrusted CA and self-signed certificates only; an expired CA in the same add is refused with its reason, and a row opens its certificate', { tag: EPIC_ONLY }, async ({ kit, page }) => {
        const now = Date.now();
        const root = pki(kit.name('root'), { ca: true });
        const uuids = {
            root: await kit.upload(root),
            selfSigned: await kit.upload(pki(kit.name('selfsigned'))),
            leaf: await kit.upload(pki(kit.name('leaf'), { issuer: root })),
            trusted: await kit.upload(pki(kit.name('trusted'), { ca: true })),
            archived: await kit.upload(pki(kit.name('archived'), { ca: true })),
            expired: await kit.upload(pki(kit.name('expired'), { ca: true, notBefore: new Date(now - 30 * DAY), notAfter: new Date(now - DAY) })),
        };
        await trust(kit.admin, [uuids.trusted]);
        await archive(kit.admin, uuids.archived);

        const { section, labels } = await openSection(page, kit);
        await section.openAdd();
        await section.searchCandidates(kit.prefix);
        await expect(section.candidate(uuids.root), 'the untrusted root CA is offered').toBeVisible();
        const offered = await section.candidateUuids();
        expect(offered, 'the self-signed certificate is offered').toContain(uuids.selfSigned);
        for (const key of ['leaf', 'trusted', 'archived'] as const) expect(offered, `the ${key} certificate is not offered`).not.toContain(uuids[key]);

        await section.candidate(uuids.root).check();
        await section.candidate(uuids.expired).check();
        await section.confirmAdd();
        await expect(section.addResults, 'the result names the refused certificate').toContainText('Not every certificate was added:');
        await expect(section.addResults).toContainText('Certificate has expired');
        expect(sortedPurposes((await trustOf(kit.admin, uuids.root))?.purposes), 'the root CA is trusted for validation').toEqual(['validation']);
        expect(await trustOf(kit.admin, uuids.expired), 'the expired CA is not trusted').toBeUndefined();

        await page.keyboard.press('Escape');
        await expect(section.addDialog).toBeHidden();
        await section.open();
        await section.filterBySubject(labels, kit.prefix);
        const [rootRow] = await ownRows(kit.admin, kit.prefix, [property('TRUSTED_CERTIFICATE_FINGERPRINT', 'EQUALS', root.fingerprint)]);
        await section.cell('subject', String(rootRow.uuid)).getByRole('link').click();
        await expect(page, 'the row opens the inventory certificate').toHaveURL(new RegExp(`#/certificates/detail/${uuids.root}`));
    });

    test('#4: an add by file stores a new CA and trusts it, and the dialog closes', { tag: EPIC_ONLY }, async ({ kit, page }) => {
        const ca = pki(kit.name('file'), { ca: true });
        kit.expectMaybeStored(ca);
        const { section } = await openSection(page, kit);
        await section.openAdd();
        await section.uploadAndAdd(`${kit.prefix}.pem`, ca.pem);
        await expect(section.addDialog, 'a clean add closes the dialog').toBeHidden();
        const stored = await inventoryByFingerprint(kit.admin, ca.fingerprint);
        expect(stored, 'the CA is in the inventory').toHaveLength(1);
        expect(sortedPurposes((await trustOf(kit.admin, String(stored[0].uuid)))?.purposes), 'and trusted for validation').toEqual(['validation']);
    });
});

test.describe('Update and Remove', () => {
    test('#6 #7 #24: on a self-hosted deployment Update keeps Platform disabled and asks for Remove when Validation is unticked; Remove deletes the row and keeps the certificate', { tag: EPIC_ONLY }, async ({ kit, page }) => {
        const uuid = await kit.upload(pki(kit.name('ca'), { ca: true }));
        const rows = await trust(kit.admin, [uuid]);
        const read = await platform(kit.admin);
        const { section, labels } = await openSection(page, kit);
        await section.filterBySubject(labels, kit.prefix);
        await expect.poll(() => section.rowUuids(), { message: 'the test\'s row' }).toEqual([rows[uuid]]);
        await section.select(rows[uuid]);

        if (read.managed !== true && read.source === 'deployment') {
            await section.openUpdate();
            await expect(section.purpose(section.updateDialog, 'platform'), 'Platform cannot be changed here').toBeDisabled();
            await expect(section.updateDialog.getByTestId('trusted-certificates-purpose-platform-deployment-hint'), 'the hint names the deployment configuration').toContainText('deployment configuration');
            await section.purpose(section.updateDialog, 'validation').uncheck();
            await expect(section.updateDialog.getByTestId('trusted-certificates-update-use-remove'), 'unticking the last purpose asks for Remove').toContainText('Use Remove for these certificates');
            await expect(section.updateConfirm, 'the update cannot be confirmed').toBeDisabled();
            await page.keyboard.press('Escape');
            await expect(section.updateDialog).toBeHidden();
        } else if (read.managed !== true) {
            await expect(section.updateButton, 'no Update without a deployment bundle on a self-hosted deployment').toHaveCount(0);
        }

        await section.openRemove();
        await expect(section.removeDialog, 'the dialog says the certificates stay in the inventory').toContainText('The certificates stay in the inventory.');
        await section.removeConfirm.click();
        await expect.poll(() => section.rowUuids(), { message: 'the row is gone from the section' }).toEqual([]);
        expect(await trustOf(kit.admin, uuid), 'no trust left').toBeUndefined();
        expect((await sendOk(kit.admin, 'GET', `/api/v1/certificates/${uuid}`)).status, 'the certificate is still in the inventory').toBe(200);
    });
});

test.describe('List', () => {
    test('#19 #20 N4: the columns, the serial number, the pager total and the expiry badge that follows the certificate\'s threshold', { tag: EPIC_ONLY }, async ({ kit, page }) => {
        test.skip((await validationSettings(kit.admin)).enabled === false, 'certificate validation is off in Platform Settings');
        const threshold = (await validationSettings(kit.admin)).expiringThreshold ?? 30;
        const raProfile = await createRaProfileOfSetup(kit.admin, kit.cleanup, kit.env, `${kit.prefix}-ra`);
        await sendOk(kit.admin, 'PATCH', `/api/v1/authorities/${raProfile.authorityUuid}/raProfiles/${raProfile.uuid}/validation`, { enabled: true, frequency: 1, expiringThreshold: 60 });
        const underProfile = await kit.upload(pki(kit.name('a-ra45'), { ca: true, validFor: 45 * DAY }));
        await sendOk(kit.admin, 'PATCH', `/api/v1/certificates/${underProfile}`, { raProfileUuid: raProfile.uuid });
        const plain = await kit.upload(pki(kit.name('b-plain45'), { ca: true, validFor: 45 * DAY }));
        const longLived = await kit.upload(pki(kit.name('c-long'), { ca: true }));
        const rows = await trust(kit.admin, [underProfile, plain, longLived]);
        const apiRows = await ownRows(kit.admin, kit.prefix);

        const { section, labels } = await openSection(page, kit);
        await section.filterBySubject(labels, kit.prefix);
        await expect.poll(() => section.rowUuids(), { message: 'the test\'s rows, ordered by subject' }).toEqual([rows[underProfile], rows[plain], rows[longLived]]);
        const headers = await section.main.locator('thead th').allInnerTexts();
        for (const header of ['Subject DN', 'Issuer DN', 'Serial number', 'Trusted for', 'Expires', 'Status']) {
            expect(headers.map((h) => h.trim()), `the ${header} column`).toContain(header);
        }
        expect(headers.map((h) => h.trim()), 'no platform state column where platform trust is not managed').not.toContain('Platform state');
        await expect(section.pagerSummary, 'the pager counts the filtered list').toHaveText(/ of 3$/);
        for (const row of apiRows) {
            await expect(section.cell('serial', String(row.uuid)), `serial number of ${row.subject}`).toContainText(String(row.serialNumber));
        }
        await expect(section.cell('expiry', rows[underProfile]), 'the CA under the 60-day RA profile threshold').toHaveText(/^Expires in 4[45] days$/);
        if (threshold < 45) await expect(section.cell('expiry', rows[plain]), `no badge beyond the platform threshold of ${threshold} days`).toHaveCount(0);
        await expect(section.cell('expiry', rows[longLived]), 'no badge a year ahead').toHaveCount(0);
    });

    test('#12 #24: the bundle\'s certificate is shown trusted for the platform from the deployment configuration, and Remove is disabled for it', { tag: EPIC_ONLY }, async ({ kit, page }) => {
        const read = await platform(kit.admin);
        test.skip(read.managed === true || read.source !== 'deployment', 'no deployment bundle on this deployment');
        const bundleRows = (await listTrusted(kit.admin, { filters: [property('TRUSTED_CERTIFICATE_PURPOSE', 'CONTAINS', ['platform'])] })).items;
        expect(bundleRows.length, 'the bundle\'s certificates are listed').toBeGreaterThan(0);
        const bundle = bundleRows[0];

        const { section, labels } = await openSection(page, kit);
        await expect(section.deploymentNote, 'the section says platform trust comes from the deployment configuration').toBeVisible();
        await section.addFilter(labels, 'Fingerprint', 'EQUALS', String(bundle.thumbprint));
        await expect.poll(() => section.rowUuids(), { message: 'the bundle row' }).toEqual([bundle.uuid]);
        await expect(section.cell('purpose-deployment', String(bundle.uuid)), 'Platform is marked as coming from the deployment configuration').toBeVisible();
        const headers = (await section.main.locator('thead th').allInnerTexts()).map((h) => h.trim());
        expect(headers, 'no platform state column').not.toContain('Platform state');
        if (sortedPurposes(bundle.purposes).join() === 'platform') {
            // selecting sends nothing; the button's state is the point
            await section.select(String(bundle.uuid));
            await expect(section.removeButton, 'Remove is disabled for a row whose platform trust the deployment sets').toBeDisabled();
        }
    });
});

test.describe('Certificate detail', () => {
    test('#9: deleting a trusted CA from its detail page shows the refusal, and the detail shows its trust with a Manage link', { tag: EPIC_ONLY }, async ({ kit, page }) => {
        const cn = kit.name('ca');
        const uuid = await kit.upload(pki(cn, { ca: true }));
        await trust(kit.admin, [uuid]);
        await loginAsSmokeUser(page, kit.env);
        const detail = new CertificateDetailPage(page);
        await detail.goToDetail(uuid);
        await expect(trustRow(page), 'Trusted for: Validation').toContainText('Validation');
        await expect(trustRow(page).getByRole('link', { name: 'Manage' }), 'the administrator may manage it').toBeVisible();

        await detail.clickAction('delete');
        await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
        await assertToast(page, `Failed to delete certificate (422): ${deleteRefusal(cn, uuid)}`, { severity: 'danger' });
        expect((await trustOf(kit.admin, uuid))?.purposes, 'still trusted').toEqual(['validation']);
    });
});
