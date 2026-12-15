/**
 * list — Epic ilm#363: the trusted-certificate list (paging, filters, sorting, row fields), the expiry mark and its threshold, and the inventory "Trusted for" filter.
 * WHY: the section must cover the whole list, not the page shown; the expiry mark follows the certificate's own threshold; the inventory filter must agree with the section.
 * HOW: the administrator trusts CAs generated for the test and reads POST /v2/trustedCertificates/list and POST /v1/certificates. The list is shared, so
 * every request also filters on the test's subject prefix, and the expectations are about the test's rows only.
 */
import { expectRefused } from '../../../utils/regression/errorContract';
import { send, sendOk } from '../../../utils/epicOwnership';
import { createRaProfileOfSetup } from '../../../utils/epicVisibility';
import {
    DAY, REGRESSION, TRUSTED, archive, expect, expectValidationStatus, listTrusted, ownRows, pki, property, searchInventory, subjectContains, test, trust, validationSettings,
    type Pki,
} from '../../../utils/epic363Utils';

test.describe.configure({ timeout: 300_000 });

const SUBJECT = 'TRUSTED_CERTIFICATE_SUBJECT_DN';
const sortBy = (fieldIdentifier: string, direction: 'asc' | 'desc') => ({ fieldSource: 'property', fieldIdentifier, direction });

test.describe('Paging, filters and sorting', () => {
    test('#19: paging, every filter and every sort cover all of the test\'s rows; the default order is by subject; rows carry serial number and archived', { tag: REGRESSION }, async ({ kit }) => {
        const root = pki(kit.name('a-root'), { ca: true, validFor: 600 * DAY });
        const certs: Record<string, Pki> = {
            root,
            int1: pki(kit.name('b-int'), { ca: true, issuer: root, validFor: 150 * DAY }),
            int2: pki(kit.name('c-int'), { ca: true, issuer: root, validFor: 500 * DAY }),
            self1: pki(kit.name('d-self'), { ca: true, validFor: 120 * DAY }),
            self2: pki(kit.name('e-self'), { ca: true, validFor: 400 * DAY }),
            self3: pki(kit.name('f-self'), { ca: true, validFor: 300 * DAY }),
        };
        const uuids: Record<string, string> = {};
        for (const [key, cert] of Object.entries(certs)) uuids[key] = await kit.upload(cert);
        const rows = await trust(kit.admin, Object.values(uuids));
        await archive(kit.admin, uuids.self3);
        const rowOf = (key: string) => rows[uuids[key]];
        const all = Object.keys(certs).map(rowOf).sort();

        // paging: five per page over the test's six rows
        const first = await listTrusted(kit.admin, { filters: [subjectContains(kit.prefix)], itemsPerPage: 5, pageNumber: 1 });
        const second = await listTrusted(kit.admin, { filters: [subjectContains(kit.prefix)], itemsPerPage: 5, pageNumber: 2 });
        expect(first.totalItems, 'the total counts the whole filtered list').toBe(6);
        expect(first.totalPages, 'two pages').toBe(2);
        expect(first.items, 'a full first page').toHaveLength(5);
        expect(second.items, 'the rest on the second page').toHaveLength(1);
        expect([...first.items, ...second.items].map((r) => r.uuid).sort(), 'the two pages hold every row once').toEqual(all);
        const subjects = [...first.items, ...second.items].map((r) => String(r.subject));
        expect(subjects, 'the default order is by subject, ascending').toEqual([...subjects].sort());
        for (const row of [...first.items, ...second.items]) {
            expect(String(row.serialNumber ?? ''), `row ${row.subject}: a serial number`).not.toBe('');
            expect(row.archived, `row ${row.subject}: archived only for the archived certificate`).toBe(row.uuid === rowOf('self3'));
        }

        const self1 = first.items.concat(second.items).find((r) => r.uuid === rowOf('self1'))!;
        const filtered = async (filter: object): Promise<string[]> => (await ownRows(kit.admin, kit.prefix, [filter])).map((r) => String(r.uuid)).sort();
        const cases: Array<[string, object, string[]]> = [
            ['subject', property(SUBJECT, 'CONTAINS', `${kit.prefix}-d-self`), [rowOf('self1')]],
            ['issuer', property('TRUSTED_CERTIFICATE_ISSUER_DN', 'CONTAINS', `${kit.prefix}-a-root`), [rowOf('root'), rowOf('int1'), rowOf('int2')]],
            ['serial number', property('TRUSTED_CERTIFICATE_SERIAL_NUMBER', 'EQUALS', String(self1.serialNumber)), [rowOf('self1')]],
            ['fingerprint', property('TRUSTED_CERTIFICATE_FINGERPRINT', 'EQUALS', certs.self1.fingerprint), [rowOf('self1')]],
            ['purpose validation', property('TRUSTED_CERTIFICATE_PURPOSE', 'CONTAINS', ['validation']), all],
            ['purpose platform', property('TRUSTED_CERTIFICATE_PURPOSE', 'CONTAINS', ['platform']), []],
            ['platform state applied', property('TRUSTED_CERTIFICATE_PLATFORM_STATE', 'EQUALS', ['applied']), []],
            ['archived', property('TRUSTED_CERTIFICATE_ARCHIVED', 'EQUALS', true), [rowOf('self3')]],
            ['not archived', property('TRUSTED_CERTIFICATE_ARCHIVED', 'EQUALS', false), all.filter((u) => u !== rowOf('self3'))],
            ['expires in the next 200 days', property('TRUSTED_CERTIFICATE_EXPIRES', 'IN_NEXT', 'P200D'), [rowOf('int1'), rowOf('self1')].sort()],
            ['expired in the past day', property('TRUSTED_CERTIFICATE_EXPIRES', 'IN_PAST', 'P1D'), []],
        ];
        for (const [label, filter, expected] of cases) {
            expect(await filtered(filter), `filter on ${label}`).toEqual([...expected].sort());
        }

        const sorted = async (field: string, direction: 'asc' | 'desc', value: (r: Record<string, unknown>) => string | number) => {
            const items = await ownRows(kit.admin, kit.prefix, [], { sort: sortBy(field, direction) });
            const values = items.map(value);
            const expected = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
            expect(values, `sorted by ${field} ${direction}`).toEqual(direction === 'asc' ? expected : expected.reverse());
            expect(items, `sorted by ${field}: all six rows`).toHaveLength(6);
        };
        await sorted(SUBJECT, 'desc', (r) => String(r.subject));
        await sorted('TRUSTED_CERTIFICATE_ISSUER_DN', 'asc', (r) => String(r.issuer));
        await sorted('TRUSTED_CERTIFICATE_SERIAL_NUMBER', 'asc', (r) => String(r.serialNumber));
        await sorted('TRUSTED_CERTIFICATE_EXPIRES', 'asc', (r) => Date.parse(String(r.notAfter)));

        const unsortable = await send(kit.admin, 'POST', `${TRUSTED}/list`, { filters: [subjectContains(kit.prefix)], itemsPerPage: 10, pageNumber: 1, sort: sortBy('TRUSTED_CERTIFICATE_PURPOSE', 'asc') });
        expectRefused(unsortable, { status: 422, text: 'Field TRUSTED_CERTIFICATE_PURPOSE cannot be used to order this listing.', what: 'a sort on a field that cannot order the list' });
    });
});

