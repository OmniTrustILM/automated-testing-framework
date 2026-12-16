/**
 * deployment — Epic ilm#363 on a self-hosted deployment: platform trust comes from the deployment bundle (Helm `trusted.certificates` or the operator's
 * Platform resource), is read-only in ILM, and the deprecated v1 API manages nothing.
 * WHY: on self-hosted deployments ILM must show the bundle's certificates as platform trust it cannot change, refuse every request that would change
 * it, and keep the v1 API of 2.20.0 clients from creating platform trust it cannot apply.
 * HOW: the platform read and the list are read; requests are sent with certificates generated for the test. The probes against the bundle's own
 * certificate send only requests the platform must refuse (Epic workflow only, not the nightly): if one were accepted, the deployment would miss
 * that certificate's row or inventory entry until Core next starts and syncs the bundle again.
 * The self-hosted tests skip where platform trust is managed (SaaS), and the bundle tests also skip without a bundle; the reconcile-job check runs everywhere.
 */
import { randomUUID } from 'node:crypto';
import { expectRefused } from '../../../utils/regression/errorContract';
import { send, sendOk, type Json } from '../../../utils/epicOwnership';
import {
    EPIC_ONLY, REFUSAL, REGRESSION, TRUSTED, V1_TRUSTED, addByUuids, base64, bulkDelete, certificateDetail, deleteRefusal, expect, expectGone, expectRefusedItem,
    expectSucceeded, inventoryByFingerprint, listTrusted, notificationCleanup, pki, platform, property, refusalNotifications, remove, sortedPurposes, test,
    trust, trustOf, update, type Kit,
} from '../../../utils/epic363Utils';

test.describe.configure({ timeout: 240_000 });

async function requireSelfHosted(kit: Kit): Promise<Json> {
    const read = await platform(kit.admin);
    test.skip(read.managed === true, 'platform trust is managed on this deployment (SaaS): the self-hosted rules do not apply');
    return read;
}

/** Every row trusted for the platform (on a self-hosted deployment: the bundle's certificates), over all pages. */
async function platformRows(kit: Kit): Promise<Json[]> {
    const rows: Json[] = [];
    for (let page = 1; page <= 20; page++) {
        const answer = await listTrusted(kit.admin, { filters: [property('TRUSTED_CERTIFICATE_PURPOSE', 'CONTAINS', ['platform'])], itemsPerPage: 100, pageNumber: page });
        rows.push(...answer.items);
        if (page >= answer.totalPages) break;
    }
    return rows;
}

async function requireBundle(kit: Kit): Promise<Json[]> {
    const read = await requireSelfHosted(kit);
    test.skip(read.source !== 'deployment', `the platform trust source is ${read.source}: this deployment has no deployment bundle`);
    const rows = await platformRows(kit);
    expect(rows.length, 'a deployment with a bundle lists its certificates as platform trust').toBeGreaterThan(0);
    return rows;
}

test.describe('Self-hosted platform trust', () => {
    test('#12: the platform read names the deployment, the bundle\'s certificates are rows trusted for the platform with no platform state, and each is an inventory certificate', { tag: REGRESSION }, async ({ kit }) => {
        const read = await platform(kit.admin);
        const rows = await requireBundle(kit);
        expect(read.managed, 'platform trust is not managed').toBe(false);
        expect(read.sync?.initialImportDone, 'the bundle sync has run since the start').toBe(true);
        expect(read.certificates, 'the platform read carries no second list of the bundle (interfaces#1224)').toBeUndefined();

        for (const row of rows) {
            const label = `bundle row ${row.subject}`;
            expect(row.purposes, `${label}: trusted for the platform`).toContain('platform');
            expect(row.platformState, `${label}: no platform state on a self-hosted deployment`).toBeUndefined();
            const detail = await certificateDetail(kit.admin, String(row.certificateUuid));
            expect(sortedPurposes(detail.trust?.purposes), `${label}: the inventory certificate carries the same trust`).toEqual(sortedPurposes(row.purposes));
            expect(detail.trust?.trustedCertificateUuid, `${label}: the inventory certificate names the row`).toBe(row.uuid);
            if (sortedPurposes(row.purposes).join() === 'platform') {
                // G5: a CA trusted for the platform only is not trusted for validation, so it never reaches the expiring status that notifies.
                // The test only reads: a certificate the status job has not validated yet has no status to judge.
                if (detail.validationStatus === 'not_checked') {
                    test.info().annotations.push({ type: 'not checked', description: `G5 ${label}: not validated yet, so its validation status says nothing` });
                } else {
                    expect(detail.validationStatus, `G5 ${label}: invalid for validation`).toBe('invalid');
                }
            }
        }
    });

    test('#18: the deprecated v1 API lists nothing, answers 404 for detail and delete, and refuses create because platform trust is not managed', { tag: REGRESSION }, async ({ kit }) => {
        await requireSelfHosted(kit);
        const list = await sendOk(kit.admin, 'GET', V1_TRUSTED);
        expect(list.json, 'the v1 list is empty').toEqual([]);

        const unknown = randomUUID();
        for (const method of ['GET', 'DELETE'] as const) {
            const answer = await send(kit.admin, method, `${V1_TRUSTED}/${unknown}`);
            expect(answer.status, `v1 ${method}: ${answer.text.slice(0, 300)}`).toBe(404);
            expect((answer.json as Json)?.message, `v1 ${method}: the message`).toBe(`Object of type 'Trusted certificate' identified by ${unknown} is not found.`);
        }

        const ca = pki(kit.name('v1'), { ca: true });
        kit.expectMaybeStored(ca);
        expectRefused(await send(kit.admin, 'POST', V1_TRUSTED, { certificateContent: base64(ca.pem) }), { status: 422, text: REFUSAL.v1NotManaged, what: 'v1 create' });
        expect(await inventoryByFingerprint(kit.admin, ca.fingerprint), 'the refused create stores nothing').toEqual([]);
    });

    test('#24: an Add with the platform purpose, an Update that adds it, and an apply are refused with the deployment message; the certificate keeps validation', { tag: REGRESSION }, async ({ kit }) => {
        await requireSelfHosted(kit);
        const untrusted = await kit.upload(pki(kit.name('add'), { ca: true }));
        const validated = await kit.upload(pki(kit.name('upd'), { ca: true }));
        const rows = await trust(kit.admin, [validated]);

        expectRefusedItem(await addByUuids(kit.admin, [untrusted], ['platform']), untrusted, REFUSAL.deployment, 'Add for the platform');
        expectRefusedItem(await addByUuids(kit.admin, [untrusted], ['validation', 'platform']), untrusted, REFUSAL.deployment, 'Add for both purposes');
        expect(await trustOf(kit.admin, untrusted), 'the refused Add trusts nothing').toBeUndefined();

        expectRefusedItem(await update(kit.admin, [rows[validated]], ['validation', 'platform']), rows[validated], REFUSAL.deployment, 'Update adding the platform');
        expect(sortedPurposes((await trustOf(kit.admin, validated))?.purposes), 'still trusted for validation only').toEqual(['validation']);

        expectRefused(await send(kit.admin, 'POST', `${TRUSTED}/apply`, { uuids: [rows[validated]] }), { status: 422, text: REFUSAL.deployment, what: 'apply' });
    });

    test('QA-S37: the trusted-certificate reconcile job is listed once as a system job', { tag: REGRESSION }, async ({ kit }) => {
        const jobs = ((await sendOk(kit.admin, 'GET', '/api/v1/scheduler/jobs?pageNumber=1&itemsPerPage=1000')).json as Json).scheduledJobs as Json[];
        const reconcile = jobs.filter((j) => j.jobName === 'trustedCertificateReconcileJob');
        expect(reconcile, 'listed once').toHaveLength(1);
        expect(reconcile[0].system, 'a system job').toBe(true);
        expect(reconcile[0].cronExpression, 'hourly, at minute 45').toBe('0 45 * ? * *');
    });
});

