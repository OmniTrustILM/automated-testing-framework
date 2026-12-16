/**
 * Writes guard/coreRoutes.generated.ts from the Core OpenAPI documents that interface-documentation publishes.
 * `--check` only compares, and exits 1 when the file's facts differ from the published documents.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const PUBLISHED_AT = 'https://api.otilm.com/main/';
const DOCUMENTS = [
    'doc-openapi-ilm-core', 'doc-openapi-core-client-operations',
    'doc-openapi-protocol-acme', 'doc-openapi-protocol-cmp', 'doc-openapi-protocol-est', 'doc-openapi-protocol-scep', 'doc-openapi-protocol-tsp',
];
const TARGET = fileURLToPath(new URL('../utils/regression/guard/coreRoutes.generated.ts', import.meta.url));

async function main() {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
        console.error('Usage: node scripts/generate-core-routes.mjs [--check]');
        process.exitCode = 2;
        return;
    }
    const documents = await Promise.all(DOCUMENTS.map(fetchDocument));
    const facts = deriveFacts(documents.map((d) => d.doc));
    if (args[0] === '--check') {
        const drift = factsDrift(readFacts(readFileSync(TARGET, 'utf8')), facts);
        if (drift.length) {
            console.error(`The generated route facts differ from Core's published documents; run \`npm run routes:generate\`:\n${drift.join('\n')}`);
            process.exitCode = 1;
        }
        return;
    }
    writeFileSync(TARGET, renderProvenance(documents) + renderFacts(facts));
}

async function fetchDocument(name) {
    const url = `${PUBLISHED_AT}${name}.yaml`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const text = await response.text();
    const doc = yaml.load(text);
    const isOpenApi3 = typeof doc?.openapi === 'string' && doc.openapi.startsWith('3.');
    const hasPaths = isPlainObject(doc?.paths) && Object.keys(doc.paths).length > 0;
    if (!isOpenApi3 || typeof doc.info?.version !== 'string' || !hasPaths) throw new Error(`${url}: not an OpenAPI 3 document with a version and paths`);
    return { url, version: doc.info.version, sha256: createHash('sha256').update(text).digest('hex'), doc };
}

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The operation keys of an OpenAPI 3 Path Item. */
const OPERATIONS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

const FACT_DESCRIPTIONS = {
    CORE_ROUTES: 'Every Core route as `METHOD /path`, each path variable written `{}`.',
    API_WORDS: 'The words the guard\'s rule 6a accepts in an API path: the literal segments after the version and the path-enum codes.',
    UUID_TYPED_FIELDS: 'Request-body fields typed as a uuid or a list of uuids.',
};

function deriveFacts(docs) {
    const facts = Object.fromEntries(Object.keys(FACT_DESCRIPTIONS).map((name) => [name, new Set()]));
    for (const doc of docs) {
        const resolve = refResolver(doc);
        for (const [path, pathItem] of Object.entries(doc.paths)) {
            const item = resolve(pathItem);
            const versioned = VERSIONED_PATH.test(path);
            if (versioned) literalSegmentsAfterVersion(path).forEach((s) => facts.API_WORDS.add(s));
            for (const method of OPERATIONS.filter((m) => item[m])) {
                const operation = item[method];
                facts.CORE_ROUTES.add(`${method.toUpperCase()} ${path.replace(/\{[^}]+\}/g, '{}')}`);
                if (versioned) {
                    for (const parameter of effectiveParameters(item, operation, resolve)) {
                        if (parameter.in === 'path') for (const code of resolve(parameter.schema)?.enum ?? []) facts.API_WORDS.add(String(code));
                    }
                }
                addUuidFields(resolve(operation.requestBody)?.content, resolve, facts.UUID_TYPED_FIELDS);
            }
        }
    }
    return facts;
}

/** The paths the guard reads as API paths (`apiPathOfPathname`). */
const VERSIONED_PATH = /^\/v[12]\//;

const literalSegmentsAfterVersion = (path) => path.split('/').slice(2).filter((s) => s && !s.startsWith('{'));

