/**
 * API-GEN-23, 24, 25 — certificate, resource and list responses against the published OpenAPI document (REG_OPENAPI_FILE).
 * ilm#428, ilm#442. Existing objects are only read; own seeds are create-only and recorded in the ledger before the first assertion.
 */
import { LONG_TEST_MS, WIDE_SWEEP_TEST_MS } from '../../../utils/regression/timeouts';
import type { TestInfo } from '@playwright/test';
import { expect, test } from '../../../fixtures/regressionFixtures';
import { readJsonOk, send, searchPage, readAnswer } from '../../../utils/regression/inventory/searchApi';
import { certById } from '../../../utils/regression/inventory/seedFull';
import { buildCertificate } from '../../../utils/regression/inventory/seedCertificates';
import { setArchivedOwn, uploadBuilt } from '../../../utils/regression/inventory/seedOwnedObjects';
import { runName } from '../../../utils/regression/ledger/runState';
import { uniqueSuffix } from '../../../utils/regression/text';
import { certificateSeedPlan } from '../../../utils/regression/inventory/seedRows';
import {
    dateTimeZoneProblems, describeViolations, isBase64, openapiSource, OpenApiValidator, pageProblems, SchemaUse, Violation,
} from '../../../utils/regression/inventory/openapiValidator';
import { hasRunFamilyPrefix } from '../../../utils/regression/run/runId';
import { testMeta, tags } from '../../../utils/regression/tags';
import type { GuardedApi } from '../../../utils/regression/guard/types';
import { ApiAnswer } from '../../../utils/regression/apiReads';
import { JsonObject } from '../../../utils/regression/json';
import { contentWithData } from '../../../utils/regression/inventory/credentialsApi';

const ISSUES = ['ilm#428', 'ilm#442'];
const DAY_MS = 24 * 3600 * 1000;

/**
 * The validator of the run's OpenAPI document; every test declares the `openapi-document` need, which skips when there is none.
 * Overlapping unions are read as DOCUMENT_UNIONS says; the test records the ones whose content type it cannot check.
 */
function loadedDocument(testInfo: TestInfo): OpenApiValidator {
    const src = openapiSource();
    if ('skip' in src) throw new Error(src.skip);
    const v = new OpenApiValidator(src.doc);
    if (v.untyped.length) testInfo.annotations.push({ type: 'document-limitation', description: `the type of the content is not checked, the document cannot tell it (interface-documentation#245): ${v.untyped.join(', ')}` });
    return v;
}

const response = (path: string, method: 'get' | 'post' = 'get'): SchemaUse => ({ kind: 'response', path, method, status: '200' });

/**
 * Violations that a filed bug of the document explains. They never fail a row on their own: they are recorded as a `known-bug`
 * annotation and collected, and only the rows that carry the bug (`bug` in their meta, one or several) assert them, after
 * `test.fail()`.
 */
