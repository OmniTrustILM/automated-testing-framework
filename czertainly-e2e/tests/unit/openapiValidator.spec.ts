/**
 * Unit tests of utils/regression/inventory/openapiValidator.ts on a small inline document.
 */
import { expect, test } from '@playwright/test';
import * as fs from 'fs';
import {
    dateTimeZoneProblems, describeViolations, isBase64, openapiSource, OpenApiDocument, OpenApiValidator, pageProblems, pageRows, parseOpenApi,
} from '../../utils/regression/inventory/openapiValidator';

const DOC: OpenApiDocument = {
    openapi: '3.1.0',
    paths: {
        '/v1/things/{uuid}': { get: { responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' } } } } } } },
        '/v1/things': { get: { responses: { 200: { content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Thing' } } } } } } } },
        '/v1/page': { post: { responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Page' } } } } } } },
    },
    components: {
        schemas: {
            State: { type: 'string', enum: ['issued', 'revoked'] },
            Owner: { type: 'object', required: ['uuid'], properties: { uuid: { type: 'string', format: 'uuid' }, name: { type: 'string' } } },
            Thing: {
                type: 'object',
                required: ['uuid', 'state', 'created'],
                properties: {
                    uuid: { type: 'string', format: 'uuid' },
                    state: { $ref: '#/components/schemas/State', description: 'the state' },
                    created: { type: 'string', format: 'date-time' },
                    size: { type: 'integer', format: 'int64' },
                    note: { type: ['string', 'null'] },
                    owner: { $ref: '#/components/schemas/Owner' },
                    tags: { type: 'array', items: { type: 'string' } },
                    content: { type: 'string', format: 'byte' },
                },
            },
            Page: { type: 'object', properties: { things: { type: 'array', items: { $ref: '#/components/schemas/Thing' } }, totalItems: { type: 'integer' } } },
        },
    },
};

const GOOD = { uuid: '11111111-2222-4333-8444-555555555555', state: 'issued', created: '2026-10-14T10:00:00.000Z', size: 12, note: null, owner: { uuid: '11111111-2222-4333-8444-555555555556', name: 'x' }, tags: ['a'], content: 'AAEC' };
const THING = { kind: 'component', name: 'Thing' } as const;
const v = new OpenApiValidator(DOC);
const problems = (instance: unknown) => v.validate(THING, instance).map((x) => `${x.instancePath} ${x.message}`);

test('a conforming instance has no violation; the response schema of an operation resolves like the component', () => {
    expect(v.validate(THING, GOOD)).toEqual([]);
    const use = { kind: 'response', path: '/v1/things/{uuid}', method: 'get', status: '200' } as const;
    expect(v.has(use)).toBe(true);
    expect(v.validate(use, GOOD)).toEqual([]);
    expect(v.validate(use, { ...GOOD, state: 'nope' })).toHaveLength(1);
    const list = { kind: 'response', path: '/v1/things', method: 'get', status: '200' } as const;
    expect(v.validate(list, [GOOD, GOOD])).toEqual([]);
    expect(v.validate(list, [GOOD, { ...GOOD, uuid: 'x' }])[0].instancePath).toBe('/1/uuid');
    expect(v.has({ kind: 'component', name: 'Missing' })).toBe(false);
    expect(v.has({ kind: 'response', path: '/v1/none', method: 'get', status: '200' })).toBe(false);
});

test('violations name the instance pointer, the keyword and the offending value', () => {
    expect(problems({ ...GOOD, uuid: undefined }).join('|')).toMatch(/required property 'uuid'/);
    expect(problems({ ...GOOD, size: 'big' }).join('|')).toMatch(/\/size must be integer/);
    const e = v.validate(THING, { ...GOOD, state: 'archived' });
    expect(e[0]).toMatchObject({ instancePath: '/state', value: 'archived' });
    expect(e[0].message).toMatch(/allowed values/);
    expect(problems({ ...GOOD, created: '2026-10-14 10:00' }).join('|')).toMatch(/\/created must match format "date-time"/);
    expect(problems({ ...GOOD, created: '2026-10-14T10:00:00' }).join('|'), 'a date-time without a zone designator is refused by the format').toMatch(/format "date-time"/);
    expect(problems({ ...GOOD, owner: { name: 'no uuid' } }).join('|'), 'a nested $ref is checked').toMatch(/\/owner must have required property 'uuid'/);
    expect(problems({ ...GOOD, tags: ['a', 3] }).join('|')).toMatch(/\/tags\/1 must be string/);
    expect(problems({ ...GOOD, content: 'not base64!' }).join('|')).toMatch(/format "byte"/);
    expect(describeViolations('detail', v.validate(THING, { ...GOOD, state: 'x', size: 'y' }), 1)).toMatch(/… 1 more/);
});

test('null: forbidden where the schema says a plain type, allowed where the 3.1 type list includes "null"', () => {
    expect(problems({ ...GOOD, note: null })).toEqual([]);
    expect(problems({ ...GOOD, size: null }).join('|')).toMatch(/\/size must be integer/);
    expect(problems({ ...GOOD, owner: null }).join('|')).toMatch(/\/owner must be object/);
});

test('extraMembers reports members the schema does not declare (nested and in arrays), and fails nothing', () => {
    const extra = { ...GOOD, surprise: 1, owner: { ...GOOD.owner, nick: 'z' } };
    expect(v.validate(THING, extra)).toEqual([]);
    expect(v.extraMembers(THING, extra).sort()).toEqual(['/owner/nick', '/surprise']);
    const list = { kind: 'response', path: '/v1/things', method: 'get', status: '200' } as const;
    expect(v.extraMembers(list, [GOOD, { ...GOOD, more: true }])).toEqual(['/1/more']);
    expect(v.extraMembers(THING, GOOD)).toEqual([]);
});

test('parseOpenApi and openapiSource: a named reason for every unusable input, never a throw', () => {
    expect(parseOpenApi('not json')).toMatchObject({ problem: expect.stringMatching(/not an OpenAPI 3 document/) });
    expect(parseOpenApi('openapi: [3.1')).toMatchObject({ problem: expect.stringMatching(/neither JSON nor YAML/) });
    expect(parseOpenApi('{"swagger":"2.0","paths":{"/a":{}}}')).toMatchObject({ problem: expect.stringMatching(/OpenAPI 3/) });
    expect(parseOpenApi('{"openapi":"3.1.0","paths":{}}')).toMatchObject({ problem: expect.stringMatching(/no paths/) });
    const cut = { ...DOC, components: { schemas: { Page: DOC.components!.schemas!.Page } } };
    expect(parseOpenApi('openapi: 3.1.0\npaths:\n  /a: {}\nx: &x {a: 1, b: *x}\n'), 'a YAML alias that cycles').toMatchObject({ doc: expect.anything() });
    const schemas = DOC.components!.schemas!;
    const withSchemas = (extra: object, media: object = {}) => JSON.stringify({ ...DOC, components: { schemas: { ...schemas, ...extra } }, paths: { ...DOC.paths, '/v1/s': { get: { responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' }, ...media } } } } } } } });
    const data = { example: { $ref: '#/data/1' }, examples: { one: { value: { $ref: '#/data/2' } } }, schema: { $ref: '#/components/schemas/with%20space' } };
    expect('doc' in parseOpenApi(withSchemas({ 'with space': { type: 'string', default: { $ref: '#/data/3' }, enum: [{ $ref: '#/data/4' }], examples: [{ $ref: '#/data/5' }] } }, data)),
        'a percent-encoded $ref resolves; a $ref key in example, examples, default or enum is data').toBe(true);
    expect(parseOpenApi(withSchemas({ Holder: { type: 'object', properties: { example: { $ref: '#/components/schemas/Missing' } } } })), 'a property named example is a schema')
        .toMatchObject({ problem: expect.stringMatching(/#\/components\/schemas\/Missing/) });
    expect(parseOpenApi(withSchemas({ Thing: null })), 'a file cut right after a component name leaves a null target').toMatchObject({ problem: expect.stringMatching(/#\/components\/schemas\/Thing/) });
    const links = { one: { operationId: 'x', parameters: { id: { $ref: '#/data/6' } }, requestBody: { $ref: '#/data/7' } }, two: { $ref: '#/components/links/Missing' } };
    const linked = JSON.parse(withSchemas({}));
    linked.paths['/v1/s'].get.responses[200].links = links;
    expect(parseOpenApi(JSON.stringify(linked)), 'a Link Object\'s parameters and requestBody are data; a link that is a $ref is checked')
        .toMatchObject({ problem: expect.stringMatching(/^1 \$ref target\(s\) missing, e\.g\. #\/components\/links\/Missing/) });
    expect('doc' in parseOpenApi(withSchemas({ Any: true, Holder: { properties: { a: { $ref: '#/components/schemas/Any' } } } })), 'a boolean schema is a target').toBe(true);
    expect(parseOpenApi(JSON.stringify(cut)), 'a file cut inside its components').toMatchObject({ problem: expect.stringMatching(/1 \$ref target\(s\) missing, e\.g\. #\/components\/schemas\/Thing/) });
    expect('doc' in parseOpenApi(JSON.stringify(DOC))).toBe(true);
    expect(openapiSource({})).toMatchObject({ skip: expect.stringMatching(/REG_OPENAPI_FILE is not set/) });
    expect(openapiSource({ REG_OPENAPI_FILE: '/no/such/file.json' })).toMatchObject({ skip: expect.stringMatching(/cannot be read/) });
});

test('openapiSource reads the file named by REG_OPENAPI_FILE and caches it per modification time', ({}, testInfo) => {
    const file = testInfo.outputPath('doc.json');
    fs.mkdirSync(testInfo.outputDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(DOC));
    const first = openapiSource({ REG_OPENAPI_FILE: file });
    expect('doc' in first && first.doc.paths['/v1/page']).toBeTruthy();
    const second = openapiSource({ REG_OPENAPI_FILE: file });
    expect('doc' in first && 'doc' in second && first.doc === second.doc, 'the parsed document is cached per file and mtime').toBe(true);
    fs.writeFileSync(file, 'garbage');
    expect(openapiSource({ REG_OPENAPI_FILE: file })).toMatchObject({ skip: expect.stringMatching(/not an OpenAPI 3 document/) });
});

test('parseOpenApi reads the YAML form of the document like the JSON one, with timestamps kept as strings', () => {
    const yaml = [
        'openapi: 3.1.0',
        'paths:',
        '  /v1/page:',
        '    get:',
        '      responses:',
        "        '200':",
        '          description: ok',
        'components:',
        '  schemas:',
        '    Stamp:',
        '      type: string',
        '      format: date-time',
        '      example: 2026-01-02T03:04:05Z',
    ].join('\n');
    const parsed = parseOpenApi(yaml);
    expect('doc' in parsed && Object.keys(parsed.doc.paths)).toEqual(['/v1/page']);
    expect('doc' in parsed && parsed.doc.components?.schemas?.Stamp.example, 'a YAML timestamp is not turned into a Date').toBe('2026-01-02T03:04:05Z');
});

test('pageProblems: totalPages = ceil(totalItems / itemsPerPage), rows <= itemsPerPage, integers; a non-page is no problem', () => {
    const page = (o: object) => ({ things: [1, 2, 3], totalItems: 25, itemsPerPage: 10, pageNumber: 1, totalPages: 3, ...o });
    expect(pageProblems(page({}))).toEqual([]);
    expect(pageProblems(page({ totalPages: 2 })).join('|')).toMatch(/totalPages 2 ≠ ceil\(totalItems 25 \/ itemsPerPage 10\) = 3/);
    expect(pageProblems(page({ itemsPerPage: 2 })).join('|')).toMatch(/3 rows on a page of itemsPerPage 2/);
    expect(pageProblems(page({ totalItems: '25' })).join('|')).toMatch(/totalItems is not a non-negative integer/);
    expect(pageProblems(page({ totalItems: 0, totalPages: 0, things: [] }))).toEqual([]);
    expect(pageProblems([1, 2])).toEqual([]);
    expect(pageProblems({ foo: 1 })).toEqual([]);
    expect(pageRows(page({}))).toMatchObject({ member: 'things' });
    expect(pageRows([])).toBeUndefined();
});

test('dateTimeZoneProblems finds a date-time without a zone designator anywhere; isBase64', () => {
    expect(dateTimeZoneProblems({ a: '2026-10-14T10:00:00Z', b: ['2026-10-14T10:00:00+02:00'], c: '2026-10-14', d: 'text' })).toEqual([]);
    expect(dateTimeZoneProblems({ a: { b: '2026-10-14T10:00:00' } })).toEqual(['/a/b: 2026-10-14T10:00:00']);
    expect(isBase64('AAEC')).toBe(true);
    expect(isBase64('AAE')).toBe(false);
    expect(isBase64('A A E C')).toBe(false);
});

test('union reading: a discriminated union selects its branch by the mapping; a marked V2|V3 pair by its marker; an untyped one is anyOf', () => {
    const kind = { type: 'string', enum: ['text', 'any'] };
    const text = { type: 'object', required: ['data'], properties: { kind, data: { type: 'string' } } };
    const any = { type: 'object', required: ['data'], properties: { kind, data: {} } };
    const branches = [{ $ref: '#/components/schemas/Text' }, { $ref: '#/components/schemas/Any' }];
    const schemas = {
        ...DOC.components!.schemas!, Text: text, Any: any,
        Tagged: { oneOf: branches, discriminator: { propertyName: 'kind', mapping: { text: '#/components/schemas/Text', any: '#/components/schemas/Any' } } },
        Short: { oneOf: branches, discriminator: { propertyName: 'kind', mapping: { text: 'Text', any: 'Any' } } },
        Marked: { oneOf: branches },
        Bare: { oneOf: branches },
        Other: { oneOf: branches },
    };
    const doc: OpenApiDocument = { ...DOC, components: { schemas } };
    const c = (name: string) => ({ kind: 'component', name } as const);
    const strict = new OpenApiValidator(doc, { marked: {}, untyped: [] });
    expect(strict.untyped).toEqual([]);
    expect(strict.validate(c('Bare'), { kind: 'text', data: 'x' }).map((x) => x.message).join('|'), 'two overlapping branches fail oneOf').toMatch(/exactly one/);
    expect(strict.validate(c('Tagged'), { kind: 'text', data: 'x' }), 'the mapping picks Text').toEqual([]);
    expect(strict.validate(c('Tagged'), { kind: 'any', data: 5 }), 'the mapping picks Any').toEqual([]);
    expect(strict.validate(c('Tagged'), { kind: 'text', data: 5 }).length, 'Text is checked, not Any: a number fails').toBeGreaterThan(0);
    expect(strict.validate(c('Tagged'), { data: 'x' }).length, 'no discriminator value, no branch').toBeGreaterThan(0);
    expect(strict.validate(c('Short'), { kind: 'text', data: 'x' }), 'a mapping by bare schema name picks Text too').toEqual([]);
    expect(strict.validate(c('Short'), { kind: 'text', data: 5 }).length, 'and checks it').toBeGreaterThan(0);
    const v = new OpenApiValidator(doc, { marked: { Marked: { property: 'kind', branch: 'Text' } }, untyped: ['Bare', 'Missing', 'Tagged'] });
    expect(v.untyped, 'only named unions without a discriminator, as anyOf').toEqual(['Bare']);
    expect(v.validate(c('Marked'), { kind: 'text', data: 'x' }), 'the marker picks Text').toEqual([]);
    expect(v.validate(c('Marked'), { kind: 'text', data: 5 }).length, 'with the marker the Text branch is checked: a number fails').toBeGreaterThan(0);
    expect(v.validate(c('Marked'), { data: 5 }), 'without the marker the Any branch').toEqual([]);
    expect(v.validate(c('Bare'), { kind: 'text', data: 'x' })).toEqual([]);
    expect(v.validate(c('Bare'), { kind: 'text' }).length, 'a value no branch takes still fails').toBeGreaterThan(0);
    expect(v.validate(c('Other'), { kind: 'text', data: 'x' }).length, 'an unnamed union stays oneOf').toBeGreaterThan(0);
    expect(schemas.Tagged.oneOf[0], 'the input document is not changed').toEqual({ $ref: '#/components/schemas/Text' });
});
