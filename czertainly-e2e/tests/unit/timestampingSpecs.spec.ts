/**
 * timestampingSpecs — static checks over tests/timestamping/*.spec.ts (the `@dev-tests` block).
 */
import { expect, test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const DIR = path.join(__dirname, '..', 'timestamping');
const specs = fs.readdirSync(DIR).filter((f) => f.endsWith('.spec.ts')).sort();

const READERS = ['provisionedFamilies', 'provisionedSets', 'primaryFamily', 'basicCredentialFor', 'cryptographyConnectors', 'runStartedAt', 'readSummary', 'readySummaryOrSkip', 'provisioningOrSkip', 'familyOrSkip', 'setOrSkip', 'summaryFile'];

function closerOf(src: string, open: number): number {
    const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
    const stack: string[] = [pairs[src[open]]];
    let i = open + 1;
    const skipQuoted = (q: string): void => {
        i++;
        while (i < src.length && src[i] !== q) {
            if (src[i] === '\\') i++;
            else if (q === '`' && src[i] === '$' && src[i + 1] === '{') {
                i = closerOf(src, i + 1);
            }
            i++;
        }
    };
    while (i < src.length && stack.length) {
        const c = src[i];
        if (c === '\\') i++;
        else if (c === "'" || c === '"' || c === '`') skipQuoted(c);
        else if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i);
        else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i) + 1;
        else if (pairs[c]) stack.push(pairs[c]);
        else if (c === stack[stack.length - 1]) stack.pop();
        if (i < 0) throw new Error('unterminated comment');
        i++;
    }
    return i - 1;
}

interface Call { name: string; start: number; end: number; args: string }

function calls(src: string, pattern: RegExp): Call[] {
    const found: Call[] = [];
    for (const m of src.matchAll(pattern)) {
        const open = m.index! + m[0].length - 1;
        const end = closerOf(src, open);
        found.push({ name: m[1], start: m.index!, end, args: src.slice(open + 1, end) });
    }
    return found;
}

