/**
 * REG-CERT-51 — certificate list: the Standard view's 16 columns, every cell formatted from the API's own rows (ilm#428); the
 * Groups cell of a certificate in two groups renders for every width of the first name (fe-administrator#2565).
 */
import { expect, test } from '../../../fixtures/areas/certificateList';
import { STANDARD_COLUMNS, expectedCell } from '../../../utils/regression/inventory/certificateListOracle';
import { isolation, searchAllRows, uuidSet } from '../../../utils/regression/inventory/searchApi';
import { CertId, certById, uuidsOfIds } from '../../../utils/regression/inventory/seedFull';
import { COLUMN } from '../../../utils/regression/inventory/certificateListSteps';
import { CertificateListPage } from '../../../pages/CertificateListPage';
import { testMeta, tags } from '../../../utils/regression/tags';
import { LIST_SPEC_TEST_MS } from '../../../utils/regression/timeouts';

const ISSUE = 'ilm#428';

/** First-group name lengths around the crash band of fe-administrator#2565 (35–38 "x" in Chromium, 2026-12-08). */
const FIRST_GROUP_LENGTHS = Array.from({ length: 25 }, (_, i) => 26 + i);
/** Renders with the bug too: proves the stub, so a broken stub is a failure of its own. */
const CONTROL_LENGTH = 26;
const FIRST_GROUP_UUID = '00000000-0000-4000-8000-000000002564';
const SECOND_GROUP = { uuid: '00000000-0000-4000-8000-000000002565', name: 'second-group' };