const DOCUMENT_BUGS: ReadonlyArray<{
    bug: string;
    reason: string;
    /** Whether a violation of the answer `body` is this bug's. */
    is: (x: Violation, body: unknown) => boolean;
    canShow: (body: unknown) => boolean;
    /**
     * The bug's violations make an item match no branch of its oneOf, so every branch reports errors. `neutralize` undoes one
     * violation of the bug in a copy of the answer (delete a null, fill a missing label or a masked value); the copy is then
     * validated again, and only the last result counts.
     */
    neutralize?: (copy: unknown, x: Violation) => void;
}> = [
    // connectorInterface is published as `type: "null"` beside its $ref: an object fails "must be null", a null fails "must be object".
    {
        bug: 'interfaces#1221',
        reason: 'connectorInterface is published as type "null" beside its $ref',
        is: (x) => /\/connectorInterface$/.test(x.instancePath) && (x.message.startsWith('must be null') || (x.message.startsWith('must be object') && x.value === null)),
        canShow: (body) => /"connectorInterface":(\{|null)/.test(JSON.stringify(body ?? null)),
    },
    // KeyDetailDto requires attributes; core leaves it out for a key without a token instance (getKey sets it only with a token).
    {
        bug: 'core#3147',
        reason: 'the detail of a key without a token omits the required attributes',
        is: (x) => (x.instancePath === '' || x.instancePath === '/') && x.message.startsWith("must have required property 'attributes'"),
        canShow: (body) => !!body && typeof body === 'object' && !(body as JsonObject).tokenInstanceUuid,
    },
    // v3 attribute content is written with "reference": null (@JsonInclude(ALWAYS)); the document types reference as a string.
    // The content item then matches no branch of its oneOf, so the answer is validated again without those null references.
    {
        bug: 'interfaces#1243',
        reason: 'v3 attribute content is returned with "reference": null',
        // Only in a v3 item (it carries contentType): a null reference in v2 content is a different failure.
        is: (x, body) => /\/content\/\d+\/reference$/.test(x.instancePath) && x.message.startsWith('must be string') && x.value === null && isV3ContentItem(valueAt(body, x.instancePath.replace(/\/reference$/, ''))),
        // Any v3 item without a string reference can show it, so a fix that leaves the reference out still ends in an unexpected pass.
        canShow: (body) => hasUnreferencedV3Content(body),
        neutralize: (copy, x) => deleteAt(copy, x.instancePath),
    },
    // A SECRET attribute is masked to a content item without data ({}); SecretAttributeContentV2 requires data.
    {
        bug: 'interfaces#1244',
        reason: 'a masked secret attribute is returned as an empty content item {}',
        // The mask leaves the item without data ({}); an item with null data already conforms to the document.
        is: (x, body) => /\/content\/\d+$/.test(x.instancePath) && x.message.startsWith("must have required property 'data'") && isMaskedSecretItem(body, x.instancePath),
        // Any secret attribute can show it, so a fix of the document ends in an unexpected pass.
        canShow: (body) => hasSecretAttribute(body),
        // A stand-in for the masked value; the item's other members (reference) stay as the answer sent them.
        neutralize: (copy, x) => {
            const item = valueAt(copy, x.instancePath);
            if (item && typeof item === 'object' && !Array.isArray(item)) (item as JsonObject).data = { secret: '', protectionLevel: 'encrypted' };
        },
    },
    // ConnectorAuthServiceImpl builds the auth attribute definitions without a label, so a connector's authAttributes lack it.
    {
        bug: 'core#3151',
        reason: 'connector authentication attributes are returned without the required label',
        is: (x) => /\/authAttributes\/\d+$/.test(x.instancePath) && x.message.startsWith("must have required property 'label'"),
        // Any connector with authentication attributes can show it.
        canShow: (body) => hasAuthAttributes(body),
        neutralize: (copy, x) => {
            const attribute = valueAt(copy, x.instancePath);
            if (attribute && typeof attribute === 'object' && !Array.isArray(attribute)) (attribute as JsonObject).label = String((attribute as JsonObject).name ?? 'label');
        },
    },
];

/** The bugs a row carries, one or several. */
const bugList = (bug: string | readonly string[]): readonly string[] => (typeof bug === 'string' ? [bug] : bug);

/** True when the content item at `pointer` (`…/content/<n>`) belongs to a secret attribute and carries no data (contentWithData). */
function isMaskedSecretItem(body: unknown, pointer: string): boolean {
    const item = valueAt(body, pointer);
    const attribute = valueAt(body, pointer.replace(/\/content\/\d+$/, '')) as JsonObject | undefined;
    return !!item && typeof item === 'object' && !!attribute && typeof attribute === 'object' && String(attribute.contentType).toLowerCase() === 'secret' && !contentWithData(attribute).includes(item as JsonObject);
}

/** True when the answer holds an attribute of content type secret with content items. */
function hasSecretAttribute(node: unknown): boolean {
    if (!node || typeof node !== 'object') return false;
    const o = node as JsonObject;
    if (!Array.isArray(node) && String(o.contentType).toLowerCase() === 'secret' && Array.isArray(o.content) && o.content.length > 0) return true;
    return Object.values(node).some(hasSecretAttribute);
}

/** True when the answer holds a non-empty `authAttributes` array (a connector with authentication). */
function hasAuthAttributes(node: unknown): boolean {
    if (!node || typeof node !== 'object') return false;
    const o = node as JsonObject;
    if (!Array.isArray(node) && Array.isArray(o.authAttributes) && o.authAttributes.length > 0) return true;
    return Object.values(node).some(hasAuthAttributes);
}


/** An attribute content item of version v3: an object that carries `contentType`. */
function isV3ContentItem(item: unknown): item is JsonObject {
    return !!item && typeof item === 'object' && !Array.isArray(item) && 'contentType' in item;
}

/** True when an attribute content item of version v3 has no string `reference`: null or absent. */
function hasUnreferencedV3Content(node: unknown, inContent = false): boolean {
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node)) return node.some((item) => (inContent && isV3ContentItem(item) && typeof item.reference !== 'string') || hasUnreferencedV3Content(item));
    return Object.entries(node).some(([key, child]) => hasUnreferencedV3Content(child, key === 'content'));
}

const pointerKeys = (pointer: string): string[] => pointer.split('/').slice(1).map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'));

