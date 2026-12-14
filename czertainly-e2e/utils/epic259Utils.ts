/** epic259Utils — Epic ilm#259: the `made` fixture (own RA profile on a named adapter, certificates and uploads removed after the test) and shared helpers. */
import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { expect, test as regressionTest } from '../fixtures/regressionFixtures';
import { loadEnv } from './env';
import { adminApi, removeFromInventory, send } from './epicOwnership';
import { recordCleanupFailure, statusOf } from './cleanupLedger';
import { requiredCustomAttributes } from './regression/customAttributes';
import { send as sendGuarded } from './regression/inventory/searchApi';
import { ROUTES, uploadBody } from './regression/inventory/importFixtures';
import { runName } from './regression/ledger/runState';
import { issueOwnCertificate, IssuedCertificate, submitOwnCertificate, waitIssued } from './regression/ownCertificates';
import { recordDerivedKeyOf } from './regression/issuedRecords';
import * as forge from 'node-forge';
import { newKeyPair, sha256Hex } from './regression/pkiBuilders';
import { ApiAnswer, searchCertificates } from './regression/apiReads';
import { opsBase } from './regression/lifecycle/certificateLabels';
import { sendRaw } from './regression/lifecycle/rawAnswers';
import type { GuardedApi } from './regression/guard/types';
import type { JsonObject } from './regression/json';
import { createOwnRaProfileLike, OwnRaProfile, pickHealthyAuthority, RaLike } from './regression/ownRaProfiles';
import { DEFAULT_EJBCA_CONNECTOR, settings } from './regression/run/settings';

export type Adapter = 'ejbca' | 'adcs';
export const ADAPTERS: Adapter[] = ['ejbca', 'adcs'];
export const adapterLabel = (adapter: Adapter): string => (adapter === 'ejbca' ? 'EJBCA-NG (v2)' : 'MS-ADCS-NG (v3)');

const connectorOf = (adapter: Adapter): string => (adapter === 'ejbca' ? DEFAULT_EJBCA_CONNECTOR : settings().adcsConnector);

/** A new own RA profile on the healthy authority of the adapter's connector, or the reason the environment has none. */
async function ownRaProfileOn(api: GuardedApi, spec: string, adapter: Adapter): Promise<OwnRaProfile | { skip: string }> {
    const source = await pickHealthyAuthority(api, { ...process.env, REG_CA_CONNECTORS: connectorOf(adapter) });
    if ('skip' in source) return source;
    return createOwnRaProfileLike(api, spec, `t-${adapter}`, { source, note: `Epic ilm#259: own RA profile on ${source.connectorName}` });
}

/** The certificates of the inventory with this common name (any state). */
export const certificatesNamed = (api: APIRequestContext, commonName: string): Promise<JsonObject[]> =>
    searchCertificates(api, [{ fieldSource: 'property', fieldIdentifier: 'COMMON_NAME', condition: 'EQUALS', value: commonName }]);

/** The certificates of the inventory under the RA profile of this name (any state). */
export const certificatesOfRaProfile = (api: APIRequestContext, raProfileName: string): Promise<JsonObject[]> =>
    searchCertificates(api, [{ fieldSource: 'property', fieldIdentifier: 'RA_PROFILE_NAME', condition: 'EQUALS', value: raProfileName }]);

/** Deletes the certificates; any answer other than 2xx or 404 goes to the cleanup ledger. */
export async function deleteCertificates(admin: APIRequestContext, uuids: string[]): Promise<void> {
    for (const uuid of uuids) {
        const answer = await send(admin, 'DELETE', `/api/v1/certificates/${uuid}`);
        if ((answer.status < 200 || answer.status >= 300) && answer.status !== 404) recordCleanupFailure({ resource: 'certificate', uuid, status: answer.status, message: answer.text.slice(0, 300) });
    }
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
    /** A raw v2 issue; the certificate it creates, if any, is recorded under `name` and removed after the test. */
    postIssue(ra: RaLike, body: JsonObject, name: string): Promise<ApiAnswer>;
    /** A plain upload (`POST /v1/certificates/upload`) of the file; the certificate it creates, if any, is removed with its key after the test. */
    upload(file: Buffer, name: string): Promise<ApiAnswer>;
    /** An upload that must answer 201: the new certificate's uuid. */
    uploadCreated(file: Buffer, name: string): Promise<string>;
    /** A certificate that an upload or import made: removed with its key after the test. */
    trackUpload(uuid: string): void;
    /** A certificate another call created (a successor, a UI issue): recorded when its answer arrives, removed after the test; returns its uuid, if the answer has one. */
    track(answer: ApiAnswer | { status: number; uuid: string; text: string }, name: string, note: string): string | undefined;
}

