/**
 * openapiValidator — validates API responses against the OpenAPI document of the build under test (JSON Schema 2020-12 via Ajv), reports
 * undeclared members and checks paging fields; the document is the JSON or YAML file named by `REG_OPENAPI_FILE`,
 * without it a named skip reason, never a pass.
 */
import Ajv2020 from 'ajv/dist/2020';
import type { ValidateFunction } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import * as fs from 'fs';
import { CORE_SCHEMA, load as loadYaml } from 'js-yaml';
import { settings } from '../run/settings';
import { isJsonObject, rowsOf } from '../json';
import type { JsonObject } from '../json';

export interface OpenApiDocument {
    openapi: string;
    paths: Record<string, JsonObject>;
    components?: { schemas?: Record<string, JsonObject> } & JsonObject;
}

export function parseOpenApi(text: string): { doc: OpenApiDocument } | { problem: string } {
    let doc: unknown;
    try {
        doc = JSON.parse(text);
    } catch {
        try {
            // CORE_SCHEMA: YAML timestamps stay strings, as in the JSON form of the document
            doc = loadYaml(text, { schema: CORE_SCHEMA });
        } catch {
            return { problem: 'the file is neither JSON nor YAML' };
        }
    }
    const d = doc as Partial<OpenApiDocument> | null;
    if (!d || typeof d !== 'object' || typeof d.openapi !== 'string' || !/^3\./.test(d.openapi)) return { problem: 'the file is not an OpenAPI 3 document (no `openapi: 3.x`)' };
    if (!d.paths || typeof d.paths !== 'object' || !Object.keys(d.paths).length) return { problem: 'the document has no paths' };
    const missing = unresolvedRefs(d);
    if (missing.length) return { problem: `${missing.length} $ref target(s) missing, e.g. ${missing[0]} (a truncated file?)` };
    return { doc: d as OpenApiDocument };
}

/** Members whose keys are names (a path, a status code, a property, a component), never keywords such as `$ref` or `example`. */
const NAME_MAPS = new Set([
    'paths', 'webhooks', 'schemas', 'responses', 'parameters', 'examples', 'requestBodies', 'headers', 'securitySchemes',
    'callbacks', 'pathItems', 'properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'content', 'encoding', 'variables',
]);
/** Members that hold literal data (a `$ref` key in them is data); `examples` holds data in a schema (an array), Example Objects elsewhere (a map). */
const DATA_MEMBERS = new Set(['example', 'default', 'const', 'enum', 'value']);

/**
 * Local `$ref`s whose target is missing or null: components follow paths, so a file cut short keeps the refs and loses their targets
 * (a cut right after `Name:` leaves a null). Each object is walked once (YAML aliases can share or cycle).
 */
function unresolvedRefs(doc: object): string[] {
    const missing = new Set<string>();
    const seen = new WeakSet<object>();
    const resolves = (ref: string): boolean => {
        try {
            const target = lookup(doc, decodeURIComponent(ref.slice(1)));
            return target !== undefined && target !== null;
        } catch {
            return false;
        }
    };
    const walk = (node: unknown, names: boolean): void => {
        if (!node || typeof node !== 'object' || seen.has(node)) return;
        seen.add(node);
        if (Array.isArray(node)) { node.forEach((item) => walk(item, false)); return; }
        for (const [key, value] of Object.entries(node)) {
            if (names) walk(value, false);
            else if (key === '$ref') { if (typeof value === 'string' && value.startsWith('#/') && !resolves(value)) missing.add(value); }
            else if (key === 'examples') { if (!Array.isArray(value)) walk(value, true); }
            else if (key === 'links') checkLinks(value);
            else if (!DATA_MEMBERS.has(key)) walk(value, NAME_MAPS.has(key));
        }
    };
    /** A Link Object holds runtime expressions and literal values (parameters, requestBody): only a link that is itself a `$ref` is checked. */
    const checkLinks = (links: unknown): void => {
        if (!links || typeof links !== 'object') return;
        for (const link of Object.values(links)) {
            const ref = link && typeof link === 'object' ? (link as JsonObject).$ref : undefined;
            if (typeof ref === 'string' && ref.startsWith('#/') && !resolves(ref)) missing.add(ref);
        }
    };
    walk(doc, false);
    return [...missing];
}

