/**
 * epic259Utils — Epic ilm#259 (certificate types): an own RA profile on a named authority connector, and the reads the type scenarios share.
 * WHY: the run's RA profile (`ownRaProfile`) is on whichever CA is healthy first; the scenarios need the EJBCA-NG (v2) and the MS-ADCS-NG (v3) adapter on purpose.
 * HOW: copy an enabled RA profile of a connected authority of that connector into an own one, as the regression fixtures do.
 */
import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { test as regressionTest } from '../fixtures/regressionFixtures';
import { loadEnv } from './env';
import { adminApi, removeFromInventory, send } from './epicOwnership';
import { recordCleanupFailure, statusOf } from './cleanupLedger';
import { send as sendGuarded } from './regression/inventory/searchApi';
import { ROUTES, uploadBody } from './regression/inventory/importFixtures';
import { listProviderRules } from './regression/platform/complianceProfiles';
import { connectorVersion, listConnectors } from './regression/platform/connectorApi';
import type { AttributeDefinition } from './regression/platform/cryptoAlgorithmCases';
import { requestAttributesFrom, requiredCustomAttributes } from './regression/customAttributes';
import { runName } from './regression/ledger/runState';
import { issueOwnCertificate, IssuedCertificate } from './regression/ownCertificates';
import * as forge from 'node-forge';
import { newKeyPair, sha256Hex } from './regression/pkiBuilders';
import { ApiAnswer, apiJson } from './regression/apiReads';
import { opsBase } from './regression/lifecycle/certificateLabels';
import { sendRaw } from './regression/lifecycle/rawAnswers';
import type { GuardedApi } from './regression/guard/types';
import type { JsonObject } from './regression/json';
import { rowsOf } from './regression/json';
import { createOwnRaProfileLike, OwnRaProfile, RaLike } from './regression/ownRaProfiles';
import { hasRunFamilyPrefix } from './regression/run/runId';
import { DEFAULT_EJBCA_CONNECTOR, settings } from './regression/run/settings';

export type Adapter = 'ejbca' | 'adcs';

export const connectorOf = (adapter: Adapter): string => (adapter === 'ejbca' ? DEFAULT_EJBCA_CONNECTOR : settings().adcsConnector);

/** A new own RA profile on a connected authority of the adapter's connector; undefined when the environment has none. */
export async function ownRaProfileOn(api: GuardedApi, spec: string, adapter: Adapter): Promise<OwnRaProfile | undefined> {
    const connectorName = connectorOf(adapter);
    const authorities = await apiJson<JsonObject[]>(api, 'GET', '/api/v1/authorities');
    const onConnector = authorities.filter((a) => a.connectorName === connectorName && a.status === 'connected' && !hasRunFamilyPrefix(String(a.name)));
    const raProfiles = await apiJson<JsonObject[]>(api, 'GET', '/api/v1/raProfiles');
    const source = raProfiles.find((r) => r.enabled === true && !hasRunFamilyPrefix(String(r.name)) && onConnector.some((a) => a.uuid === r.authorityInstanceUuid));
    if (!source) return undefined;
    return createOwnRaProfileLike(api, spec, `t-${adapter}`, {
        source: { uuid: String(source.uuid), authorityUuid: String(source.authorityInstanceUuid) },
        note: `Epic ilm#259: own RA profile on ${connectorName}`,
    });
}

/** The certificates of the inventory with this common name (any state). */
export async function certificatesNamed(api: APIRequestContext, commonName: string): Promise<JsonObject[]> {
    const body = await apiJson<JsonObject>(api, 'POST', '/api/v1/certificates', {
        itemsPerPage: 50, pageNumber: 1,
        filters: [{ fieldSource: 'property', fieldIdentifier: 'COMMON_NAME', condition: 'EQUALS', value: commonName }],
    });
    return rowsOf(body.certificates);
}

/** The certificates of the inventory under the RA profile of this name (any state). */
export async function certificatesOfRaProfile(api: APIRequestContext, raProfileName: string): Promise<JsonObject[]> {
    const body = await apiJson<JsonObject>(api, 'POST', '/api/v1/certificates', {
        itemsPerPage: 50, pageNumber: 1,
        filters: [{ fieldSource: 'property', fieldIdentifier: 'RA_PROFILE_NAME', condition: 'EQUALS', value: raProfileName }],
    });
    return rowsOf(body.certificates);
}

type IssueOptions = Parameters<typeof issueOwnCertificate>[3];

/** What a test of this Epic creates; removed in reverse order after the test, whatever its result. */
export interface Made {
    /** The administrator's context, for objects the run guard does not know as its own (an uploaded CVC certificate has no run-prefixed name). */
    admin: APIRequestContext;
    /** A new own RA profile on the adapter; the test is skipped when the environment has no such authority. */
    raProfile(adapter: Adapter): Promise<OwnRaProfile>;
    /** A certificate issued through the RA profile with an external CSR, waited until issued. */
    issue(ra: RaLike, options?: IssueOptions): Promise<IssuedCertificate>;
    /** A raw v2 issue; the certificate it creates, if any, is removed after the test. */
    postIssue(ra: RaLike, body: JsonObject): Promise<ApiAnswer>;
    /** A plain upload (`POST /v1/certificates/upload`) of the file; the certificate it creates, if any, is removed with its key after the test. */
    upload(file: Buffer, name: string): Promise<ApiAnswer>;
    /** A certificate that an upload or import made: removed with its key after the test. */
    trackUpload(uuid: string): void;
    /** A certificate or RA profile the test created by other means. */
    track(kind: 'certificate' | 'raProfile', uuid: string, authorityUuid?: string): void;
}