test.describe('The deployment bundle\'s certificate refuses every change (probes)', () => {
    test('#9 #24: the bundle\'s certificate cannot lose its platform purpose or its trust, or be deleted from the inventory, while the test\'s certificates in the same requests go through', { tag: EPIC_ONLY }, async ({ kit }) => {
        const rows = await requireBundle(kit);
        const bundle = rows.find((r) => sortedPurposes(r.purposes).join() === 'platform') ?? rows[0];
        const before = sortedPurposes(bundle.purposes);
        const bundleCert = String(bundle.certificateUuid);
        const commonName = String((await certificateDetail(kit.admin, bundleCert)).commonName ?? '');
        const own = await kit.upload(pki(kit.name('own'), { ca: true }));
        const ownRows = await trust(kit.admin, [own]);
        const doomed = await kit.upload(pki(kit.name('doomed')));
        await kit.willDelete(doomed);
        // other runs probe the same certificate: only the notifications this run causes are matched and removed
        const earlier = new Set((await refusalNotifications(kit.admin, [bundleCert])).map((n) => String(n.uuid)));
        notificationCleanup(kit.admin, kit.cleanup, 'bulk-delete refusals', () => [bundleCert, doomed], earlier);

        const removal = await remove(kit.admin, [bundle.uuid, ownRows[own]]);
        expectRefusedItem(removal, bundle.uuid, REFUSAL.deployment, 'Remove of the bundle row');
        expectSucceeded(removal, ownRows[own], 'Remove of the test\'s row in the same request');

        expectRefusedItem(await update(kit.admin, [bundle.uuid], ['validation']), bundle.uuid, REFUSAL.deployment, 'Update dropping the platform purpose');

        expectRefused(await send(kit.admin, 'DELETE', `/api/v1/certificates/${bundleCert}`), {
            status: 422, text: deleteRefusal(commonName || 'null', bundleCert, true), what: 'the single delete of the bundle certificate',
        });

        await bulkDelete(kit.admin, [bundleCert, doomed]);
        await expectGone(kit.admin, doomed, 'the test\'s certificate in the same bulk delete');
        await expect.poll(async () => (await refusalNotifications(kit.admin, [bundleCert])).filter((n) => !earlier.has(String(n.uuid))).map((n) => n.detail), {
            message: 'the requester is told the bundle certificate was skipped', timeout: 60_000, intervals: [3_000],
        }).toContain(deleteRefusal(commonName || '<empty>', bundleCert, true));

        const after = (await listTrusted(kit.admin, { filters: [property('TRUSTED_CERTIFICATE_FINGERPRINT', 'EQUALS', String(bundle.thumbprint))] })).items;
        expect(after.map((r) => r.uuid), 'the bundle row is still there').toEqual([bundle.uuid]);
        expect(sortedPurposes(after[0].purposes), 'with the same purposes').toEqual(before);
        expect((await send(kit.admin, 'GET', `/api/v1/certificates/${bundleCert}`)).status, 'the bundle certificate is still in the inventory').toBe(200);
    });
});
