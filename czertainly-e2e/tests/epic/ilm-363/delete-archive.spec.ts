/**
 * delete-archive — Epic ilm#363: the inventory delete of a trusted certificate is refused, the bulk delete skips it and tells the requester, and archive keeps trust.
 * WHY: deleting a trusted certificate would end trust behind the administrator's back; archive is not guarded and must keep the trust as it is.
 * HOW: the administrator trusts CAs generated for the test, deletes and archives them one by one and in bulk, and reads the inventory, the history,
 * the notifications and the trust back. The bulk delete runs in the background, so its results are polled.
 */
import { expectRefused } from '../../../utils/regression/errorContract';
import { send, sendOk } from '../../../utils/epicOwnership';
import { createSigningProfile } from '../../../utils/epicVisibility';
import {
    REFUSAL, REGRESSION, archive, bulkArchive, bulkDelete, deleteRefusal, expect, expectFailedDeleteInHistory, expectGone, expectSucceeded, expectValidationStatus,
    hierarchy, notificationCleanup, ownRows, pki, property, refusalNotifications, remove, sortedPurposes, test, trust, trustOf, validationSettings,
} from '../../../utils/epic363Utils';

test.describe.configure({ timeout: 300_000 });

test.describe('Delete', () => {
    test('#9: a single delete of a trusted certificate is refused with 422 and its reason, is recorded as a failed delete, and succeeds once trust is removed', { tag: REGRESSION }, async ({ kit }) => {
        const cn = kit.name('ca');
        const uuid = await kit.upload(pki(cn, { ca: true }));
        const rows = await trust(kit.admin, [uuid]);

        expectRefused(await send(kit.admin, 'DELETE', `/api/v1/certificates/${uuid}`), { status: 422, text: deleteRefusal(cn, uuid), what: 'the single delete' });
        expect((await trustOf(kit.admin, uuid))?.trustedCertificateUuid, 'the certificate keeps its trust').toBe(rows[uuid]);
        await expectFailedDeleteInHistory(kit.admin, uuid, REFUSAL.trustedDelete, 'the trusted CA');

        expectSucceeded(await remove(kit.admin, [rows[uuid]]), rows[uuid], 'Remove');
        await kit.willDelete(uuid);
        const deleted = await send(kit.admin, 'DELETE', `/api/v1/certificates/${uuid}`);
        expect(deleted.status, `the delete after Remove: ${deleted.text.slice(0, 300)}`).toBe(204);
    });

    test('#9: a bulk delete deletes the untrusted certificates, skips the trusted one and notifies the requester naming it', { tag: REGRESSION }, async ({ kit }) => {
        const cn = kit.name('trusted');
        const trusted = await kit.upload(pki(cn, { ca: true }));
        const others = [await kit.upload(pki(kit.name('other-a'), { ca: true })), await kit.upload(pki(kit.name('other-b')))];
        const rows = await trust(kit.admin, [trusted]);
        notificationCleanup(kit.admin, kit.cleanup, 'bulk-delete refusals', () => [trusted, ...others]);
        for (const uuid of others) await kit.willDelete(uuid);

        await bulkDelete(kit.admin, [trusted, ...others]);
        for (const uuid of others) await expectGone(kit.admin, uuid, `the untrusted certificate ${uuid}`);
        expect((await trustOf(kit.admin, trusted))?.trustedCertificateUuid, 'the trusted certificate stays, with its trust').toBe(rows[trusted]);

        await expect.poll(async () => (await refusalNotifications(kit.admin, [trusted])).map((n) => ({ message: n.message, detail: n.detail })), {
            message: 'the requester is notified of the skipped certificate', timeout: 60_000, intervals: [3_000],
        }).toContainEqual({ message: `Unable to delete certificate ${trusted}`, detail: deleteRefusal(cn, trusted) });
        await expectFailedDeleteInHistory(kit.admin, trusted, REFUSAL.trustedDelete, 'the skipped certificate');
    });

    test('#9: a bulk delete skips a certificate that a Signing Profile uses and names the profile in the notification', { tag: REGRESSION }, async ({ kit }) => {
        const profileName = `${kit.prefix}-sp`;
        const profile = await createSigningProfile(kit.admin, kit.cleanup, profileName);
        const held = String(profile.body.signingScheme.certificateUuid);
        const other = await kit.upload(pki(kit.name('other')));
        notificationCleanup(kit.admin, kit.cleanup, 'bulk-delete refusals', () => [held, other]);
        await kit.willDelete(other);

        await bulkDelete(kit.admin, [held, other]);
        await expectGone(kit.admin, other, 'the certificate no profile uses');
        expect((await send(kit.admin, 'GET', `/api/v1/certificates/${held}`)).status, 'the signing certificate stays').toBe(200);
        const reason = new RegExp(`^Could not delete certificate .+ with UUID ${held}: it is used by the current version of Signing Profile\\(s\\): ${profileName}\\.$`);
        await expect.poll(async () => (await refusalNotifications(kit.admin, [held])).some((n) => n.message === `Unable to delete certificate ${held}` && reason.test(String(n.detail))), {
            message: 'the requester is notified with the Signing Profile named', timeout: 60_000, intervals: [3_000],
        }).toBe(true);
    });
});