export const test = regressionTest.extend<{ made: Made }>({
    made: async ({ api, own }, use, testInfo) => {
        const certificates: string[] = [];
        const uploads: string[] = [];
        const grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
        const admin = adminApi(grant, loadEnv());
        const raProfiles: Array<{ uuid: string; authorityUuid: string }> = [];
        const made: Made = {
            admin,
            async raProfile(adapter) {
                const ra = await ownRaProfileOn(api, own.spec, adapter);
                if (!ra) testInfo.skip(true, `no connected ${connectorOf(adapter)} authority with an enabled RA profile`);
                raProfiles.push({ uuid: ra!.uuid, authorityUuid: ra!.authorityUuid });
                return ra!;
            },
            async issue(ra, options) {
                const issued = await issueOwnCertificate(api, ra, own.spec, options);
                certificates.push(issued.uuid);
                return issued;
            },
            async postIssue(ra, body) {
                const answer = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates`, body);
                const uuid = (answer.json as JsonObject | undefined)?.uuid;
                if (typeof uuid === 'string') certificates.push(uuid);
                return answer;
            },
            async upload(file, name) {
                const answer = await sendGuarded(api, 'POST', ROUTES.upload, { data: uploadBody(file, await requiredCustomAttributes(api, 'certificates', runName('ca'))) });
                own.probe('certificates', answer, { name, note: 'Epic ilm#259 upload' });
                const uuid = (answer.json as JsonObject | undefined)?.uuid;
                if (typeof uuid === 'string') uploads.push(uuid);
                return answer;
            },
            trackUpload: (uuid) => { uploads.push(uuid); },
            track(kind, uuid, authorityUuid) {
                if (kind === 'certificate') certificates.push(uuid);
                else raProfiles.push({ uuid, authorityUuid: authorityUuid! });
            },
        };
        try {
            await use(made);
        } finally {
            try {
                for (const uuid of uploads) await removeFromInventory(admin, uuid).catch((e: unknown) => recordCleanupFailure({ resource: 'certificate', name: uuid, status: statusOf(e), message: String(e) }));
                for (const uuid of certificates) await send(admin, 'DELETE', `/api/v1/certificates/${uuid}`);
                for (const ra of raProfiles) await send(admin, 'DELETE', `/api/v1/raProfiles/${ra.uuid}`);
            } finally {
                await grant.dispose();
            }
        }
    },
});

/** A self-signed X.509 certificate whose subject is `O=QA` and has no common name, as PEM and its DER bytes. */
export function certificateWithoutCommonName(): { pem: string; der: Buffer; fingerprint: string } {
    const keys = newKeyPair();
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(15))}`;
    cert.validity.notBefore = new Date(Date.now() - 60_000);
    cert.validity.notAfter = new Date(Date.now() + 30 * 24 * 3600 * 1000);
    cert.setSubject([{ name: 'organizationName', value: 'QA' }]);
    cert.setIssuer([{ name: 'organizationName', value: 'QA' }]);
    cert.sign(keys.privateKey, forge.md.sha256.create());
    const der = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary');
    return { pem: forge.pki.certificateToPem(cert), der, fingerprint: sha256Hex(der) };
}

/** The `cus_key_length` rule of a connected x509 compliance provider with its attributes set to "Equals `length`"; undefined when no provider offers it. */
export async function keyLengthRule(api: GuardedApi, length: number): Promise<{ ref: { ruleUuid: string; connectorUuid: string; kind: string }; attributes: JsonObject[] } | undefined> {
    for (const connector of (await listConnectors(api)).filter((c) => c.status === 'connected')) {
        const groups = ((await connectorVersion(api, connector.uuid)).detail?.functionGroups ?? []) as JsonObject[];
        const offersX509 = groups.some((g) => (g.functionGroupCode === 'complianceProvider' || g.code === 'complianceProvider') && ((g.kinds ?? []) as string[]).includes('x509'));
        if (!offersX509) continue;
        const rule = (await listProviderRules(api, { connectorUuid: connector.uuid, kind: 'x509' })).find((r) => String(r.name) === 'cus_key_length');
        if (!rule) continue;
        const defs = (rule.attributes ?? []) as AttributeDefinition[];
        const values: Record<string, unknown> = {};
        for (const d of defs) {
            if (/condition/i.test(d.name)) values[d.name] = (d.content ?? []).find((o) => String(o.reference ?? o.data).toLowerCase() === 'equals')?.data ?? 'Equals';
            else if (/length|value/i.test(d.name) || /integer/i.test(String(d.contentType))) values[d.name] = length;
        }
        return { ref: { ruleUuid: String(rule.uuid), connectorUuid: connector.uuid, kind: 'x509' }, attributes: requestAttributesFrom(defs, values, String(length)) };
    }
    return undefined;
}