/** The value a JSON pointer (`/a/0/b`, as Ajv's instancePath) names; undefined when the path does not exist. */
function valueAt(root: unknown, pointer: string): unknown {
    return pointerKeys(pointer).reduce<unknown>((node, k) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[k] : undefined), root);
}

/** The container a JSON pointer's last key lives in, and that key. */
function parentOf(root: unknown, pointer: string): { parent: unknown; last: string | undefined } {
    const keys = pointerKeys(pointer);
    const last = keys.pop();
    return { parent: keys.reduce<unknown>((node, k) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[k] : undefined), root), last };
}

/** Deletes the object member a JSON pointer names, in place. */
function deleteAt(root: unknown, pointer: string): void {
    const { parent, last } = parentOf(root, pointer);
    if (last !== undefined && parent && typeof parent === 'object' && !Array.isArray(parent)) delete (parent as Record<string, unknown>)[last];
}

/** The known bugs of a row: skips the row when no answer holds an object that can show one of them; returns the `test.fail()` reason. */
function knownBug(row: string, bug: string | readonly string[], known: readonly string[], bodies: readonly unknown[]): string {
    const bugs = bugList(bug).map((id) => DOCUMENT_BUGS.find((x) => x.bug === id) ?? (() => { throw new Error(`${row}: ${id} is not in DOCUMENT_BUGS`); })());
    test.skip(!known.length && !bodies.some((body) => bugs.some((b) => b.canShow(body))), `${row}: the tier holds no object that can show ${bugList(bug).join(' or ')}`);
    // With several bugs, one that could show but no longer does is stale while the others keep the row failing: fail it plainly.
    if (known.length) {
        const stale = bugs.filter((b) => !known.some((k) => k.startsWith(`${b.bug} `)) && bodies.some((body) => b.canShow(body)));
        expect(stale.map((b) => b.bug), `${row}: no answer shows these bugs any more although it could; remove them from the row`).toEqual([]);
    }
    return `${bugs.map((b) => `${b.bug}: ${b.reason}`).join('; ')}; remove the row's bug once it is fixed`;
}

/**
 * Validates a 200 body against `use`; adds the extra members as an annotation; returns the violations text (empty = conforming).
 * Only a row that carries bugs passes `rowBug`: the violations of those bugs, in an answer that can show them, are left out
 * of the text and pushed to `rowBug.known` as `<bug> <label> <path>`. A bug with `neutralize` is undone in place in a copy
 * of the answer (paths stay those of the answer) and the copy is validated again, until no new violation of the row's bugs
 * appears (one bug can hide another behind a oneOf). Every other violation, a different filed bug's included, fails the row. Extra members and date-times
 * are read from the answer itself.
 */
function conformity(v: OpenApiValidator, testInfo: { annotations: Array<{ type: string; description?: string }> }, label: string, p: ApiAnswer, use: SchemaUse, rowBug?: { bug: string | readonly string[]; known: string[] }): string {
    if (p.status !== 200) return `${label}: answered ${p.status} ${p.text.slice(0, 160)}`;
    // The answer itself must be one that can show the bug: a key with a token that lacks attributes is a new failure.
    const owns = rowBug ? DOCUMENT_BUGS.filter((b) => bugList(rowBug.bug).includes(b.bug) && b.canShow(p.json)) : [];
    let body: unknown = p.json;
    const ownOf = (x: Violation) => owns.find((b) => b.is(x, body));
    let all = v.validate(use, body);
    // A oneOf reports the same violation once per branch: each bug, path and message is recorded once.
    const mine = new Map<string, { bug: string; x: Violation }>();
    for (let pass = 0; pass < 5; pass++) {
        const found = all.flatMap((x) => { const b = ownOf(x); return b ? [{ b, x }] : []; });
        found.forEach(({ b, x }) => mine.set(`${b.bug} ${x.instancePath} ${x.message}`, { bug: b.bug, x }));
        const undo = [...new Map(found.filter(({ b }) => b.neutralize).map((f) => [`${f.b.bug} ${f.x.instancePath}`, f])).values()];
        if (!undo.length) break;
        if (body === p.json) body = structuredClone(p.json);
        undo.forEach(({ b, x }) => b.neutralize!(body, x));
        all = v.validate(use, body);
    }
    const violations = all.filter((x) => !ownOf(x));
    for (const { bug, x } of mine.values()) {
        rowBug!.known.push(`${bug} ${label} ${x.instancePath}`);
        testInfo.annotations.push({ type: 'known-bug', description: `${bug}: ${label} ${x.instancePath} ${x.message}` });
    }
    const extra = v.extraMembers(use, p.json);
    if (extra.length) testInfo.annotations.push({ type: 'extra-members', description: `${label}: ${extra.slice(0, 8).join(', ')}${extra.length > 8 ? ` … ${extra.length - 8} more` : ''}` });
    const zones = dateTimeZoneProblems(p.json);
    return [describeViolations(label, violations), ...zones.map((z) => `${label}: a date-time without a zone designator at ${z}`)].filter(Boolean).join('\n');
}

