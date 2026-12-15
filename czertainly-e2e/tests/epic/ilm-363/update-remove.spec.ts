/**
 * update-remove — Epic ilm#363: Update and Remove of trust, the deprecated `trustedCa` field of the certificate update, and certificate edits that must leave trust alone.
 * WHY: Remove ends trust without touching the inventory; an Update must keep at least one purpose; the old field still works for the validation purpose only.
 * HOW: the administrator trusts CAs generated for the test, changes and removes their trust through the v2 API and the certificate update, and reads
 * the trust row, the certificate's trust and the inventory back.
 */
import { randomUUID } from 'node:crypto';
import { expectRefused } from '../../../utils/regression/errorContract';
import { createGroup, send, sendOk, userUuid } from '../../../utils/epicOwnership';
import { createRaProfileOfSetup } from '../../../utils/epicVisibility';
import {
    DAY, REFUSAL, REGRESSION, TRUSTED, bulkItems, expect, expectRefusedItem, expectSucceeded, ownRows, pki, remove, sortedPurposes, test, trust, trustOf, update,
} from '../../../utils/epic363Utils';

test.describe.configure({ timeout: 180_000 });

test.describe('Update', () => {
    test('#6: an Update with no purpose is refused with 422 and the purposes stay', { tag: REGRESSION }, async ({ kit }) => {
        const uuid = await kit.upload(pki(kit.name('ca'), { ca: true }));
        const rows = await trust(kit.admin, [uuid]);

        expectRefused(await update(kit.admin, [rows[uuid]], []), { status: 422, text: REFUSAL.noPurpose, what: 'both purposes unticked' });
        expectRefused(await send(kit.admin, 'PATCH', TRUSTED, { uuids: [rows[uuid]] }), { status: 422, text: REFUSAL.noPurpose, what: 'no purpose field' });
        expect(sortedPurposes((await trustOf(kit.admin, uuid))?.purposes), 'still trusted for validation').toEqual(['validation']);

        const unchanged = await update(kit.admin, [rows[uuid]], ['validation']);
        expectSucceeded(unchanged, rows[uuid], 'an Update that keeps the validation purpose');
    });
});

test.describe('Remove', () => {
    test('#7: Remove of a validation-only certificate deletes the row and keeps the certificate in the inventory', { tag: REGRESSION }, async ({ kit }) => {
        const uuid = await kit.upload(pki(kit.name('ca'), { ca: true }));
        const rows = await trust(kit.admin, [uuid]);

        const answer = await remove(kit.admin, [rows[uuid]]);
        expectSucceeded(answer, rows[uuid], 'the validation-only row');
        expect((await send(kit.admin, 'GET', `${TRUSTED}/${rows[uuid]}`)).status, 'the row is gone').toBe(404);
        expect(await trustOf(kit.admin, uuid), 'the certificate is not trusted').toBeUndefined();
        expect(await ownRows(kit.admin, kit.prefix), 'the section lists none of the test\'s certificates').toEqual([]);
        const detail = (await sendOk(kit.admin, 'GET', `/api/v1/certificates/${uuid}`)).json as { uuid: string; archived?: boolean };
        expect(detail.uuid, 'the certificate is still in the inventory').toBe(uuid);
    });

    test('#16: Remove of an unknown or untrusted reference fails only that item, the call answers 200, and a second Remove of a row fails as not found', { tag: REGRESSION }, async ({ kit }) => {
        const trusted = await kit.upload(pki(kit.name('trusted'), { ca: true }));
        const untrusted = await kit.upload(pki(kit.name('untrusted'), { ca: true }));
        const rows = await trust(kit.admin, [trusted]);
        const unknown = randomUUID();

        const answer = await remove(kit.admin, [rows[trusted], unknown, untrusted]);
        expect(bulkItems(answer), 'one item per reference').toHaveLength(3);
        expectSucceeded(answer, rows[trusted], 'the trust row');
        expectRefusedItem(answer, unknown, REFUSAL.rowNotFound, 'an unknown uuid');
        expectRefusedItem(answer, untrusted, REFUSAL.rowNotFound, 'the uuid of an untrusted inventory certificate');

        expectRefusedItem(await remove(kit.admin, [rows[trusted]]), rows[trusted], REFUSAL.rowNotFound, 'the same row a second time');
        expect(await trustOf(kit.admin, untrusted), 'the untrusted certificate is unchanged').toBeUndefined();
    });

    test('#16: Remove with an empty list is refused with 422', { tag: REGRESSION }, async ({ kit }) => {
        const answer = await remove(kit.admin, []);
        expect(answer.status, `an empty list: ${answer.text.slice(0, 300)}`).toBe(422);
    });
});

