/**
 * epic363Utils — Epic ilm#363 (unified trusted certificate management): the `kit` fixture (the administrator's context and a Cleanup that removes
 * trust before it deletes the certificates), certificates with any validity, and the trusted-certificate API (v2, and the deprecated v1).
 *
 * The run guard refuses every write to `trustedCertificates` (a platform-level resource), so these tests use the administrator's raw context, as the
 * other Epic tests do, and touch only certificates they uploaded themselves. The one exception is the deployment-bundle certificate, which the
 * tests read and send only requests the platform must refuse (tests/epic/ilm-363/deployment.spec.ts).
 */
import { request as playwrightRequest, test as base, expect, type APIRequestContext } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import * as forge from 'node-forge';
import { loadEnv, type TestEnv } from './env';
import { Cleanup, adminApi, send, sendOk, uploadAndFind, type Json } from './epicOwnership';
import { deleteKeyIfOrphaned, getCertificateKeyUuid } from './keyUtils';
import type { ApiAnswer } from './regression/apiReads';
import { newKeyPair, sha256Hex } from './regression/pkiBuilders';

export const EPIC = '@epic-363';
/** Deterministic API checks: they also run in the nightly regression. */
export const REGRESSION = [EPIC, '@regression'];
/** UI checks, the persona's checks and the probes against the deployment bundle: the Epic workflow only. */
export const EPIC_ONLY = [EPIC];

export const TRUSTED = '/api/v2/trustedCertificates';
export const V1_TRUSTED = '/api/v1/trustedCertificates';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export type Purpose = 'validation' | 'platform';

/** The messages Core answers, word for word (core TrustCandidateValidator, v2 TrustedCertificateServiceImpl, CertificateServiceImpl). */
export const REFUSAL = {
    notX509: 'Certificate is not an X.509 certificate',
    archived: 'Certificate is archived',
    notCa: 'Certificate is not a CA or self-signed certificate',
    expired: 'Certificate has expired',
    underAnHour: 'Certificate must be valid for at least one more hour',
    alreadyTrusted: 'Certificate is already trusted',
    certificateNotFound: 'Certificate not found',
    rowNotFound: 'Trusted certificate not found',
    deployment: 'Platform trust is set in the deployment configuration',
    noPurpose: 'purposes must not be empty',
    exactlyOne: 'Exactly one of certificateUuids and certificateContent must be set',
    notSingleX509: 'Certificate content is not a single X.509 certificate',
    v1NotManaged: 'Platform trust is not managed in this deployment',
    trustedDelete: 'Certificate is trusted. Remove trust first.',
    deploymentDelete: 'Certificate is trusted by the platform through the deployment configuration.',
} as const;

/** The refusal of an inventory delete of a trusted certificate (the single delete names the common name; the bulk delete writes `<empty>` for none). */
export function deleteRefusal(commonName: string, uuid: string, deployment = false): string {
    return `Could not delete certificate ${commonName} with UUID ${uuid}: ${deployment ? REFUSAL.deploymentDelete : REFUSAL.trustedDelete}`;
}

// ---------------------------------------------------------------------------------------------------------------- certificates

export interface Pki {
    cn: string;
    pem: string;
    der: Buffer;
    /** SHA-256 of the DER, lower-case hex: the inventory fingerprint and the v2 row thumbprint. */
    fingerprint: string;
    notAfter: Date;
    keys: forge.pki.rsa.KeyPair;
    cert: forge.pki.Certificate;
}

export interface PkiOptions {
    /** basicConstraints CA with keyCertSign; otherwise an end-entity certificate (self-signed unless `issuer` is given). */
    ca?: boolean;
    issuer?: Pki;
    notBefore?: Date;
    /** Wins over `validFor`. */
    notAfter?: Date;
    /** Milliseconds from now; default one year. */
    validFor?: number;
}