test.describe('OpenAPI schema of the certificate detail', { tag: tags.api }, () => {
    type Variant = 'self-signed' | 'ca-issued' | 'attributes-group-owner' | 'ca' | 'archived' | 'existing-1' | 'existing-2' | 'existing-3';
    /** `bug`: a filed bug of the document that the seed's custom attribute values show, asserted after `test.fail()`. */
    const VARIANTS: Array<{ id: Variant; what: string; bug?: string }> = [
        { id: 'self-signed', what: 'a self-signed seed (two groups, no owner)', bug: 'interfaces#1243' },
        { id: 'ca-issued', what: 'a CA-issued seed' },
        { id: 'attributes-group-owner', what: 'a seed with custom attributes, a group and an owner', bug: 'interfaces#1243' },
        { id: 'ca', what: 'the CA seed with the trusted-CA mark' },
        { id: 'archived', what: 'an own archived certificate' },
        { id: 'existing-1', what: 'an existing certificate (read-only)' },
        { id: 'existing-2', what: 'a second existing certificate (read-only)' },
        { id: 'existing-3', what: 'a third existing certificate (read-only)' },
    ];

    /** uuid of the certificate a variant names; `ownObject` = may take the side-effect GETs. */
    async function pick(api: GuardedApi, testInfo: Parameters<typeof certificateSeedPlan>[1], spec: string, variant: Variant): Promise<{ uuid: string; ownObject: boolean; commonName?: string } | undefined> {
        if (variant.startsWith('existing-')) {
            const page = await searchPage(api, { itemsPerPage: 25, pageNumber: 1, filters: [] });
            const existing = page.rows.filter((r) => !hasRunFamilyPrefix(String(r.commonName)));
            const row = existing[Number(variant.slice('existing-'.length)) - 1];
            return row ? { uuid: String(row.uuid), ownObject: false } : undefined;
        }
        if (variant === 'archived') {
            const commonName = runName(`arc-${uniqueSuffix()}-b1`);
            const now = Date.now();
            const built = await buildCertificate({ commonName, notBefore: new Date(now - 30 * DAY_MS), notAfter: new Date(now + 100 * DAY_MS) });
            const cert = await uploadBuilt(api, spec, built, [], 'archive-seed b1');
            const res = await setArchivedOwn(api, cert, true);
            expect(res.status, res.text.slice(0, 200)).toBeLessThan(300);
            return { uuid: cert.uuid, ownObject: false, commonName };
        }
        const m = await certificateSeedPlan(api, testInfo, spec);
        const ids: Record<string, 'C03' | 'C11' | 'C01' | 'C24'> = { 'self-signed': 'C03', 'ca-issued': 'C11', 'attributes-group-owner': 'C01', ca: 'C24' };
        const c = certById(m, ids[variant]);
        return { uuid: c.uuid, ownObject: true, commonName: c.commonName };
    }

    const VARIANT_WORDS: Record<Variant, string> = {
        'self-signed': 'a self-signed seed', 'ca-issued': 'a CA-issued seed', 'attributes-group-owner': 'a seed with attributes and an owner',
        ca: 'the trusted CA seed', archived: 'an own archived certificate', 'existing-1': 'an existing certificate',
        'existing-2': 'a second existing certificate', 'existing-3': 'a third existing certificate',
    };
    for (const { id, what, bug } of VARIANTS) {
        test(`detail, history and download of ${VARIANT_WORDS[id]} conform to the OpenAPI document`,
            testMeta({
                id: 'API-GEN-23', row: id, prio: 'P1', issue: ISSUES, needs: 'openapi-document', ...(bug ? { bug } : {}),
                rule: ['ilm#428 (the published OpenAPI document is the absolute oracle of the response shape; extra members reported, not failed)', 'archived is a boolean flag, not a state; core CertificateDetailDto / CertificateEventHistoryDto / CertificateDownloadResponseDto', `the certificate detail, history and download JSON of ${what} conform to the OpenAPI document`, ...(id === 'archived' || id.startsWith('existing') ? [] : ['validate and chain too: own object'])],
            }),
            async ({ api, own }, testInfo) => {
                test.setTimeout(LONG_TEST_MS);
                const v = loadedDocument(testInfo);
                const target = await pick(api, testInfo, own.spec, id);
                test.skip(!target && id.startsWith('existing-'), 'the tier holds fewer certificates than this row needs');
                const { uuid, ownObject, commonName } = target!;
                const problems: string[] = [];
                const known: string[] = [];
                const bodies: unknown[] = [];
                const rowBug = bug ? { bug, known } : undefined;

                await test.step('The detail conforms and is the certificate asked for', async () => {
                    const detail = await send(api, 'GET', `/api/v1/certificates/${uuid}`);
                    problems.push(conformity(v, testInfo, 'detail', detail, response('/v1/certificates/{uuid}'), rowBug));
                    bodies.push(detail.json);
                    if (detail.status === 200) {
                        const body = detail.json as JsonObject;
                        if (commonName) expect(body.commonName, 'the detail is the certificate asked for').toBe(commonName);
                        if (typeof body.certificateContent === 'string') expect(isBase64(body.certificateContent), 'certificateContent is base64').toBe(true);
                        if (id === 'archived') expect(body.archived, 'an archived certificate reads archived = true').toBe(true);
                    }
                });

                await test.step('The history and the download conform', async () => {
                    const history = await send(api, 'GET', `/api/v1/certificates/${uuid}/history`);
                    problems.push(conformity(v, testInfo, 'history', history, response('/v1/certificates/{uuid}/history'), rowBug));
                    bodies.push(history.json);

                    const download = await send(api, 'GET', `/api/v1/certificates/${uuid}/raw`, { params: { encoding: 'pem' } });
                    problems.push(conformity(v, testInfo, 'download (raw, pem)', download, response('/v1/certificates/{uuid}/{certificateFormat}'), rowBug));
                    bodies.push(download.json);
                    if (download.status === 200 && typeof (download.json as JsonObject)?.content === 'string') expect(isBase64((download.json as JsonObject).content as string), 'the download content is base64').toBe(true);
                });

                if (ownObject) {
                    const validate = await send(api, 'GET', `/api/v1/certificates/${uuid}/validate`);
                    problems.push(conformity(v, testInfo, 'validate', validate, response('/v1/certificates/{uuid}/validate'), rowBug));
                    bodies.push(validate.json);
                    const chain = await send(api, 'GET', `/api/v1/certificates/${uuid}/chain`);
                    problems.push(conformity(v, testInfo, 'chain', chain, response('/v1/certificates/{uuid}/chain'), rowBug));
                    bodies.push(chain.json);
                }
                expect(problems.filter(Boolean).join('\n'), 'responses that break the published schema').toBe('');
                if (bug) {
                    test.fail(true, knownBug(id, bug, known, bodies));
                    expect(known, `${id} violations of ${bug}`).toEqual([]);
                }
            });
    }
});