const TEST_CALLS = /(?<![.\w])(test(?:\.describe)?)\(/g;
const BODY_CALLS = /(?<![.\w])(test(?:\.(?:beforeAll|afterAll|beforeEach|afterEach))?)\(/g;
const HEADER = (call: Call): string => call.args.slice(0, call.args.indexOf('=>'));

function bodySpans(src: string): Array<[number, number]> {
    const spans: Array<[number, number]> = calls(src, BODY_CALLS).map((c) => [c.start, c.end]);
    for (const m of src.matchAll(/\bfunction\s+\w+\s*\([^)]*\)[^{]*\{/g)) {
        const open = m.index! + m[0].length - 1;
        spans.push([m.index!, closerOf(src, open)]);
    }
    return spans;
}

test('the block has its eleven specs, in file order', () => {
    expect(specs.map((s) => s.slice(0, 2))).toEqual(['00', '10', '20', '30', '40', '45', '50', '55', '60', '70', '80']);
});

const LOCAL_ONLY_SPECS = ['50-time-quality.spec.ts', '55-connector-outage.spec.ts'];
/** A row that switches or reads the stack's parts: the role API (`parts.…`, utils/timestamping/components.ts). */
const COMPONENT_USES = /\bparts\.(stop|start|state|waitFor|queues|notUp|available|label)\(/;
/** The docker helpers a spec may no longer call directly: the role API runs them on docker and their kind versions on kind. */
const DOCKER_DIRECT = /\b(dockerAvailable|containerState|listQueues|stopContainer|startContainer|waitForContainerState)\b/;

for (const spec of specs) {
    const src = fs.readFileSync(path.join(DIR, spec), 'utf8');

    if (LOCAL_ONLY_SPECS.includes(spec)) {
        test(`${spec}: calls describeDisposableOnly(test) before any test`, () => {
            const at = src.indexOf('describeDisposableOnly(test)');
            expect(at, 'describeDisposableOnly(test) is called').toBeGreaterThan(-1);
            expect(at, "before the first test or describe").toBeLessThan(src.search(/(?<![.\w])test(\.describe)?\(/));
        });
    } else {
        test(`${spec}: has no file-wide local skip (its rows run on a shared tier); a local row skips itself`, () => {
            expect(src, 'a file-wide local skip would keep the shared-tier rows off a shared tier').not.toMatch(/describe(Local|Disposable)Only\(/);
            const localRows = calls(src, TEST_CALLS).filter((c) => c.name === 'test' && /\blocal:\s*true|disruptive:\s*true/.test(HEADER(c)));
            for (const row of localRows) expect(row.args, `${row.args.slice(0, 60)}… skips itself off a proven local stack or kind ILM`).toContain('skipUnlessDisposableStack()');
        });
    }

    test(`${spec}: calls no docker helper directly; the role API is used instead`, () => {
        const imports = src.split('\n').filter((l) => /from '\.\.\/\.\.\/utils\/timestamping\/docker'/.test(l) || /^\s+\w+,?$/.test(l));
        expect(src.replace(/^import[\s\S]*?;$/gm, ''), 'no direct docker helper call').not.toMatch(DOCKER_DIRECT);
        expect(imports.join(' ')).not.toMatch(DOCKER_DIRECT);
    });

    test(`${spec}: a test that reads or switches the stack's parts is a local row that also runs on kind`, () => {
        const rows = calls(src, TEST_CALLS).filter((c) => c.name === 'test');
        const unlabelled = rows.filter((c) => COMPONENT_USES.test(c.args) && !(/\blocal:\s*true|disruptive:\s*true/.test(HEADER(c)) && /\bkind:\s*true/.test(HEADER(c)))).map((c) => src.slice(c.start, c.start + 80).split('\n')[0]);
        expect(unlabelled).toEqual([]);
        if (LOCAL_ONLY_SPECS.includes(spec)) expect(rows.every((c) => /disruptive:\s*true|local:\s*true/.test(HEADER(c))), 'every row of a local-only spec is a local row').toBe(true);
    });

    test(`${spec}: every test and describe carries devTests(…)`, () => {
        const tests = calls(src, TEST_CALLS);
        expect(tests.length, 'the spec declares tests').toBeGreaterThan(0);
        const untagged = tests.filter((c) => !HEADER(c).includes('devTests(')).map((c) => src.slice(c.start, c.start + 80).split('\n')[0]);
        expect(untagged).toEqual([]);
    });

    test(`${spec}: no provisioning reader runs at module scope`, () => {
        const spans = bodySpans(src);
        const reader = new RegExp(`\\b(${READERS.join('|')})\\(`, 'g');
        const offenders: string[] = [];
        for (const m of src.matchAll(reader)) {
            const at = m.index!;
            // The import line and a function's own declaration are not calls.
            if (/^\s*(import|export)\b/.test(src.slice(src.lastIndexOf('\n', at) + 1, at + 1))) continue;
            if (!spans.some(([a, b]) => at > a && at < b)) offenders.push(`${m[1]} at line ${src.slice(0, at).split('\n').length}`);
        }
        expect(offenders).toEqual([]);
    });

    test(`${spec}: no password-like literal`, () => {
        const literal = /\bpass(?:word|phrase)\w*\s*[:=]\s*(['"`])(?:(?!\1).)+\1/i;
        expect(literal.test(src), 'a password is generated (crypto.randomBytes) or read from the summary').toBe(false);
    });

    if (src.includes('parts.stop(')) {
        test(`${spec}: stops parts of the stack only in tests tagged disruptive and gated by TSA_ALLOW_DISRUPTION`, () => {
            const tests = calls(src, TEST_CALLS);
            const notDisruptive = tests.filter((c) => !/disruptive:\s*true/.test(HEADER(c))).map((c) => src.slice(c.start, c.start + 80).split('\n')[0]);
            expect(notDisruptive).toEqual([]);
            expect(src, 'a disruptive test skips unless the opt-in is set').toContain('allowDisruption');
        });
    }
}

test('the outage specs size their row timeout from outageRowBudgetMs (the kind waits add up past 900 s)', () => {
    for (const file of ['50-time-quality.spec.ts', '55-connector-outage.spec.ts']) {
        const src = fs.readFileSync(path.join(DIR, file), 'utf8');
        expect(src, `${file}: describe timeout`).toMatch(/test\.describe\.configure\(\{\s*timeout:\s*outageRowBudgetMs\(/);
    }
});

test('an afterAll that restores components sets its own timeout first and restores through bringBack (a hook gets the project timeout only)', () => {
    for (const file of ['50-time-quality.spec.ts', '55-connector-outage.spec.ts']) {
        const src = fs.readFileSync(path.join(DIR, file), 'utf8');
        const at = src.indexOf('test.afterAll(');
        expect(at, `${file}: afterAll`).toBeGreaterThan(-1);
        const hook = src.slice(at);
        const setAt = hook.search(/\b(?:testInfo|test)\.setTimeout\(\s*restoreBudgetMs\(/);
        const restoreAt = hook.indexOf('bringBack(');
        expect(setAt, `${file}: afterAll sets its timeout from restoreBudgetMs`).toBeGreaterThan(-1);
        expect(restoreAt, `${file}: afterAll restores through bringBack`).toBeGreaterThan(setAt);
        expect(/parts\.start\(/.test(hook), `${file}: afterAll starts roles only through bringBack`).toBe(false);
    }
});

test('the scanner understands the shapes the specs use', () => {
    const sample = "test(`a (${x}) 'q'`, devTests(), async ({ a }) => { f(')'); /* ) */ });\ntest.skip(true, 'r');";
    const found = calls(sample, TEST_CALLS);
    expect(found).toHaveLength(1);
    expect(found[0].args.endsWith('});')).toBe(false);
    expect(HEADER(found[0])).toContain('devTests(');
});