let cached: { file: string; mtimeMs: number; doc: OpenApiDocument } | undefined;

export function openapiSource(env: NodeJS.ProcessEnv = process.env): { doc: OpenApiDocument } | { skip: string } {
    const file = settings(env).openapiFile;
    if (!file) return { skip: 'REG_OPENAPI_FILE is not set: the core does not serve its OpenAPI document; point it at the published doc-openapi-ilm-core.yaml of the build under test (deploy / data gap, never a pass)' };
    let stat: fs.Stats;
    try {
        stat = fs.statSync(file);
    } catch {
        return { skip: 'REG_OPENAPI_FILE names a file that cannot be read' };
    }
    if (cached && cached.file === file && cached.mtimeMs === stat.mtimeMs) return { doc: cached.doc };
    const parsed = parseOpenApi(fs.readFileSync(file, 'utf8'));
    if ('problem' in parsed) return { skip: `REG_OPENAPI_FILE: ${parsed.problem}` };
    cached = { file, mtimeMs: stat.mtimeMs, doc: parsed.doc };
    return { doc: parsed.doc };
}


export type SchemaUse = { kind: 'component'; name: string } | { kind: 'response'; path: string; method: 'get' | 'post'; status: string };

export interface Violation {
    instancePath: string;
    schemaPath: string;
    message: string;
    value?: unknown;
}

const HEX_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function newAjv(): Ajv2020 {
    const ajv = new Ajv2020({ allErrors: true, strict: false, validateSchema: false, validateFormats: true });
    addFormats(ajv);
    for (const f of ['int32', 'int64', 'float', 'double']) ajv.addFormat(f, { type: 'number', validate: () => true });
    ajv.addFormat('byte', { type: 'string', validate: (s: string) => HEX_BASE64.test(s) });
    for (const f of ['binary', 'password', 'uri-reference']) ajv.addFormat(f, true);
    return ajv;
}