/** An X.509 certificate `CN=<cn>` with a key of its own, SHA-256 signed, with subject and authority key identifiers so a rotated CA is told apart. */
export function pki(cn: string, opts: PkiOptions = {}): Pki {
    const keys = newKeyPair();
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(15))}`;
    const now = Date.now();
    cert.validity.notBefore = opts.notBefore ?? new Date(now - 10 * MINUTE);
    cert.validity.notAfter = opts.notAfter ?? new Date(now + (opts.validFor ?? 365 * DAY));
    const subject = [{ name: 'commonName', value: cn }];
    cert.setSubject(subject);
    cert.setIssuer(opts.issuer ? opts.issuer.cert.subject.attributes : subject);
    const extensions: Array<Record<string, unknown>> = opts.ca
        ? [{ name: 'basicConstraints', cA: true, critical: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true }]
        : [{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, keyEncipherment: true }];
    extensions.push({ name: 'subjectKeyIdentifier' });
    const signer = opts.issuer?.cert ?? cert;
    extensions.push({ name: 'authorityKeyIdentifier', keyIdentifier: signer.generateSubjectKeyIdentifier().getBytes() });
    cert.setExtensions(extensions);
    cert.sign(opts.issuer ? opts.issuer.keys.privateKey : keys.privateKey, forge.md.sha256.create());
    const der = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary');
    return { cn, pem: forge.pki.certificateToPem(cert).replace(/\r\n/g, '\n'), der, fingerprint: sha256Hex(der), notAfter: cert.validity.notAfter, keys, cert };
}

/** A root CA, an intermediate CA under it and a leaf under the intermediate. */
export function hierarchy(name: (suffix: string) => string, opts: { rootSuffix?: string } = {}): { root: Pki; intermediate: Pki; leaf: Pki } {
    const root = pki(name(opts.rootSuffix ?? 'root'), { ca: true });
    const intermediate = pki(name('int'), { ca: true, issuer: root });
    const leaf = pki(name('leaf'), { issuer: intermediate, validFor: 90 * DAY });
    return { root, intermediate, leaf };
}

export const base64 = (text: string | Buffer): string => Buffer.from(text).toString('base64');

// ---------------------------------------------------------------------------------------------------------------- reads

export async function certificateDetail(api: APIRequestContext, uuid: string): Promise<Json> {
    return (await sendOk(api, 'GET', `/api/v1/certificates/${uuid}`)).json as Json;
}

/** The certificate's trust, or undefined when it is not trusted. */
export async function trustOf(api: APIRequestContext, certificateUuid: string): Promise<{ trustedCertificateUuid: string; purposes: Purpose[] } | undefined> {
    return (await certificateDetail(api, certificateUuid)).trust ?? undefined;
}

export const sortedPurposes = (purposes: readonly string[] | undefined): string[] => [...(purposes ?? [])].sort();

/** Polls the stored validation status (revalidation after a trust change is queued, so it is not there at once). */
export async function expectValidationStatus(api: APIRequestContext, uuid: string, expected: string | RegExp, label: string, timeout = 180_000): Promise<void> {
    const poll = expect.poll(async () => String((await certificateDetail(api, uuid)).validationStatus), { message: `${label}: validation status`, timeout, intervals: [3_000] });
    if (typeof expected === 'string') await poll.toBe(expected);
    else await poll.toMatch(expected);
}

/** The platform's certificate settings (read only). */
export async function validationSettings(api: APIRequestContext): Promise<{ enabled?: boolean; expiringThreshold?: number }> {
    return (((await sendOk(api, 'GET', '/api/v1/settings/platform')).json as Json).certificates?.validation ?? {}) as { enabled?: boolean; expiringThreshold?: number };
}

/** The inventory certificates (archived ones too) that match the filters. */
export async function searchInventory(api: APIRequestContext, filters: Json[]): Promise<Json[]> {
    const answer = await sendOk(api, 'POST', '/api/v1/certificates', { itemsPerPage: 100, pageNumber: 1, includeArchived: true, filters });
    return ((answer.json as Json).certificates ?? []) as Json[];
}

export const property = (fieldIdentifier: string, condition: string, value?: unknown): Json => ({
    fieldSource: 'property', fieldIdentifier, condition, ...(value === undefined ? {} : { value }),
});

export async function inventoryByFingerprint(api: APIRequestContext, fingerprint: string): Promise<Json[]> {
    return searchInventory(api, [property('FINGERPRINT', 'EQUALS', fingerprint)]);
}

// ---------------------------------------------------------------------------------------------------------------- v2 API

export interface BulkItem { reference: string; uuid?: string; success: boolean; message?: string }

export const add = (api: APIRequestContext, body: unknown): Promise<ApiAnswer> => send(api, 'POST', TRUSTED, body);
export const addByUuids = (api: APIRequestContext, certificateUuids: string[], purposes: Purpose[] = ['validation']): Promise<ApiAnswer> =>
    add(api, { certificateUuids, purposes });
export const addByFile = (api: APIRequestContext, file: string | Buffer, purposes: Purpose[] = ['validation']): Promise<ApiAnswer> =>
    add(api, { certificateContent: base64(file), purposes });
export const update = (api: APIRequestContext, uuids: string[], purposes: Purpose[]): Promise<ApiAnswer> => send(api, 'PATCH', TRUSTED, { uuids, purposes });
export const remove = (api: APIRequestContext, uuids: string[]): Promise<ApiAnswer> => send(api, 'DELETE', TRUSTED, { uuids });
export const platform = async (api: APIRequestContext): Promise<Json> => (await sendOk(api, 'GET', `${TRUSTED}/platform`)).json as Json;

export function bulkItems(answer: ApiAnswer): BulkItem[] {
    expect(answer.status, `the bulk call answers 200: ${answer.text.slice(0, 500)}`).toBe(200);
    return (((answer.json as Json)?.items ?? []) as BulkItem[]);
}

/** The result item of a reference (a certificate or row uuid as sent, or the SHA-256 fingerprint of an uploaded file). */
export function itemOf(answer: ApiAnswer, reference: string): BulkItem {
    const item = bulkItems(answer).find((i) => i.reference.toLowerCase() === reference.toLowerCase());
    if (!item) throw new Error(`no result item for ${reference} in ${answer.text.slice(0, 500)}`);
    return item;
}

export function expectSucceeded(answer: ApiAnswer, reference: string, label: string): BulkItem {
    const item = itemOf(answer, reference);
    expect(item, `${label}: succeeded`).toMatchObject({ success: true });
    return item;
}

export function expectRefusedItem(answer: ApiAnswer, reference: string, message: string, label: string): void {
    expect(itemOf(answer, reference), `${label}: refused with its reason`).toMatchObject({ success: false, message });
}

/** Adds every certificate with the purposes and returns the trust row uuid of each, by certificate uuid. */
export async function trust(api: APIRequestContext, certificateUuids: string[], purposes: Purpose[] = ['validation']): Promise<Record<string, string>> {
    const answer = await addByUuids(api, certificateUuids, purposes);
    const rows: Record<string, string> = {};
    for (const uuid of certificateUuids) {
        const item = expectSucceeded(answer, uuid, `trust ${uuid}`);
        expect(item.uuid, `trust ${uuid}: the answer names the trust row`).toBeTruthy();
        rows[uuid] = String(item.uuid);
    }
    return rows;
}

export interface ListRequest { filters?: Json[]; itemsPerPage?: number; pageNumber?: number; sort?: Json }

export async function listTrusted(api: APIRequestContext, request: ListRequest = {}): Promise<{ items: Json[]; totalItems: number; totalPages: number; pageNumber: number; itemsPerPage: number }> {
    const answer = await sendOk(api, 'POST', `${TRUSTED}/list`, { filters: [], itemsPerPage: 100, pageNumber: 1, ...request });
    return answer.json as { items: Json[]; totalItems: number; totalPages: number; pageNumber: number; itemsPerPage: number };
}

/** The trusted-certificate filter on the subject: every name of one test contains its prefix, so the shared list shows only that test's rows. */
export const subjectContains = (prefix: string): Json => property('TRUSTED_CERTIFICATE_SUBJECT_DN', 'CONTAINS', prefix);

export async function ownRows(api: APIRequestContext, prefix: string, extra: Json[] = [], request: Omit<ListRequest, 'filters'> = {}): Promise<Json[]> {
    return (await listTrusted(api, { ...request, filters: [subjectContains(prefix), ...extra] })).items;
}

// ---------------------------------------------------------------------------------------------------------------- inventory delete and archive

/** The asynchronous bulk delete: answers at once, deletes in the background. */
export async function bulkDelete(api: APIRequestContext, uuids: string[]): Promise<void> {
    const answer = await send(api, 'POST', '/api/v1/certificates/delete', { uuids });
    expect(answer.status, `the bulk delete is accepted: ${answer.text.slice(0, 300)}`).toBe(200);
}

/** Waits until the certificate is gone from the inventory (404). */
export async function expectGone(api: APIRequestContext, uuid: string, label: string, timeout = 90_000): Promise<void> {
    await expect.poll(async () => (await send(api, 'GET', `/api/v1/certificates/${uuid}`)).status, { message: `${label} is deleted`, timeout, intervals: [3_000] }).toBe(404);
}

/** The certificate's event history, newest first as Core serves it. */
export async function certificateHistory(api: APIRequestContext, uuid: string): Promise<Json[]> {
    const body = (await sendOk(api, 'GET', `/api/v1/certificates/${uuid}/history`)).json as Json;
    return (Array.isArray(body) ? body : (body.items ?? [])) as Json[];
}

/** A failed delete in the history whose message ends with the reason. */
export async function expectFailedDeleteInHistory(api: APIRequestContext, uuid: string, reason: string, label: string): Promise<void> {
    await expect.poll(async () => (await certificateHistory(api, uuid)).some((e) => e.event === 'Delete Certificate' && e.status === 'FAILED' && String(e.message ?? '').endsWith(reason)), {
        message: `${label}: a failed delete with "${reason}" in the history`, timeout: 60_000, intervals: [3_000],
    }).toBe(true);
}

export const archive = (api: APIRequestContext, uuid: string): Promise<ApiAnswer> => sendOk(api, 'PATCH', `/api/v1/certificates/${uuid}/archive`);
export const bulkArchive = (api: APIRequestContext, uuids: string[]): Promise<ApiAnswer> => sendOk(api, 'PATCH', '/api/v1/certificates/archive', uuids);

// ---------------------------------------------------------------------------------------------------------------- audit log

/** The audit entries of the trusted-certificate resource from the last 15 minutes whose record names one of the uuids (an entry is published asynchronously). */
export async function trustAuditEntries(api: APIRequestContext, uuids: string[]): Promise<Json[]> {
    const answer = await sendOk(api, 'POST', '/api/v1/auditLogs', {
        itemsPerPage: 200, pageNumber: 1,
        filters: [property('AUDIT_LOG_RESOURCE', 'EQUALS', 'trustedCertificates'), property('AUDIT_LOG_TIMESTAMP', 'IN_PAST', 'PT15M')],
    });
    const items = ((answer.json as Json).items ?? []) as Json[];
    return items.filter((entry) => {
        const text = JSON.stringify(entry).toLowerCase();
        return uuids.some((uuid) => text.includes(uuid.toLowerCase()));
    });
}

// ---------------------------------------------------------------------------------------------------------------- cleanup

/**
 * Removes the trust of the test's certificates before the Cleanup deletes them (a trusted certificate cannot be deleted). Certificates
 * are known by uuid, or by fingerprint when a request made them (an add by file).
 */
export class TrustWatch {
    private readonly uuids = new Set<string>();
    private readonly fingerprints = new Set<string>();

    constructor(private readonly admin: APIRequestContext, cleanup: Cleanup, label: string) {
        cleanup.addBeforeCertificates('trust', label, () => this.removeAll());
    }

    certificate(uuid: string): void {
        this.uuids.add(uuid);
    }

    fingerprint(fingerprint: string): void {
        this.fingerprints.add(fingerprint);
    }

    private async removeAll(): Promise<void> {
        for (const fingerprint of this.fingerprints) {
            for (const row of await inventoryByFingerprint(this.admin, fingerprint)) this.uuids.add(String(row.uuid));
        }
        const failures: string[] = [];
        for (const uuid of this.uuids) {
            const detail = await send(this.admin, 'GET', `/api/v1/certificates/${uuid}`);
            if (detail.status === 404) continue;
            if (detail.status !== 200) {
                failures.push(`${uuid}: detail answered ${detail.status}`);
                continue;
            }
            const row = (detail.json as Json).trust?.trustedCertificateUuid as string | undefined;
            if (!row) continue;
            const answer = await remove(this.admin, [row]);
            const item = (((answer.json as Json)?.items ?? []) as BulkItem[])[0];
            if (answer.status !== 200 || !item || (!item.success && item.message !== REFUSAL.rowNotFound)) {
                failures.push(`${uuid}: removing trust row ${row} answered ${answer.status} ${answer.text.slice(0, 300)}`);
            }
        }
        if (failures.length) throw new Error(`trust could not be removed: ${failures.join('; ')}`);
    }
}

/**
 * Deletes the requester's notifications about these certificates (bulk-delete refusals), except those named in `existing` (made before the test,
 * for a certificate other runs also use); a failed delete goes to the cleanup like any step.
 */
export function notificationCleanup(admin: APIRequestContext, cleanup: Cleanup, label: string, certificateUuids: () => string[], existing: ReadonlySet<string> = new Set()): void {
    cleanup.add('notification', label, async () => {
        const uuids = (await refusalNotifications(admin, certificateUuids())).map((n) => String(n.uuid)).filter((uuid) => !existing.has(uuid));
        if (uuids.length) await sendOk(admin, 'DELETE', '/api/v1/notifications', uuids);
    });
}

/** The requester's notifications whose message names one of the certificates, read and unread. */
export async function refusalNotifications(api: APIRequestContext, certificateUuids: string[]): Promise<Json[]> {
    const found: Json[] = [];
    for (let page = 1; page <= 50; page++) {
        const body = (await sendOk(api, 'GET', `/api/v1/notifications?unread=false&itemsPerPage=100&pageNumber=${page}`)).json as Json;
        for (const n of (body.items ?? []) as Json[]) {
            if (certificateUuids.some((uuid) => String(n.message ?? '').includes(uuid) || String(n.detail ?? '').includes(uuid))) found.push(n);
        }
        if (page >= Number(body.totalPages ?? 1)) break;
    }
    return found;
}

// ---------------------------------------------------------------------------------------------------------------- the fixture

export interface Kit {
    env: TestEnv;
    /** The administrator's context (the smoke user). */
    admin: APIRequestContext;
    cleanup: Cleanup;
    trustWatch: TrustWatch;
    /** The name prefix of this test: every certificate it makes is `<prefix>-<suffix>.example.test`, so a subject filter on it finds them all. */
    prefix: string;
    name(suffix: string): string;
    /** Uploads as the administrator, waits until it is in the inventory and returns its uuid; trust and certificate are removed after the test. */
    upload(cert: Pki): Promise<string>;
    /** A certificate a trust request may store (an add by file): looked up by fingerprint and removed after the test. */
    expectMaybeStored(cert: Pki): void;
    /**
     * A certificate the test deletes itself: the cleanup no longer expects it in the inventory (it still removes it if the delete was wrongly
     * refused), and its key, which Core keeps after the delete, is removed after the test when nothing else uses it.
     */
    willDelete(uuid: string): Promise<void>;
}

/** A short, run-unique name prefix (a common name holds 64 characters at most): `e363-<label>-<time><random>`. */
function testPrefix(label: string): string {
    return `e363-${label}-${Date.now().toString(36)}${randomBytes(3).toString('hex')}`.toLowerCase();
}

async function openKit(label: string): Promise<{ kit: Kit; close: () => Promise<void> }> {
    const env = loadEnv();
    const grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    const admin = adminApi(grant, env);
    const cleanup = new Cleanup();
    const trustWatch = new TrustWatch(admin, cleanup, label);
    const prefix = testPrefix(label);
    const startedAt = new Date(Date.now() - MINUTE);
    const fingerprints = new Map<string, string>();
    const kit: Kit = {
        env,
        admin,
        cleanup,
        trustWatch,
        prefix,
        name: (suffix) => `${prefix}-${suffix}.example.test`,
        async upload(cert) {
            const uuid = await uploadAndFind(admin, admin, cleanup, { pem: cert.pem, fingerprint: cert.fingerprint });
            trustWatch.certificate(uuid);
            fingerprints.set(uuid, cert.fingerprint);
            return uuid;
        },
        expectMaybeStored(cert) {
            cleanup.certificate(cert.fingerprint);
            trustWatch.fingerprint(cert.fingerprint);
        },
        async willDelete(uuid) {
            const fingerprint = fingerprints.get(uuid);
            if (fingerprint) cleanup.expectStored(fingerprint, false);
            const keyUuid = await getCertificateKeyUuid(admin, uuid);
            if (keyUuid) cleanup.add('key', keyUuid, () => deleteKeyIfOrphaned(admin, keyUuid, startedAt));
        },
    };
    const close = async (): Promise<void> => {
        try {
            await cleanup.run(admin);
        } finally {
            await admin.dispose();
            await grant.dispose();
        }
    };
    return { kit, close };
}

/** `kit`: one per test, its objects removed after the test whatever its result (failures go to the cleanup ledger, which fails the run). */
export const test = base.extend<{ kit: Kit }>({
    kit: async ({}, use, testInfo) => {
        const label = (/^(#?[A-Za-z0-9]+)/.exec(testInfo.title)?.[1] ?? 't').replace('#', 's').toLowerCase();
        const { kit, close } = await openKit(label);
        try {
            await use(kit);
        } finally {
            await close();
        }
    },
});

export { expect };
