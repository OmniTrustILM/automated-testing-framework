/**
 * audit — Epic ilm#363: every trust change is in the audit log with its actor and time.
 * WHY: trust decides what the platform accepts; who added, changed or removed it, and when, must be traceable.
 * HOW: the administrator adds, updates and removes trust on CAs generated for the test and sets the old trustedCa field on another; the audit log of
 * the trusted-certificate resource is read for entries naming those certificates or their trust rows.
 */
import { send, userUuid } from '../../../utils/epicOwnership';
import { REGRESSION, expect, pki, remove, test, trust, trustAuditEntries, update } from '../../../utils/epic363Utils';

test.describe.configure({ timeout: 180_000 });

test.describe('Audit log', () => {
    test('#10: Add, Update, Remove and the trustedCa field are each audited as a successful change by the administrator, with their time', { tag: REGRESSION }, async ({ kit }) => {
        const started = Date.now();
        const added = await kit.upload(pki(kit.name('added'), { ca: true }));
        const viaField = await kit.upload(pki(kit.name('field'), { ca: true }));
        const rows = await trust(kit.admin, [added]);
        expect((await update(kit.admin, [rows[added]], ['validation'])).status, 'Update').toBe(200);
        expect((await remove(kit.admin, [rows[added]])).status, 'Remove').toBe(200);
        expect((await send(kit.admin, 'PATCH', `/api/v1/certificates/${viaField}`, { trustedCa: true })).status, 'the trustedCa field').toBe(204);
        const finished = Date.now();

        const administrator = await userUuid(kit.admin, kit.env.username);
        const expectations: Array<[string, string[], string]> = [
            ['Add', [added, rows[added]], 'create'],
            ['Update', [rows[added]], 'update'],
            ['Remove', [rows[added]], 'delete'],
            ['the trustedCa field', [viaField], 'update'],
        ];
        for (const [label, uuids, operation] of expectations) {
            let entries: Array<Record<string, any>> = []; // eslint-disable-line @typescript-eslint/no-explicit-any
            await expect.poll(async () => {
                entries = (await trustAuditEntries(kit.admin, uuids)).filter((e) => e.operation === operation);
                return entries.length;
            }, { message: `${label}: an audit entry with operation ${operation}`, timeout: 60_000, intervals: [3_000] }).toBeGreaterThan(0);
            const entry = entries[0];
            expect(entry.operationResult, `${label}: a success`).toBe('success');
            expect(entry.actor?.uuid === administrator || entry.actor?.name === kit.env.username, `${label}: the administrator is the actor: ${JSON.stringify(entry.actor)}`).toBe(true);
            const at = Date.parse(String(entry.timestamp));
            expect(at, `${label}: the entry's time (${entry.timestamp}) is within the test, allowing 5 minutes of clock skew`).toBeGreaterThan(started - 5 * 60_000);
            expect(at).toBeLessThan(finished + 5 * 60_000);
        }
    });
});