test.describe('Expiry mark', () => {
    test('#20: a CA under an RA profile with a 60-day threshold that expires in 45 days is expiring, in the list and in its validation status', { tag: REGRESSION }, async ({ kit }) => {
        test.skip((await validationSettings(kit.admin)).enabled === false, 'certificate validation is off in Platform Settings');
        const raProfile = await createRaProfileOfSetup(kit.admin, kit.cleanup, kit.env, `${kit.prefix}-ra`);
        await sendOk(kit.admin, 'PATCH', `/api/v1/authorities/${raProfile.authorityUuid}/raProfiles/${raProfile.uuid}/validation`, { enabled: true, frequency: 1, expiringThreshold: 60 });
        const uuid = await kit.upload(pki(kit.name('ra45'), { ca: true, validFor: 45 * DAY }));
        await sendOk(kit.admin, 'PATCH', `/api/v1/certificates/${uuid}`, { raProfileUuid: raProfile.uuid });
        const rows = await trust(kit.admin, [uuid]);

        const [row] = await ownRows(kit.admin, kit.prefix);
        expect(row?.uuid, 'the test\'s row').toBe(rows[uuid]);
        expect(row.expiring, 'expiring under the RA profile\'s 60-day threshold').toBe(true);
        await sendOk(kit.admin, 'GET', `/api/v1/certificates/${uuid}/validate`);
        await expectValidationStatus(kit.admin, uuid, 'expiring', 'the CA expiring within its RA profile\'s threshold');
    });

    test('#20: a CA without an RA profile that expires in 45 days is not expiring under the platform threshold of 30 days', { tag: REGRESSION }, async ({ kit }) => {
        const threshold = (await validationSettings(kit.admin)).expiringThreshold ?? 30;
        test.skip(threshold >= 45, `the platform's expiring threshold is ${threshold} days, not below 45`);
        const uuid = await kit.upload(pki(kit.name('plain45'), { ca: true, validFor: 45 * DAY }));
        const rows = await trust(kit.admin, [uuid]);
        const [row] = await ownRows(kit.admin, kit.prefix);
        expect(row?.uuid).toBe(rows[uuid]);
        expect(row.expiring, `not expiring: 45 days are beyond the platform threshold of ${threshold}`).toBe(false);
    });
});

test.describe('Inventory "Trusted for" filter', () => {
    test('#21 G1: Trusted for validation, platform, any and none, and Trusted CA, select the same certificates the section shows', { tag: REGRESSION }, async ({ kit }) => {
        const trustedCa = await kit.upload(pki(kit.name('v'), { ca: true }));
        const untrustedCa = await kit.upload(pki(kit.name('n'), { ca: true }));
        const endEntity = await kit.upload(pki(kit.name('e'), { issuer: pki(kit.name('hidden-ca'), { ca: true }) }));
        await trust(kit.admin, [trustedCa]);

        const inventory = async (filter: object): Promise<string[]> =>
            (await searchInventory(kit.admin, [property('COMMON_NAME', 'STARTS_WITH', kit.prefix), filter])).map((c) => String(c.uuid)).sort();
        const cases: Array<[string, object, string[]]> = [
            ['Trusted for contains validation', property('TRUSTED_FOR', 'CONTAINS', ['validation']), [trustedCa]],
            ['Trusted for contains platform', property('TRUSTED_FOR', 'CONTAINS', ['platform']), []],
            ['Trusted for any purpose', property('TRUSTED_FOR', 'NOT_EMPTY'), [trustedCa]],
            ['Trusted for no purpose', property('TRUSTED_FOR', 'EMPTY'), [untrustedCa, endEntity]],
            ['Trusted CA', property('TRUSTED_CA', 'EQUALS', true), [trustedCa]],
            ['not a trusted CA', property('TRUSTED_CA', 'EQUALS', false), [untrustedCa]],
        ];
        for (const [label, filter, expected] of cases) expect(await inventory(filter), label).toEqual([...expected].sort());

        const section = (await ownRows(kit.admin, kit.prefix)).map((r) => String(r.certificateUuid));
        expect(section, 'the section lists the certificate the validation filter finds').toEqual([trustedCa]);
    });
});