test.describe('Certificate list: standard columns', { tag: tags.regression }, () => {
    test.describe.configure({ timeout: LIST_SPEC_TEST_MS });

    test(
        'the Standard view shows 16 columns in order with cells equal to the API value',
        testMeta({
            id: 'REG-CERT-51',
            prio: 'P2',
            issue: ISSUE,
            rule: [
                'the FE Standard set is 16 columns (certificate table helpers); ilm#428 step 2 (absolute variant: no pixel differential)',
                'display rules: dates `yyyy-MM-dd HH:mm:ss` in the browser zone (date utility), state / validation labels from the platform enums, a blank value is the shared empty state (CustomTable row builder, EmptyCell)',
            ],
        }),
        async ({ signedIn, api, listSeed }) => {
            const { manifest: m, labels } = listSeed;
            const inventory = await CertificateListPage.openSeeded(signedIn, listSeed, { isolate: true, pageSize: 25 });
            await expect.poll(async () => (await inventory.commonNames()).length, { message: 'every seeded row is shown' }).toBe(m.certificates.length);

            await test.step('The 16 columns, in order, with the shipped headings', async () => {
                await inventory.assertColumns(STANDARD_COLUMNS.map((c) => c.id));
                expect(await inventory.columnHeadings()).toEqual(STANDARD_COLUMNS.map((c) => c.heading));
            });

            const apiRows = await searchAllRows(api, { filters: [isolation(m.prefix)], includeArchived: false });
            expect(uuidSet(apiRows), 'the API holds the same rows').toEqual(uuidsOfIds(m, m.certificates.map((c) => c.id)));
            const zone = await inventory.browserTimeZone();
            const ctx = { timeZone: zone, labels };

            // The four named seeds first (clearer failures), then every other own row: the rule is the same for all.
            const named: CertId[] = ['C07', 'C20', 'C03', 'C08'];
            const order = [...named, ...m.certificates.map((c) => c.id).filter((id) => !named.includes(id))];
            for (const id of order) {
                const cert = certById(m, id);
                const apiRow = apiRows.find((r) => r.uuid === cert.uuid);
                expect(apiRow, `${id} is in the API list`).toBeDefined();
                const expected = Object.fromEntries(STANDARD_COLUMNS.map((c) => [c.id, expectedCell(c.id, apiRow!, ctx)]));
                await test.step(`${id}${named.includes(id) ? ' (named seed)' : ''}: every cell equals the formatted API value`, async () => {
                    await inventory.assertCellValues(cert.commonName, expected);
                });
            }

            await test.step('Seeded rows: state label, Archived badge, owner and group cells', async () => {
                const state = labels.display('CertificateState', 'issued');
                expect(await inventory.cellTexts('property:CERTIFICATE_STATE'), 'state label of every uploaded certificate').toEqual(Array(m.certificates.length).fill(state));
                expect(await inventory.cellTexts('property:ARCHIVED'), 'Archived badge').toEqual(Array(m.certificates.length).fill('No'));
                const c08 = await inventory.readRow(certById(m, 'C08').commonName);
                expect(c08[COLUMN.owner].empty, 'the ownerless certificate shows the placeholder, not a word').toBe(true);
                const c01 = await inventory.readRow(certById(m, 'C01').commonName);
                expect(c01[COLUMN.owner].text, 'the owner shows the owner\'s name').toBe(m.owner.username);
                const c03 = await inventory.readRow(certById(m, 'C03').commonName);
                expect(c03[COLUMN.groups].text, 'two groups: the first name and +1').toContain('+1');
            });

            await test.step('null, undefined, NaN, Invalid Date appear nowhere in the table body', async () => {
                await inventory.assertNoForbiddenWords();
            });
        },
    );

    test(
        'a certificate in two groups: the list renders whatever the width of the first group name',
        testMeta({
            id: 'REG-CERT-51',
            row: 'groups-cell-widths',
            prio: 'P2',
            issue: ISSUE,
            bug: 'fe-administrator#2565',
            rule: [
                '"A multi-valued attribute shows its first value and a count, and does not wrap the row." fe-administrator#2017 AC5',
                '"Rendering must handle absent and multi-valued cells without collapsing the table." ilm#133 Constraints',
                'the list answer is replaced in the browser: one certificate of the tier, given two groups; nothing is created or changed',
            ],
        }),
        async ({ signedIn }) => {
            const list = new CertificateListPage(signedIn);
            await test.step('The tier has a certificate to show', async () => {
                await list.goToList();
                await expect(list.rows.first()).toBeVisible();
            });

            let firstGroup = '';
            await signedIn.route('**/api/v1/certificates', async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                const answer = await route.fetch();
                const body = (await answer.json()) as { certificates: Array<Record<string, unknown>> };
                const certificates = body.certificates.slice(0, 1).map((c) => ({ ...c, groups: [{ uuid: FIRST_GROUP_UUID, name: firstGroup }, SECOND_GROUP] }));
                await route.fulfill({ response: answer, json: { ...body, certificates, totalItems: certificates.length, totalPages: 1 } });
            });

            await test.step(`Control: a first group of ${CONTROL_LENGTH} characters shows the one stubbed row with +1`, async () => {
                firstGroup = 'x'.repeat(CONTROL_LENGTH);
                expect(await list.openFreshCrashed(), 'the list crashed on the control length').toBe(false);
                expect(await list.cellTexts(COLUMN.groups), 'the stub answered: one row, two groups').toEqual([expect.stringContaining('+1')]);
            });

            const crashed: number[] = [];
            for (const length of FIRST_GROUP_LENGTHS) {
                await test.step(`First group of ${length} characters: the row shows it with +1`, async () => {
                    firstGroup = 'x'.repeat(length);
                    const fellBefore = await list.openFreshCrashed();
                    // The width is measured again after the first paint, so the crash can land while or after the row is read.
                    const cells = fellBefore ? [] : await list.cellTexts(COLUMN.groups).catch(() => undefined);
                    if (fellBefore || (await list.errorBoundary.isVisible())) {
                        crashed.push(length);
                        return;
                    }
                    expect(cells).toEqual([expect.stringContaining('+1')]);
                });
            }
            test.fail(true, 'fe-administrator#2565: a first group name in a narrow width band crashes the certificate list (React #185)');
            expect(crashed, 'first group lengths whose list showed the error boundary instead of the table').toEqual([]);
        },
    );
});