test.describe('Archive', () => {
    test('#9 G3: single and bulk archive keep the trust; the section lists the certificates as archived, a leaf stays valid, and Remove clears the trust', { tag: REGRESSION }, async ({ kit }) => {
        const { root, intermediate, leaf } = hierarchy(kit.name, { rootSuffix: 'single' });
        const single = await kit.upload(root);
        await kit.upload(intermediate);
        const leafUuid = await kit.upload(leaf);
        const bulk = await kit.upload(pki(kit.name('bulk'), { ca: true }));
        const untrusted = await kit.upload(pki(kit.name('untrusted')));
        const rows = await trust(kit.admin, [single, bulk]);

        await archive(kit.admin, single);
        await bulkArchive(kit.admin, [bulk, untrusted]);
        for (const [label, uuid] of [['single archive', single], ['bulk archive', bulk]] as const) {
            const trusted = await trustOf(kit.admin, uuid);
            expect(trusted?.trustedCertificateUuid, `${label}: the same trust row`).toBe(rows[uuid]);
            expect(sortedPurposes(trusted?.purposes), `${label}: the same purposes`).toEqual(['validation']);
        }
        expect(((await sendOk(kit.admin, 'GET', `/api/v1/certificates/${untrusted}`)).json as { archived?: boolean }).archived, 'G3: the untrusted certificate is archived by the bulk archive').toBe(true);

        const archivedRows = await ownRows(kit.admin, kit.prefix, [property('TRUSTED_CERTIFICATE_ARCHIVED', 'EQUALS', true)]);
        expect(archivedRows.map((r) => r.uuid).sort(), 'the section lists both as archived').toEqual([rows[single], rows[bulk]].sort());
        expect(archivedRows.every((r) => r.archived === true), 'each row is marked archived').toBe(true);

        if ((await validationSettings(kit.admin)).enabled !== false) {
            await sendOk(kit.admin, 'GET', `/api/v1/certificates/${leafUuid}/validate`);
            await expectValidationStatus(kit.admin, leafUuid, 'valid', 'the leaf under the archived trusted root');
        } else {
            test.info().annotations.push({ type: 'not checked', description: 'certificate validation is off in Platform Settings: the leaf under the archived root was not validated' });
        }

        const removed = await remove(kit.admin, [rows[single], rows[bulk]]);
        expectSucceeded(removed, rows[single], 'Remove of the single-archived CA');
        expectSucceeded(removed, rows[bulk], 'Remove of the bulk-archived CA');
        expect(await trustOf(kit.admin, single), 'no trust left on the single-archived CA').toBeUndefined();
        expect(await trustOf(kit.admin, bulk), 'no trust left on the bulk-archived CA').toBeUndefined();
    });
});