test.describe('The deprecated trustedCa field of the certificate update', () => {
    test('#17: trustedCa true on an expired CA is refused with the reason Add gives; on a valid CA it adds the validation purpose', { tag: REGRESSION }, async ({ kit }) => {
        const now = Date.now();
        const expired = await kit.upload(pki(kit.name('expired'), { ca: true, notBefore: new Date(now - 30 * DAY), notAfter: new Date(now - DAY) }));
        const valid = await kit.upload(pki(kit.name('valid'), { ca: true }));

        expectRefused(await send(kit.admin, 'PATCH', `/api/v1/certificates/${expired}`, { trustedCa: true }), { status: 422, text: REFUSAL.expired, what: 'trustedCa on the expired CA' });
        expect(await trustOf(kit.admin, expired), 'the expired CA is not trusted').toBeUndefined();

        const set = await send(kit.admin, 'PATCH', `/api/v1/certificates/${valid}`, { trustedCa: true });
        expect(set.status, set.text.slice(0, 300)).toBe(204);
        expect(sortedPurposes((await trustOf(kit.admin, valid))?.purposes), 'trusted for validation through the old field').toEqual(['validation']);
    });

    test('#17: trustedCa false on an archived trusted CA removes its validation trust', { tag: REGRESSION }, async ({ kit }) => {
        const uuid = await kit.upload(pki(kit.name('archived'), { ca: true }));
        const rows = await trust(kit.admin, [uuid]);
        await sendOk(kit.admin, 'PATCH', `/api/v1/certificates/${uuid}/archive`);
        expect((await trustOf(kit.admin, uuid))?.trustedCertificateUuid, 'archiving keeps the trust').toBe(rows[uuid]);

        const cleared = await send(kit.admin, 'PATCH', `/api/v1/certificates/${uuid}`, { trustedCa: false });
        expect(cleared.status, cleared.text.slice(0, 300)).toBe(204);
        expect(await trustOf(kit.admin, uuid), 'no trust left').toBeUndefined();
        expect((await send(kit.admin, 'GET', `${TRUSTED}/${rows[uuid]}`)).status, 'the row is gone').toBe(404);
    });
});

test.describe('Certificate edits keep trust', () => {
    test('G2: changing the owner, the groups and the RA profile of a trusted CA leaves its trust as it was', { tag: REGRESSION }, async ({ kit }) => {
        const uuid = await kit.upload(pki(kit.name('ca'), { ca: true }));
        const rows = await trust(kit.admin, [uuid]);
        const group = await createGroup(kit.admin, kit.cleanup, `${kit.prefix}-g`);
        const raProfile = await createRaProfileOfSetup(kit.admin, kit.cleanup, kit.env, `${kit.prefix}-ra`);
        const edits: Array<[string, unknown]> = [
            ['owner', { ownerUuid: await userUuid(kit.admin, kit.env.username) }],
            ['groups', { groupUuids: [group.uuid] }],
            ['RA profile', { raProfileUuid: raProfile.uuid }],
        ];
        for (const [label, body] of edits) {
            const answer = await send(kit.admin, 'PATCH', `/api/v1/certificates/${uuid}`, body);
            expect(answer.status, `${label}: ${answer.text.slice(0, 300)}`).toBe(204);
            const trusted = await trustOf(kit.admin, uuid);
            expect(trusted?.trustedCertificateUuid, `${label}: the same trust row`).toBe(rows[uuid]);
            expect(sortedPurposes(trusted?.purposes), `${label}: the same purposes`).toEqual(['validation']);
        }
    });
});