/** An operation's parameter replaces the Path Item's parameter of the same name and location. */
function effectiveParameters(item, operation, resolve) {
    const byKey = new Map();
    for (const parameter of [...(item.parameters ?? []), ...(operation.parameters ?? [])].map(resolve)) byKey.set(`${parameter.in} ${parameter.name}`, parameter);
    return [...byKey.values()];
}

/** Follows local `$ref`s of the document to the node they name. A missing target or a cycle stops the generator. */
const refResolver = (doc) => (node) => {
    const seen = new Set();
    while (typeof node?.$ref === 'string') {
        const ref = node.$ref;
        if (!ref.startsWith('#/')) throw new Error(`an external $ref: ${ref}`);
        if (seen.has(ref)) throw new Error(`a $ref cycle through ${ref}`);
        seen.add(ref);
        node = decodeURIComponent(ref.slice(2)).split('/').reduce((at, key) => at?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], doc);
        if (node == null) throw new Error(`a $ref to nothing: ${ref}`);
    }
    return node;
};

function addUuidFields(content, resolve, fields) {
    const onPath = new Set();
    const visit = (node, field) => {
        const schema = resolve(node);
        if (!schema || typeof schema !== 'object' || onPath.has(schema)) return;
        if (field && schema.format === 'uuid') fields.add(field);
        onPath.add(schema);
        for (const [name, property] of Object.entries(schema.properties ?? {})) visit(property, name);
        visit(schema.items, field);
        for (const part of [...(schema.allOf ?? []), ...(schema.oneOf ?? []), ...(schema.anyOf ?? [])]) visit(part, field);
        onPath.delete(schema);
    };
    for (const media of Object.values(content ?? {})) visit(media.schema);
}

/** A single-quoted TypeScript string. An entry that would need escaping stops the generator. */
function quoted(text) {
    if (!/^[\x20-\x7e]*$/.test(text) || /['\\]/.test(text)) throw new Error(`an entry that needs escaping: ${JSON.stringify(text)}`);
    return `'${text}'`;
}

function renderProvenance(documents) {
    const header = '// Generated by scripts/generate-core-routes.mjs (`npm run routes:generate`) from the documents in CORE_DOCUMENTS. Do not edit.\n';
    const rows = documents.map((d) => `    { url: ${quoted(d.url)}, version: ${quoted(d.version)}, sha256: ${quoted(d.sha256)} },\n`).join('');
    return `${header}\nexport const CORE_DOCUMENTS: ReadonlyArray<{ url: string; version: string; sha256: string }> = [\n${rows}];\n`;
}

function renderFacts(facts) {
    return Object.entries(facts).map(([name, entries]) => {
        const rows = [...entries].sort().map((e) => `    ${quoted(e)},\n`).join('');
        return `\n/** ${FACT_DESCRIPTIONS[name]} */\nexport const ${name}: ReadonlySet<string> = new Set([\n${rows}]);\n`;
    }).join('');
}

/** The facts of a generated file, read back as `renderFacts` wrote them. */
function readFacts(text) {
    const facts = {};
    let current;
    for (const line of text.replace(/\r?\n$/, '').split(/\r?\n/)) {
        const start = /^export const (\w+): ReadonlySet<string> = new Set\(\[$/.exec(line);
        if (start) facts[(current = start[1])] = new Set();
        else if (current && line === ']);') current = undefined;
        else if (current) {
            const entry = /^ {4}'(.*)',$/.exec(line);
            if (!entry) throw new Error(`${TARGET}: a line inside ${current} that is not an entry: ${line}`);
            facts[current].add(entry[1]);
        }
    }
    if (current) throw new Error(`${TARGET}: ${current} is never closed`);
    return facts;
}

/** The entries only one side holds: `+ EXPORT entry` when only the published documents hold it, `- EXPORT entry` when only the generated file does. */
function factsDrift(generated, published) {
    const names = [...new Set([...Object.keys(published), ...Object.keys(generated)])];
    return names.flatMap((name) => {
        const had = generated[name] ?? new Set();
        const has = published[name] ?? new Set();
        return [
            ...[...has].filter((e) => !had.has(e)).sort().map((e) => `+ ${name} ${e}`),
            ...[...had].filter((e) => !has.has(e)).sort().map((e) => `- ${name} ${e}`),
        ];
    });
}

await main();