const lookup = (instance: unknown, pointer: string): unknown => {
    let cur: any = instance;
    for (const part of pointer.split('/').slice(1)) {
        if (cur === null || cur === undefined) return undefined;
        cur = cur[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    return cur;
};

const dig = (value: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((cur, k) => (isJsonObject(cur) ? cur[k] : undefined), value);

const short = (v: unknown): unknown => {
    const text = JSON.stringify(v);
    return text !== undefined && text.length > 120 ? `${text.slice(0, 117)}…` : v;
};

/**
 * How the validator reads the unions of the published document whose `oneOf` branches overlap, so a plain `oneOf` matches several:
 * - a union with a `discriminator.mapping` selects its branch by the mapping (its branches do not pin the property themselves);
 * - `marked`: a V2|V3 pair without a discriminator selects V3 when the property only V3 requires is present, V2 when it is absent;
 * - `untyped`: V2 attribute content, which carries no discriminator on the wire and whose `ObjectAttributeContentV2.data` takes any value,
 *   is read as `anyOf`, so the type of V2 content is not checked. The maintainers keep that shape until V2 sunsets
 *   (interface-documentation#245, its redocly.yaml); the test reports it.
 */
export interface UnionReading {
    marked: Readonly<Record<string, { property: string; branch: string }>>;
    untyped: readonly string[];
}

export const DOCUMENT_UNIONS: UnionReading = {
    marked: { AttributeContent: { property: 'contentType', branch: 'BaseAttributeContentDtoV3' } },
    untyped: ['BaseAttributeContentDtoV2'],
};

function readableUnions(doc: OpenApiDocument, reading: UnionReading): { doc: OpenApiDocument; untyped: string[] } {
    const schemas = doc.components?.schemas;
    if (!schemas) return { doc, untyped: [] };
    const copy: Record<string, JsonObject> = { ...schemas };
    const untyped: string[] = [];
    const refName = (b: JsonObject): string | undefined => (typeof b.$ref === 'string' ? b.$ref.split('/').pop() : undefined);
    for (const [name, schema] of Object.entries(schemas)) {
        const branches = schema.oneOf as JsonObject[] | undefined;
        if (!Array.isArray(branches)) continue;
        const discriminator = schema.discriminator as { propertyName?: string; mapping?: Record<string, string> } | undefined;
        const marked = reading.marked[name];
        if (discriminator?.propertyName && discriminator.mapping && Object.keys(discriminator.mapping).length) {
            const { propertyName, mapping } = discriminator;
            // A mapping value is a $ref or a bare schema name. A branch the mapping does not name stays as it is.
            const target = (m: string): string => (m.includes('/') ? m : `#/components/schemas/${m}`);
            const pinned = branches.map((b) => {
                const values = Object.keys(mapping).filter((v) => target(mapping[v]) === b.$ref);
                return values.length ? { allOf: [b, { required: [propertyName], properties: { [propertyName]: { enum: values } } }] } : b;
            });
            copy[name] = { ...schema, oneOf: pinned };
        } else if (marked) {
            copy[name] = { ...schema, oneOf: branches.map((b) => ({ allOf: [b, refName(b) === marked.branch ? { required: [marked.property] } : { not: { required: [marked.property] } }] })) };
        } else if (reading.untyped.includes(name)) {
            const { oneOf, ...rest } = schema;
            copy[name] = { ...rest, anyOf: oneOf };
            untyped.push(name);
        }
    }
    return { doc: { ...doc, components: { ...doc.components, schemas: copy } }, untyped };
}

export class OpenApiValidator {
    private readonly ajv = newAjv();
    private readonly compiled = new Map<string, ValidateFunction>();
    readonly doc: OpenApiDocument;
    /** Unions read as `anyOf`, whose content type is not checked (DOCUMENT_UNIONS.untyped). */
    readonly untyped: readonly string[];

    constructor(doc: OpenApiDocument, reading: UnionReading = DOCUMENT_UNIONS) {
        ({ doc: this.doc, untyped: this.untyped } = readableUnions(doc, reading));
    }

    has(use: SchemaUse): boolean {
        return this.rawSchema(use) !== undefined;
    }

    private rawSchema(use: SchemaUse): JsonObject | undefined {
        if (use.kind === 'component') return this.doc.components?.schemas?.[use.name];
        return dig(this.doc.paths, use.path, use.method, 'responses', String(use.status), 'content', 'application/json', 'schema') as JsonObject | undefined;
    }

    private key = (use: SchemaUse): string => (use.kind === 'component' ? `c:${use.name}` : `r:${use.method}:${use.path}:${use.status}`);

    private compile(use: SchemaUse): ValidateFunction {
        const k = this.key(use);
        let fn = this.compiled.get(k);
        if (!fn) {
            const schema = this.rawSchema(use);
            if (!schema) throw new Error(`the OpenAPI document has no ${k}`);
            const wrapper: JsonObject = { $id: `urn:inventory-openapi:${this.compiled.size}`, components: this.doc.components ?? {}, ...(schema.$ref ? { $ref: schema.$ref } : schema) };
            fn = this.ajv.compile(wrapper);
            this.compiled.set(k, fn);
        }
        return fn;
    }

    validate(use: SchemaUse, instance: unknown): Violation[] {
        const fn = this.compile(use);
        if (fn(instance)) return [];
        return (fn.errors ?? []).map((e) => ({
            instancePath: e.instancePath || '/',
            schemaPath: e.schemaPath,
            message: `${e.message ?? 'invalid'}${e.params && Object.keys(e.params).length ? ` ${JSON.stringify(e.params)}` : ''}`,
            value: short(lookup(instance, e.instancePath)),
        }));
    }

    /** Members of `instance` the schema does not declare (objects with `properties` only), as JSON pointers; reported, never failed. */
    extraMembers(use: SchemaUse, instance: unknown): string[] {
        const root = this.rawSchema(use);
        if (!root) return [];
        const out: string[] = [];
        this.walk(root, instance, '', out, 0);
        return out;
    }

    private resolve(schema: JsonObject | undefined): JsonObject | undefined {
        let s = schema;
        for (let i = 0; i < 20 && s?.$ref; i++) {
            const m = /^#\/components\/schemas\/(.+)$/.exec(String(s.$ref));
            if (!m) return undefined;
            s = this.doc.components?.schemas?.[m[1]];
        }
        return s;
    }

    private properties(schema: JsonObject): Record<string, JsonObject> {
        const merged: Record<string, JsonObject> = { ...(schema.properties ?? {}) };
        for (const part of rowsOf(schema.allOf)) Object.assign(merged, this.properties(this.resolve(part) ?? {}));
        return merged;
    }

    private walk(schema: JsonObject | undefined, value: unknown, at: string, out: string[], depth: number): void {
        const s = this.resolve(schema);
        if (!s || depth > 12 || value === null || value === undefined) return;
        if (Array.isArray(value)) {
            if (s.items) value.slice(0, 20).forEach((v, i) => this.walk(s.items as JsonObject, v, `${at}/${i}`, out, depth + 1));
            return;
        }
        if (typeof value !== 'object') return;
        const props = this.properties(s);
        if (!Object.keys(props).length) return;
        for (const [k, v] of Object.entries(value as JsonObject)) {
            if (!(k in props)) {
                if (s.additionalProperties === undefined || s.additionalProperties === false) out.push(`${at}/${k}`);
                continue;
            }
            this.walk(props[k], v, `${at}/${k}`, out, depth + 1);
        }
    }
}

export function describeViolations(label: string, violations: Violation[], max = 8): string {
    return violations.slice(0, max).map((v) => `${label} ${v.instancePath}: ${v.message} (schema ${v.schemaPath}; value ${JSON.stringify(v.value)})`).join('\n')
        + (violations.length > max ? `\n… ${violations.length - max} more` : '');
}


export function pageRows(body: unknown): { member: string; rows: unknown[] } | undefined {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
    for (const [k, v] of Object.entries(body as JsonObject)) if (Array.isArray(v)) return { member: k, rows: v };
    return undefined;
}

/**
 * The page invariants: totalPages = ceil(totalItems / itemsPerPage), no more rows than itemsPerPage, positive integer paging values; a body
 * without paging members is no page.
 */
export function pageProblems(body: unknown): string[] {
    const b = body as JsonObject | null;
    if (!b || typeof b !== 'object' || Array.isArray(b) || !('totalItems' in b) || !('itemsPerPage' in b)) return [];
    const problems: string[] = [];
    const [total, per, pages, page] = [b.totalItems, b.itemsPerPage, b.totalPages, b.pageNumber];
    for (const [name, v] of [['totalItems', total], ['itemsPerPage', per], ['totalPages', pages], ['pageNumber', page]] as const) {
        if (!Number.isInteger(v) || (v as number) < 0) problems.push(`${name} is not a non-negative integer: ${JSON.stringify(v)}`);
    }
    if (problems.length) return problems;
    if ((per as number) > 0 && pages !== Math.ceil((total as number) / (per as number))) problems.push(`totalPages ${String(pages)} ≠ ceil(totalItems ${String(total)} / itemsPerPage ${String(per)}) = ${Math.ceil((total as number) / (per as number))}`);
    const rows = pageRows(body)?.rows ?? [];
    if (rows.length > (per as number)) problems.push(`${rows.length} rows on a page of itemsPerPage ${String(per)}`);
    return problems;
}

const ZONE = /(Z|[+-]\d{2}:?\d{2})$/;

/** Every date-time-looking string must carry a zone designator; returns the offenders as `pointer: value`. */
export function dateTimeZoneProblems(body: unknown, max = 5): string[] {
    const out: string[] = [];
    const walk = (v: unknown, at: string): void => {
        if (out.length >= max) return;
        if (typeof v === 'string') {
            if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !ZONE.test(v)) out.push(`${at}: ${v}`);
        } else if (Array.isArray(v)) v.slice(0, 200).forEach((x, i) => walk(x, `${at}/${i}`));
        else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as JsonObject)) walk(x, `${at}/${k}`);
    };
    walk(body, '');
    return out;
}

export const isBase64 = (s: string): boolean => s.length % 4 === 0 && HEX_BASE64.test(s);
