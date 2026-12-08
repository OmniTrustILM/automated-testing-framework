/**
 * API-GEN-13, 14, 15 — property oracles (filters, totals, partitions, AND) over the keys, discoveries and audit-log listings.
 * ilm#428, ilm#442. Read-only apart from one own group; the audit-log relations run in a closed window no new entry can enter.
 */
import { expect, test } from '../../../fixtures/regressionFixtures';
import { CatalogueGroup, fieldsOf, readJsonOk, propertyFilter, send, readAnswer } from '../../../utils/regression/inventory/searchApi';
import { activityFilters, ActivityQuery, auditGate, closedAuditWindow, disabledCustomAttributeNames, readLoggingSettings, waitForActivity } from '../../../utils/regression/inventory/oracles/auditLog';
import { AUDIT_LOGS, DISCOVERIES, KEYS } from '../../../utils/regression/inventory/oracles/listingTables';
import { Baseline, fetchRows, ListingRun, transportThroughGuard, ListingSpec, listingTotal, loadBaseline, RunLog, Transport, retryWithFreshBaseline } from '../../../utils/regression/inventory/oracles/listing';
import type { FieldMap } from '../../../utils/regression/inventory/oracles/values';
import type { ListRow } from '../../../utils/regression/inventory/listInvariants';
import { findAndPairs, runAndOracle, runFieldOracles, runGenericFieldOracles } from '../../../utils/regression/inventory/oracles/fieldOracles';
import { runSortComposition, targetOf } from '../../../utils/regression/inventory/oracles/sortOracles';
import { LISTING_ORACLES_MS } from '../../../utils/regression/timeouts';
import { testMeta, tags } from '../../../utils/regression/tags';
import type { GuardedApi } from '../../../utils/regression/guard/types';

const ISSUES = ['ilm#428', 'ilm#442'];

interface ListingScope {
    sorts: boolean;
    /** Mapped fields left to their own known-bug row: field id → the bug. */
    heldOut?: Readonly<Record<string, string>>;
    /** Only the mapped fields' own oracles: no unmapped fields and no AND pairs. */
    fieldsOnly?: boolean;
    /** The view of a mapped field the oracles hold to, rebuilt on every attempt (a known bug's model); the probe values still come from the listed ones. */
    fieldView?: (run: ListingRun, field: FieldMap) => Promise<FieldMap>;
}

type Annotated = { annotations: Array<{ type: string; description?: string }> };

/** The oracles of one listing over its live data: mapped and unmapped property fields, AND pairs and the sort composition of every sortable field. */
async function runListing(api: GuardedApi, testInfo: Annotated, spec: ListingSpec, opts: ListingScope): Promise<void> {
    const problems = await listingProblems(api, testInfo, spec, opts);
    expect(problems.join('\n'), `${spec.name}: fields whose oracles failed`).toBe('');
}