export const test = regressionTest.extend<{ made: Made }>({
    made: async ({ api, own }, use, testInfo) => {
        const certificates: string[] = [];
        const uploads: string[] = [];
        const grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
        const admin = adminApi(grant, loadEnv());
        const raProfiles: string[] = [];
        const made: Made = {
            admin,
            async raProfile(adapter) {
                const ra = await ownRaProfileOn(api, own.spec, adapter);
                if ('skip' in ra) testInfo.skip(true, ra.skip);
                const profile = ra as OwnRaProfile;
                raProfiles.push(profile.uuid);
                return profile;
            },
            async issue(ra, options) {
                // Submit first and list the uuid before the status check and the wait, so a certificate that ends 'failed' is still deleted.
                const issued = await submitOwnCertificate(api, ra, own.spec, options);
                certificates.push(issued.uuid);
                if (issued.answer.status !== 200) throw new Error(`v2 issue answered ${issued.answer.status}: ${issued.answer.text.slice(0, 300)}`);
                try {
                    await waitIssued(api, issued.uuid, 1); // MUTATION
                } catch (e) {
                    await recordDerivedKeyOf(api, issued.uuid, issued.createdAfter, own.spec).catch(() => undefined);
                    throw e;
                }
                await recordDerivedKeyOf(api, issued.uuid, issued.createdAfter, own.spec);
                return issued;
            },
            async postIssue(ra, body, name) {
                const answer = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates`, body);
                made.track(answer, name, 'Epic ilm#259 raw v2 issue');
                return answer;
            },
            async upload(file, name) {
                const answer = await sendGuarded(api, 'POST', ROUTES.upload, { data: uploadBody(file, await requiredCustomAttributes(api, 'certificates', runName('ca'))) });
                own.probe('certificates', answer, { name, note: 'Epic ilm#259 upload' });
                const uuid = (answer.json as JsonObject | undefined)?.uuid;
                if (typeof uuid === 'string') uploads.push(uuid);
                return answer;
            },
            async uploadCreated(file, name) {
                const answer = await made.upload(file, name);
                expect(answer.status, answer.text.slice(0, 300)).toBe(201);
                return String((answer.json as { uuid: string }).uuid);
            },
            trackUpload: (uuid) => { uploads.push(uuid); },
            track(answer, name, note) {
                const ref = own.probe('certificates', answer, { name, note });
                if (ref) certificates.push(ref.uuid);
                return ref?.uuid;
            },
        };
        try {
            await use(made);
        } finally {
            try {
                for (const uuid of uploads) await removeFromInventory(admin, uuid).catch((e: unknown) => recordCleanupFailure({ resource: 'certificate', name: uuid, status: statusOf(e), message: String(e) }));
                await deleteCertificates(admin, certificates);
                for (const uuid of certificates) console.log(`MUTATION-CHECK after cleanup GET ${uuid} -> ${(await send(admin, 'GET', `/api/v1/certificates/${uuid}`)).status}`); // MUTATION
                for (const uuid of raProfiles) {
                    const answer = await send(admin, 'DELETE', `/api/v1/raProfiles/${uuid}`);
                    if ((answer.status < 200 || answer.status >= 300) && answer.status !== 404) recordCleanupFailure({ resource: 'raProfile', uuid, status: answer.status, message: answer.text.slice(0, 300) });
                }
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