test.describe('OpenAPI schema of the detail resources', { tag: tags.api }, () => {
    interface Resource {
        name: string;
        /** How to list its objects (rows carry `uuid`). */
        list: { method: 'GET' | 'POST'; url: string; body?: JsonObject; member?: string };
        /** Detail GETs per row: the OpenAPI path template and the concrete URL. */
        details: Array<{ path: string; url: (row: JsonObject) => string | undefined }>;
        /** Filed bugs of the document that the detail shows: asserted after `test.fail()`. */
        bug?: string | string[];
    }
    const SEARCH = { itemsPerPage: 10, pageNumber: 1, filters: [] };
    const RESOURCES: Resource[] = [
        { name: 'authority', list: { method: 'GET', url: '/api/v1/authorities' }, details: [{ path: '/v1/authorities/{uuid}', url: (r) => `/api/v1/authorities/${r.uuid}` }], bug: 'interfaces#1221' },
        {
            name: 'raProfile',
            list: { method: 'GET', url: '/api/v1/raProfiles' },
            details: [
                { path: '/v1/raProfiles/{raProfileUuid}', url: (r) => `/api/v1/raProfiles/${r.uuid}` },
                { path: '/v1/authorities/{authorityUuid}/raProfiles/{raProfileUuid}', url: (r) => (r.authorityInstanceUuid ? `/api/v1/authorities/${r.authorityInstanceUuid}/raProfiles/${r.uuid}` : undefined) },
            ],
            bug: 'interfaces#1243',
        },
        { name: 'acmeProfile', list: { method: 'GET', url: '/api/v1/acmeProfiles' }, details: [{ path: '/v1/acmeProfiles/{uuid}', url: (r) => `/api/v1/acmeProfiles/${r.uuid}` }] },
        { name: 'credential', list: { method: 'GET', url: '/api/v1/credentials' }, details: [{ path: '/v1/credentials/{uuid}', url: (r) => `/api/v1/credentials/${r.uuid}` }], bug: 'interfaces#1244' },
        { name: 'connector', list: { method: 'GET', url: '/api/v1/connectors' }, details: [{ path: '/v1/connectors/{uuid}', url: (r) => `/api/v1/connectors/${r.uuid}` }], bug: ['core#3151', 'interfaces#1244'] },
        { name: 'group', list: { method: 'GET', url: '/api/v1/groups' }, details: [{ path: '/v1/groups/{uuid}', url: (r) => `/api/v1/groups/${r.uuid}` }] },
        // A list row is a key item; the key detail is addressed by the key the item belongs to (keyWrapperUuid).
        { name: 'key', list: { method: 'POST', url: '/api/v1/keys', body: SEARCH, member: 'cryptographicKeys' }, details: [{ path: '/v1/keys/{uuid}', url: (r) => (r.keyWrapperUuid ? `/api/v1/keys/${r.keyWrapperUuid}` : undefined) }], bug: 'core#3147' },
        { name: 'discovery', list: { method: 'POST', url: '/api/v1/discoveries/list', body: SEARCH, member: 'discoveries' }, details: [{ path: '/v1/discoveries/{uuid}', url: (r) => `/api/v1/discoveries/${r.uuid}` }] },
        { name: 'customAttribute', list: { method: 'GET', url: '/api/v1/attributes/custom' }, details: [{ path: '/v1/attributes/custom/{uuid}', url: (r) => `/api/v1/attributes/custom/${r.uuid}` }] },
        { name: 'oidEntry', list: { method: 'POST', url: '/api/v1/oids/list', body: SEARCH, member: 'oidEntries' }, details: [{ path: '/v1/oids/{oid}', url: (r) => (r.oid ? `/api/v1/oids/${encodeURIComponent(String(r.oid))}` : undefined) }] },
    ];

    async function rowsOfList(api: GuardedApi, l: Resource['list']): Promise<{ status: number; rows?: JsonObject[]; text: string }> {
        const p = await send(api, l.method, l.url, l.body ? { data: l.body } : {});
        const json = p.json as JsonObject | JsonObject[] | undefined;
        const rows = Array.isArray(json) ? json : l.member && json && Array.isArray((json as JsonObject)[l.member]) ? ((json as JsonObject)[l.member] as JsonObject[]) : undefined;
        return { status: p.status, rows, text: p.text };
    }

    for (const r of RESOURCES) {
        test(`the existing ${r.name} detail conforms to the OpenAPI document`,
            testMeta({
                id: 'API-GEN-24', row: r.name, prio: 'P1', issue: ISSUES, needs: 'openapi-document', ...(r.bug ? { bug: r.bug } : {}),
                rule: ['ilm#428: the OpenAPI document is the oracle of the detail shape; read-only on existing objects', 'a SECRET attribute is serialised without data (ResponseAttributeSerializer)', 'the detail of up to 3 existing objects', ...(r.name === 'credential' ? ['the secret attribute is masked: no data'] : [])],
            }),
            async ({ api }, testInfo) => {
                test.setTimeout(WIDE_SWEEP_TEST_MS);
                const v = loadedDocument(testInfo);
                const documented = r.details.filter((d) => v.has(response(d.path)));
                test.skip(!documented.length, `the document has no 200 JSON schema for ${r.details.map((d) => d.path).join(', ')}`);
                for (const d of r.details.filter((x) => !documented.includes(x))) testInfo.annotations.push({ type: 'not-in-document', description: `GET ${d.path} has no 200 JSON schema in the document` });
                const list = await rowsOfList(api, r.list);
                test.skip(list.status === 404, `${r.list.url} answers 404 on this build: the resource is not served here`);
                expect(list.status, `${r.list.url}: ${list.text.slice(0, 160)}`).toBe(200);
                expect(list.rows, `${r.list.url} answers a list${r.list.member ? ` in "${r.list.member}"` : ''}: ${list.text.slice(0, 160)}`).toBeDefined();
                const existing = list.rows!.filter((row) => !hasRunFamilyPrefix(String(row.name ?? row.commonName ?? ''))).slice(0, 3);
                test.skip(!existing.length, `the tier holds no existing ${r.name} object to read`);
                const problems: string[] = [];
                const known: string[] = [];
                const bodies: unknown[] = [];
                const read: string[] = [];
                for (const [i, row] of existing.entries()) {
                    for (const d of documented) {
                        const url = d.url(row);
                        if (!url) continue;
                        const p = await send(api, 'GET', url);
                        problems.push(conformity(v, testInfo, `${r.name} #${i + 1} ${d.path}`, p, response(d.path), r.bug ? { bug: r.bug, known } : undefined));
                        bodies.push(p.json);
                        read.push(url);
                        if (r.name === 'credential' && p.status === 200) {
                            // The secret masking: a SECRET attribute carries no `data` in any content item.
                            const attributes = ((p.json as JsonObject).attributes ?? []) as JsonObject[];
                            for (const a of attributes.filter((x) => String(x?.contentType).toLowerCase() === 'secret')) expect(contentWithData(a), `secret attribute ${String(a.name)} carries no data`).toEqual([]);
                        }
                    }
                }
                expect(read.length, `${r.name}: no listed object gave a detail URL, so no detail was read`).toBeGreaterThan(0);
                expect(problems.filter(Boolean).join('\n'), `${r.name} details that break the published schema`).toBe('');
                if (r.bug) {
                    test.fail(true, knownBug(r.name, r.bug, known, bodies));
                    expect(known, `${r.name} violations of ${bugList(r.bug).join(', ')}`).toEqual([]);
                }
            });
    }

    test('the own group and custom attribute of the certificate seed conform to the OpenAPI document',
        testMeta({ id: 'API-GEN-24', row: 'own', prio: 'P1', issue: ISSUES, needs: 'openapi-document', rule: ['the list item has null customAttributes, the detail the array', 'with their custom attribute content'] }),
        async ({ api, own }, testInfo) => {
            const v = loadedDocument(testInfo);
            const m = await certificateSeedPlan(api, testInfo, own.spec);
            const problems: string[] = [];
            const group = await send(api, 'GET', `/api/v1/groups/${m.groupUuids.a}`);
            problems.push(conformity(v, testInfo, 'own group', group, response('/v1/groups/{uuid}')));
            const attr = await send(api, 'GET', `/api/v1/attributes/custom/${m.attributeUuids.pick}`);
            problems.push(conformity(v, testInfo, 'own custom attribute (list, multi-select)', attr, response('/v1/attributes/custom/{uuid}')));
            expect(problems.filter(Boolean).join('\n')).toBe('');
        });

    test('the current user\'s list views conform to the OpenAPI document',
        testMeta({ id: 'API-GEN-24', row: 'listViews', prio: 'P1', issue: ISSUES, needs: 'openapi-document', rule: ['core#2034 (per-user saved views); the detail of a view is the list item (no GET by uuid)', 'GET /v1/listViews?resource=certificates'] }),
        async ({ api }, testInfo) => {
            const v = loadedDocument(testInfo);
            const p = await send(api, 'GET', '/api/v1/listViews', { params: { resource: 'certificates' } });
            test.skip(p.status === 404, '/v1/listViews answers 404 on this build');
            const problems = conformity(v, testInfo, 'list views', p, response('/v1/listViews'));
            expect(problems, 'list views that break the published schema').toBe('');
        });
});