async function listingProblems(api: GuardedApi, testInfo: Annotated, spec: ListingSpec, opts: ListingScope): Promise<string[]> {
    const t: Transport = transportThroughGuard(api);
    const log = new RunLog();
    const served = await readAnswer(api, spec.catalogueUrl);
    test.skip(served.status === 404, `${spec.catalogueUrl} answers 404 on this build: the ${spec.name} listing is not served here`);
    const catalogue = readJsonOk<CatalogueGroup[]>(served, `GET ${spec.catalogueUrl}`);
    const base: Baseline = await loadBaseline(t, spec);
    const run: ListingRun = { transport: t, spec, baseline: base, log };
    test.skip(base.total === 0, `the ${spec.name} listing is empty on this tier: there is no data to hold the oracles to`);
    const live = new Map(fieldsOf(catalogue, 'property').map((f) => [f.fieldIdentifier, f]));
    const problems: string[] = [];
    const attempt = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
        try {
            await retryWithFreshBaseline(run, label, async () => void (await fn()));
        } catch (e) {
            problems.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
        }
    };

    const held = opts.heldOut ?? {};
    for (const field of spec.fields) {
        if (held[field.id]) {
            log.note(`${field.id}: checked in its own row (${held[field.id]})`);
            continue;
        }
        const l = live.get(field.id);
        if (!l) {
            problems.push(`${field.id}: the field table maps it but the live catalogue does not publish it`);
            continue;
        }
        await attempt(field.id, async () => runFieldOracles(run, opts.fieldView ? await opts.fieldView(run, field) : field, l, field));
    }

    // Fields the table does not map (a newer core adds some) and attribute fields: the count relations alone.
    const mapped = new Set(spec.fields.map((f) => f.id));
    const disabled = await disabledCustomAttributeNames(t);
    for (const group of opts.fieldsOnly ? [] : catalogue) {
        for (const l of group.searchFieldData ?? []) {
            if (group.filterFieldSource === 'property' && mapped.has(l.fieldIdentifier)) continue;
            if (group.filterFieldSource === 'custom' && disabled.has(l.fieldIdentifier.split('|')[0])) {
                log.note(`${l.fieldIdentifier}: a disabled custom attribute (core#2507): skipped`);
                continue;
            }
            await attempt(`${group.filterFieldSource}:${l.fieldIdentifier}`, () => runGenericFieldOracles(run, group.filterFieldSource, l));
        }
    }

    const paired = opts.fieldsOnly ? [] : spec.fields.filter((f) => !held[f.id]);
    for (const pair of findAndPairs(paired, run.baseline.rows, new Set(live.keys()), 2)) await attempt(pair.describe, () => runAndOracle(run, pair));

    let sorted = 0;
    if (opts.sorts && spec.configurable) {
        for (const field of spec.fields) {
            if (!live.get(field.id)?.sortable || field.sort === 'none') continue;
            sorted += 1;
            await attempt(`sort composition ${field.id}`, () => runSortComposition(run, targetOf(field)));
        }
    }

    testInfo.annotations.push({ type: 'checked', description: `${run.baseline.total} row(s) (${run.baseline.complete ? 'all walked' : 'first rows only'}), ${log.steps.length} relation(s), ${sorted} sorted field(s)` });
    for (const n of log.notes) testInfo.annotations.push({ type: 'note', description: n });
    return problems;
}

/** The audit log is part of the build, or the named skip. */
async function auditServedOrSkip(api: GuardedApi): Promise<void> {
    const p = await readAnswer(api, AUDIT_LOGS.catalogueUrl);
    test.skip(p.status === 404, `${AUDIT_LOGS.catalogueUrl} answers 404 on this build: the audit log is not served here`);
}

test.describe('listing property oracles', { tag: tags.api }, () => {
    test('keys list holds the property oracles: predicates, totals, partitions, AND, sort',
        testMeta({
            id: 'API-GEN-13', prio: 'P1', issue: ISSUES,
            rule: ['|EMPTY| + |NOT_EMPTY| = total; |EQUALS v| + |NOT_EQUALS v| = total', 'core CryptographicKeyItem.mapToSummaryDto, FilterField CKI_*; ilm#428', 'row-level predicates, totals, EMPTY / NOT_EMPTY, EQUALS / NOT_EQUALS, CKI_LENGTH number partition, AND, sort composition (the per-field sort both ways is API-GEN-11[sort.keys])'],
        }),
        async ({ api }, testInfo) => {
            test.setTimeout(LISTING_ORACLES_MS);
            await runListing(api, testInfo, KEYS, { sorts: true, heldOut: { CKI_FORMAT: 'core#2848' } });
        });

    test('keys list: the Key format filter agrees with the format the list shows',
        testMeta({
            id: 'API-GEN-13', row: 'key-format', prio: 'P1', issue: ISSUES, bug: 'core#2848',
            rule: ['|EMPTY| + |NOT_EMPTY| = total; a row EMPTY returns shows no format; a row EQUALS v returns shows v', 'the list shows Custom for an item stored without a format (core#2958), while CKI_FORMAT filters the stored column; core#2848'],
        }),
        async ({ api }, testInfo) => {
            test.setTimeout(LISTING_ORACLES_MS);
            const keyFormat: ListingSpec = { ...KEYS, fields: KEYS.fields.filter((f) => f.id === 'CKI_FORMAT') };
            // The bug's model: an item EMPTY returns and the list shows as Custom is stored without a format. Every other
            // relation (totals, partitions, EQUALS / NOT_EQUALS rows and sets) must hold over that view.
            let shownCustom: string[] = [];
            const storedView = async (run: ListingRun, field: FieldMap): Promise<FieldMap> => {
                const empty = await fetchRows(run.transport, run.spec, [propertyFilter(field.id, 'EMPTY')], run.spec.maxWalkRows);
                const custom = (r: ListRow): boolean => field.get(r).length === 1 && field.get(r)[0] === 'Custom';
                shownCustom = empty.rows.filter(custom).map(run.spec.rowKey);
                const stored = new Set(shownCustom);
                return { ...field, get: (r) => (stored.has(run.spec.rowKey(r)) && custom(r) ? [] : field.get(r)) };
            };
            const problems = await listingProblems(api, testInfo, keyFormat, { sorts: false, fieldsOnly: true, fieldView: storedView });
            expect(problems, 'Key format oracles, with the items EMPTY returns and the list shows as Custom taken as stored without a format').toEqual([]);
            if (!shownCustom.length) {
                testInfo.annotations.push({ type: 'note', description: 'Key format EMPTY returns no item shown as Custom: core#2848 is fixed, or no item stored without a format is left on this tier; check core#2848 before removing the marker' });
            }
            test.fail(true, 'core#2848: an item stored without a format is shown as Custom but matched by Key format EMPTY; remove this marker once core#2848 is fixed');
            expect(shownCustom, 'key items Key format EMPTY returns although the list shows them as Custom').toEqual([]);
        });

    test('discoveries list holds the same property oracles, datetime conditions and sort',
        testMeta({
            id: 'API-GEN-14', prio: 'P1', issue: ISSUES,
            rule: ['datetime conditions and IN_NEXT / IN_PAST windows', 'core DiscoveryDtoMapper.toListDto, FilterField DISCOVERY_*; ilm#428', 'datetime conditions of start / end time, AND, and the sort composition (read-only, no discovery is touched; the per-field sort both ways is API-GEN-11[sort.discoveries])'],
        }),
        async ({ api }, testInfo) => {
            test.setTimeout(LISTING_ORACLES_MS);
            await runListing(api, testInfo, DISCOVERIES, { sorts: true });
        });
});

