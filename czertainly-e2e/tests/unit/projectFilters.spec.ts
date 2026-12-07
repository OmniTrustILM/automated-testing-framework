/**
 * Unit tests for projectFilters.ts: `allOf()` / `anyOf()` build single RegExps, `withTierFilters` folds the tier rules into every project.
 */
import { test, expect } from '@playwright/test';
import { allOf, anyOf, isMigratedBuildPhase, resolveProjectFilters, selectsTest, tierRules, withTierFilters } from '../../utils/regression/projectFilters';
import { devTests } from '../../utils/timestamping/tags';

test('or: any pattern; and: every pattern, in any order', () => {
    const o = anyOf(/@p1\b/, [/@p2\b/, /@p3\b/])!;
    expect(o.test('x @p2')).toBe(true);
    expect(o.test('x @p4')).toBe(false);
    const a = allOf(/@p1\b/, /@phaseB\b/)!;
    expect(a.test('@phaseB t @p1')).toBe(true);
    expect(a.test('t @p1')).toBe(false);
    expect(allOf(undefined, [])).toBeUndefined();
    expect(allOf(/@x/)!.test('a @x b')).toBe(true);
    expect(() => anyOf(/x/i)).toThrow(/cannot be combined/);
});

test('tierRules: @local excluded unless TIER_KIND=local; @phaseB only with REG_PHASE=B', () => {
    expect(tierRules({})).toEqual({ grep: undefined, grepInvert: /@local\b/ });
    expect(tierRules({ TIER_KIND: 'local', REG_PHASE: 'B' })).toEqual({ grep: /@phaseB\b/, grepInvert: undefined });
});

test('isMigratedBuildPhase: only REG_PHASE=B, and tierRules agrees with it', () => {
    expect(isMigratedBuildPhase({ REG_PHASE: 'B' })).toBe(true);
    expect(isMigratedBuildPhase({ REG_PHASE: 'A' })).toBe(false);
    expect(isMigratedBuildPhase({})).toBe(false);
    for (const env of [{ REG_PHASE: 'B' }, { REG_PHASE: 'A' }, {}]) expect(tierRules(env).grep !== undefined, JSON.stringify(env)).toBe(isMigratedBuildPhase(env));
});

test('withTierFilters folds the rules into each project; infrastructure ignores the phase grep', () => {
    const projects = withTierFilters([{ name: 'snapshot' }, { name: 'rows', grep: /@p1\b/, grepInvert: /@gate\b/ }], { env: { REG_PHASE: 'B' }, infrastructure: ['snapshot'] });
    const [snapshot, rows] = resolveProjectFilters({ projects });
    expect(selectsTest(snapshot, 'setup @p1')).toBe(true);
    expect(selectsTest(snapshot, 'setup @local')).toBe(false);
    expect(selectsTest(rows, 'row @p1')).toBe(false);
    expect(selectsTest(rows, 'row @phaseB @p1')).toBe(true);
    expect(selectsTest(rows, 'row @phaseB @p1 @gate')).toBe(false);
    expect(selectsTest(rows, 'row @phaseB @p1 @local:notif')).toBe(false);
});

test('resolveProjectFilters: the project value replaces the config value (takeFirst)', () => {
    const [p] = resolveProjectFilters({ grep: /@a/, grepInvert: /@local/, projects: [{ name: 'p', grep: /@b/ }] });
    expect(p.grep.map(String)).toEqual(['/@b/']);
    expect(p.grepInvert!.map(String), 'the config grepInvert applies only because the project has none').toEqual(['/@local/']);
    const [q] = resolveProjectFilters({ grepInvert: /@local/, projects: [{ name: 'q', grepInvert: /@gate/ }] });
    expect(selectsTest(q, 't @local'), 'a project grepInvert drops the config one: why withTierFilters exists').toBe(true);
});

test('TIER_KIND=kind: an @local row runs only when it is also @kind; local runs every @local row; shared none', () => {
    const kindRow = `outage row ${devTests({ slow: true, disruptive: true, kind: true }).tag.join(' ')}`;
    const localOnlyRow = `docker-only row ${devTests({ local: true }).tag.join(' ')}`;
    const plainRow = `plain row ${devTests().tag.join(' ')}`;
    const select = (env: NodeJS.ProcessEnv, title: string) => {
        const [p] = resolveProjectFilters({ projects: withTierFilters([{ name: 'rows', grep: /@dev-tests\b/ }], { env }) });
        return selectsTest(p, title);
    };
    expect(select({ TIER_KIND: 'kind' }, kindRow)).toBe(true);
    expect(select({ TIER_KIND: 'kind' }, localOnlyRow), 'a docker-only or other block\'s @local row stays off kind').toBe(false);
    expect(select({ TIER_KIND: 'kind' }, plainRow)).toBe(true);
    expect(select({ TIER_KIND: 'local' }, kindRow)).toBe(true);
    expect(select({ TIER_KIND: 'local' }, localOnlyRow)).toBe(true);
    expect(select({}, kindRow), 'a shared tier never runs an @kind row').toBe(false);
    expect(select({}, localOnlyRow)).toBe(false);
});

test('devTests({ kind: true }) adds @kind to a local row', () => {
    const tag = devTests({ disruptive: true, kind: true }).tag;
    expect(tag).toEqual(expect.arrayContaining(['@local', '@disruptive', '@kind']));
    expect(devTests({ disruptive: true }).tag).not.toContain('@kind');
});