test.describe('OpenAPI schema of list and search responses', { tag: tags.api }, () => {
    interface Endpoint {
        name: string;
        method: 'GET' | 'POST';
        /** The OpenAPI path template. */
        path: string;
        url: string;
        params?: Record<string, string>;
        /** Filed document bugs every run on this tier shows here (see DOCUMENT_BUGS). */
        bug?: string | string[];
    }
    const SEARCH_BODY = { itemsPerPage: 10, pageNumber: 1, filters: [] };
    // Lists behind a sidebar page (fe-administrator Sidebar) and the dashboard statistics. Side-effect GETs (approvals) are left out.
    const ENDPOINTS: Endpoint[] = [
        { name: 'certificates', method: 'POST', path: '/v1/certificates', url: '/api/v1/certificates' },
        { name: 'keys', method: 'POST', path: '/v1/keys', url: '/api/v1/keys' },
        { name: 'discoveries', method: 'POST', path: '/v1/discoveries/list', url: '/api/v1/discoveries/list' },
        { name: 'auditLogs', method: 'POST', path: '/v1/auditLogs', url: '/api/v1/auditLogs' },
        { name: 'oids', method: 'POST', path: '/v1/oids/list', url: '/api/v1/oids/list' },
        { name: 'locations', method: 'POST', path: '/v1/locations', url: '/api/v1/locations' },
        { name: 'secrets', method: 'POST', path: '/v1/secrets', url: '/api/v1/secrets' },
        { name: 'entities', method: 'POST', path: '/v1/entities/list', url: '/api/v1/entities/list' },
        { name: 'vaults', method: 'POST', path: '/v1/vaults/list', url: '/api/v1/vaults/list', bug: 'interfaces#1221' },
        { name: 'vaultProfiles', method: 'POST', path: '/v1/vaultProfiles/list', url: '/api/v1/vaultProfiles/list' },
        { name: 'groups', method: 'GET', path: '/v1/groups', url: '/api/v1/groups' },
        { name: 'credentials', method: 'GET', path: '/v1/credentials', url: '/api/v1/credentials' },
        { name: 'authorities', method: 'GET', path: '/v1/authorities', url: '/api/v1/authorities', bug: 'interfaces#1221' },
        { name: 'raProfiles', method: 'GET', path: '/v1/raProfiles', url: '/api/v1/raProfiles' },
        { name: 'acmeProfiles', method: 'GET', path: '/v1/acmeProfiles', url: '/api/v1/acmeProfiles' },
        { name: 'scepProfiles', method: 'GET', path: '/v1/scepProfiles', url: '/api/v1/scepProfiles' },
        { name: 'cmpProfiles', method: 'GET', path: '/v1/cmpProfiles', url: '/api/v1/cmpProfiles' },
        { name: 'connectors', method: 'GET', path: '/v1/connectors', url: '/api/v1/connectors', bug: ['core#3151', 'interfaces#1244'] },
        { name: 'users', method: 'GET', path: '/v1/users', url: '/api/v1/users' },
        { name: 'roles', method: 'GET', path: '/v1/roles', url: '/api/v1/roles' },
        { name: 'listViews', method: 'GET', path: '/v1/listViews', url: '/api/v1/listViews', params: { resource: 'certificates' } },
        { name: 'customAttributes', method: 'GET', path: '/v1/attributes/custom', url: '/api/v1/attributes/custom' },
        { name: 'notificationInstances', method: 'GET', path: '/v1/notificationInstances', url: '/api/v1/notificationInstances' },
        { name: 'notificationProfiles', method: 'GET', path: '/v1/notificationProfiles', url: '/api/v1/notificationProfiles' },
        { name: 'complianceProfiles', method: 'GET', path: '/v1/complianceProfiles', url: '/api/v1/complianceProfiles' },
        { name: 'tokens', method: 'GET', path: '/v1/tokens', url: '/api/v1/tokens' },
        { name: 'tokenProfiles', method: 'GET', path: '/v1/tokenProfiles', url: '/api/v1/tokenProfiles' },
        { name: 'triggers', method: 'GET', path: '/v1/workflows/triggers', url: '/api/v1/workflows/triggers' },
        { name: 'statistics', method: 'GET', path: '/v1/statistics', url: '/api/v1/statistics' },
    ];

    for (const e of ENDPOINTS) {
        test(`${e.method} ${e.url} matches the OpenAPI document`,
            testMeta({
                id: 'API-GEN-25', row: e.name, prio: 'P1', issue: ISSUES, needs: 'openapi-document', ...(e.bug ? { bug: e.bug } : {}),
                rule: ['ilm#428 (dates, enums, empty values): the OpenAPI document is the oracle', 'totalPages = ceil(totalItems / itemsPerPage); statistics shape', 'page invariants; every date-time carries a zone designator'],
            }),
            async ({ api }, testInfo) => {
                const v = loadedDocument(testInfo);
                const use = response(e.path, e.method === 'POST' ? 'post' : 'get');
                test.skip(!v.has(use), `the OpenAPI document has no 200 JSON schema for ${e.method} ${e.path}`);
                const p = e.method === 'POST' ? await send(api, 'POST', e.url, { data: SEARCH_BODY }) : e.params ? await send(api, 'GET', e.url, { params: e.params }) : await readAnswer(api, e.url);
                test.skip(p.status === 404, `${e.url} answers 404 on this build: not served here`);
                const known: string[] = [];
                const problem = conformity(v, testInfo, e.name, p, use, e.bug ? { bug: e.bug, known } : undefined);
                const paging = p.status === 200 ? pageProblems(p.json).map((x) => `${e.name}: ${x}`) : [];
                if (e.method === 'POST' && p.status === 200) expect(readJsonOk<JsonObject>(p, e.name).itemsPerPage, 'the requested page size is echoed').toBe(10);
                expect([problem, ...paging].filter(Boolean).join('\n'), `${e.name} breaks the published schema or the page invariants`).toBe('');
                if (e.bug) {
                    test.fail(true, knownBug(e.name, e.bug, known, [p.json]));
                    expect(known, `${e.name} violations of ${bugList(e.bug).join(', ')}`).toEqual([]);
                }
            });
    }
});