test.describe('audit-log list', { tag: tags.api }, () => {
    // The catalogue and the sort refusal of the audit log are API-GEN-12[auditLogs] and API-GEN-11[refuse.auditLogs].
    test('in a closed time window every row satisfies the filter and partitions add up',
        testMeta({
            id: 'API-GEN-15', row: 'oracles', prio: 'P1', issue: ISSUES,
            rule: ['the audit log is append-only and every call of the suite is logged, so the relations run in a window no new entry can enter', 'core AuditLog.mapToDto, FilterField AUDIT_LOG_*; ilm#428', 'inside a closed time window of the log every returned row satisfies the filter, totals add up, EMPTY / NOT_EMPTY and EQUALS / NOT_EQUALS partition the window, datetime conditions hold'],
        }),
        async ({ api }, testInfo) => {
            test.setTimeout(LISTING_ORACLES_MS);
            await auditServedOrSkip(api);
            const t = transportThroughGuard(api);
            const window = await closedAuditWindow(t, AUDIT_LOGS);
            if ('skip' in window) return test.skip(true, window.skip);
            testInfo.annotations.push({ type: 'window', description: `${window.total} entries between two fixed instants` });
            await runListing(api, testInfo, { ...AUDIT_LOGS, baseFilters: window.filters }, { sorts: false });
        });

    test('IN_PAST PT15M on the audit timestamp is non-empty (own calls are logged)',
        testMeta({ id: 'API-GEN-15', row: 'in-past', prio: 'P1', issue: ISSUES, rule: ['IN_PAST = BETWEEN now - d AND now; core AuditLogAspect (writes only when the audit output is DATABASE / ALL, asynchronously)', 'core StatisticsControllerImpl (@AuditLogged CORE / DASHBOARD / STATISTICS)'] }),
        async ({ api }) => {
            await auditServedOrSkip(api);
            const t = transportThroughGuard(api);
            const settings = await readLoggingSettings(t);
            const gate = auditGate(settings, 'core', 'dashboard');
            test.skip(!gate.enabled, `audit logging is off for this call: ${gate.why}`);
            // A read of our own the gate covers just before; the entry is written asynchronously.
            const s = await send(api, 'GET', '/api/v1/statistics');
            expect(s.status, s.text.slice(0, 200)).toBe(200);
            await expect
                .poll(() => listingTotal(t, AUDIT_LOGS, [propertyFilter('AUDIT_LOG_TIMESTAMP', 'IN_PAST', 'PT15M'), ...activityFilters({ resource: 'dashboard', operation: 'statistics', module: 'core' })]), {
                    timeout: 10_000,
                    message: 'liveness: the last 15 minutes of the audit log hold this suite\'s own GET /v1/statistics',
                })
                .toBeGreaterThan(0);
        });

    const OWN_ACTIVITY: Array<{ id: string; what: string; query: (groupUuid?: string) => ActivityQuery }> = [
        { id: 'statistics', what: 'a GET /v1/statistics', query: () => ({ resource: 'dashboard', operation: 'statistics', module: 'core' }) },
        { id: 'group-create', what: 'a group create', query: (groupUuid) => ({ resource: 'groups', operation: 'create', module: 'core', objectUuid: groupUuid }) },
    ];

    for (const a of OWN_ACTIVITY) {
        test(`${a.what} is findable in the audit log`,
            testMeta({
                id: 'API-GEN-15', row: `own-activity.${a.id}`, prio: 'P1', issue: ISSUES,
                rule: ['own activity is findable in the audit log; core StatisticsControllerImpl (@AuditLogged DASHBOARD / STATISTICS), GroupControllerImpl (GROUP / CREATE)', 'core AuditLogAspect (entries are published asynchronously)', 'matching resource / operation, a timestamp at or after t0 (polled up to 10 s)'],
            }),
            async ({ api, own }) => {
                await auditServedOrSkip(api);
                const t = transportThroughGuard(api);
                const gate = auditGate(await readLoggingSettings(t), 'core', a.query().resource);
                test.skip(!gate.enabled, `audit logging is off for this call: ${gate.why}`);
                // t0 from the SERVER clock (the Date header of a read just before), minus the one-second resolution of the header.
                const before = await readAnswer(api, '/api/v1/auth/profile');
                const t0 = new Date((before.headers.date ? Date.parse(before.headers.date) : Date.now()) - 1_000);
                let groupUuid: string | undefined;
                if (a.id === 'statistics') {
                    const s = await send(api, 'GET', '/api/v1/statistics');
                    expect(s.status, s.text.slice(0, 200)).toBe(200);
                } else {
                    // Create-only, own: recorded in the ledger by the helper before anything is asserted.
                    groupUuid = (await own.group('audit', { note: 'own group for the audit-log activity row' })).uuid;
                }
                const q = a.query(groupUuid);
                expect(activityFilters(q).length, 'the activity is located by resource, operation, module (and object) and the last 15 minutes').toBeGreaterThanOrEqual(4);
                const found = await waitForActivity(t, AUDIT_LOGS, q, t0);
                expect(found.length, 'liveness: the own activity is in the audit log').toBeGreaterThan(0);
            });
    }

    test('an inspection POST is findable in the audit log',
        testMeta({
            id: 'API-GEN-15', row: 'own-activity.inspect', prio: 'P1', issue: ISSUES,
            rule: ['inspection is audited as Operation.INSPECT; core InspectionControllerImpl (@AuditLogged CERTIFICATES / CERTIFICATE / INSPECT, affiliated TOKEN_PROFILE)', 'certificates / inspect, Operation.INSPECT'],
        }),
        async ({ api }) => {
            await auditServedOrSkip(api);
            const t = transportThroughGuard(api);
            const gate = auditGate(await readLoggingSettings(t), 'certificates', 'certificates');
            test.skip(!gate.enabled, `audit logging is off for this call: ${gate.why}`);
            const before = await readAnswer(api, '/api/v1/auth/profile');
            const t0 = new Date((before.headers.date ? Date.parse(before.headers.date) : Date.now()) - 1_000);
            // A one-byte file: refused 422 by the reader, still audited (the inspection is logged before the refusal).
            const res = await send(api, 'POST', '/api/v1/inspections', { data: { file: Buffer.from('x').toString('base64') } });
            expect(res.status, res.text.slice(0, 200)).toBe(422);
            const found = await waitForActivity(t, AUDIT_LOGS, { resource: 'certificates', operation: 'inspect', module: 'certificates' }, t0);
            expect(found.length, 'liveness: the own activity is in the audit log').toBeGreaterThan(0);
        });
});
