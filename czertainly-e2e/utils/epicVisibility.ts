/**
 * epicVisibility — helpers of the Epic ilm#367 tests: the personas (a role with the permissions of one scenario, assigned to the
 * dedicated restricted account), certificates with owner and groups, the allowed-actions request.
 * WHY: every scenario needs another set of grants on the same account; the role is made, assigned and waited for here, and the account's own
 * roles are put back after each test, before the test's roles are deleted.
 * HOW: the restricted account's context renews its token like the Epic accounts' ones; every object goes into the test's Cleanup.
 */

import { APIRequestContext } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TestEnv } from './env';
import { openAuthenticatedApiContext } from './auth/apiContext';
import { RENEW_MARGIN_MS, renewingContext } from './auth/renewingContext';
import { requiredCustomAttributes } from './regression/customAttributes';
import { PermissionDocument, permissionBody } from './regression/rbac/authApi';
import { Profile, parseProfile } from './regression/rbac/identities';
import { certificate, Identity } from './regression/inventory/importFixtures';
import * as forge from 'node-forge';
import { newKeyMaterial, newKeyPair, sha256Hex } from './regression/pkiBuilders';
import { signingOperationAttributes } from './timestamping/provision/attributes';
import { Cleanup, Json, createSoftwareTokenProfile, send, sendOk, upload, uploadAndFind, waitForCertificate, waitUntil } from './epicOwnership';
import { SOFT_PROVIDER, schemaRequestAttribute } from './regression/protocols/protocolCa';
import { ApiAnswer } from './regression/apiReads';
import { createRaProfile, deleteRaProfile } from './raProfileUtils';
import { readSmokeState } from './smokeState';

export type Keys = ReturnType<typeof newKeyMaterial>;
export { newKeyMaterial };

/**
 * The personas' own account (EPIC_USER_P_USERNAME / _PASSWORD); the test fails with the missing variable named.
 * The personas re-role it, so it must be shared with nobody: not the nightly regression's REG_RESTRICTED_* account (the nightly uses it only
 * when its own run created the ILM user, and every sign-in here created it again: 27 tests skipped, 2026-12-01), and not the Epic accounts
 * U, V and R, whose roles the ilm#364 tests rely on.
 */
export function restrictedCredentials(env: NodeJS.ProcessEnv = process.env): { username: string; password: string } {
    const username = env.EPIC_USER_P_USERNAME?.trim() ?? '';
    const password = env.EPIC_USER_P_PASSWORD ?? '';
    const missing = [!username && 'EPIC_USER_P_USERNAME', !password && 'EPIC_USER_P_PASSWORD'].filter(Boolean).join(' and ');
    if (missing) throw new Error(`${missing} ${missing.includes(' and ') ? 'are' : 'is'} required: the account the personas of this Epic are assigned to`);
    const taken = ['REG_RESTRICTED_USERNAME', 'EPIC_USER_U_USERNAME', 'EPIC_USER_V_USERNAME', 'EPIC_USER_R_USERNAME', 'SMOKE_USERNAME']
        .find((name) => (env[name] ?? '').trim().toLowerCase() === username.toLowerCase());
    if (taken) throw new Error(`EPIC_USER_P_USERNAME is also ${taken}: the personas re-role their account, so it must be theirs alone`);
    return { username, password };
}

/** An API context that acts as the restricted account and renews its token; `grant` must stay open while it is used. */
export function restrictedApi(grant: APIRequestContext, env: TestEnv): APIRequestContext {
    const credentials = restrictedCredentials();
    return renewingContext(() => openAuthenticatedApiContext(grant, { ...env, ...credentials }, { minLifetimeMs: RENEW_MARGIN_MS }));
}

export async function readProfileOf(api: APIRequestContext): Promise<Profile> {
    return parseProfile((await sendOk(api, 'GET', '/api/v1/auth/profile')).json);
}

export interface Named { uuid: string; name: string }

export async function createRole(admin: APIRequestContext, cleanup: Cleanup, name: string, doc: PermissionDocument): Promise<Named> {
    const created = await sendOk(admin, 'POST', '/api/v1/roles', {
        name, description: 'Epic test persona', customAttributes: await requiredCustomAttributes(admin, 'roles', name),
    });
    const uuid = (created.json as Json).uuid as string;
    cleanup.add('role', name, () => sendOk(admin, 'DELETE', `/api/v1/roles/${uuid}`));
    await sendOk(admin, 'POST', `/api/v1/roles/${uuid}/permissions`, permissionBody(doc));
    return { uuid, name };
}

/** The resource-level actions a profile must report for the document before a test relies on it (object grants are not part of it). */
function reflects(profile: Profile, roleUuids: string[], doc: PermissionDocument | undefined): boolean {
    const held = profile.roles.map((r) => r.uuid).sort();
    if (held.length !== roleUuids.length || !roleUuids.slice().sort().every((u, i) => u === held[i])) return false;
    if (!doc || doc.allowAllResources) return true;
    return (doc.resources ?? []).every((r) => {
        if (!r.actions?.length) return true;
        const reported = profile.allowedActions.find((a) => a.resource === r.name)?.actions ?? [];
        return r.actions.every((a) => reported.includes(a));
    });
}

const RESTORE_ATTEMPTS = 3;

/**
 * The restricted account, whose roles a test replaces with its persona's and puts back afterwards.
 * The account's own roles are written to a file before the first change and the file is removed only when the restore is confirmed (the profile
 * reflects the roles again): a restore that failed is retried, then fails the test, and `open` of the next test or worker restores from the file
 * first, so a half-restored account is never read as the next baseline.
 */
export class Persona {
    private original: string[] | undefined;
    readonly api: APIRequestContext;

    private constructor(private readonly admin: APIRequestContext, readonly userUuid: string, api: APIRequestContext, private readonly created: boolean) {
        this.api = api;
    }

    private get pendingFile(): string {
        return path.join(os.tmpdir(), `epic-persona-original-${this.userUuid}.json`);
    }

    /** The account's ILM user: the one that exists, or a new enabled one that `dispose` removes (the regression suite removes its own the same way). */
    static async open(admin: APIRequestContext, grant: APIRequestContext, env: TestEnv): Promise<Persona> {
        const { username } = restrictedCredentials();
        const existing = ((await sendOk(admin, 'GET', '/api/v1/users')).json as Json[]).find((u) => String(u.username).toLowerCase() === username.toLowerCase());
        if (existing) {
            const persona = new Persona(admin, String(existing.uuid), restrictedApi(grant, env), false);
            await persona.finishUnconfirmedRestore();
            return persona;
        }
        const created = await sendOk(admin, 'POST', '/api/v1/users', {
            username, firstName: 'QA', lastName: 'Persona', email: `${username}@example.test`, enabled: true,
            description: 'Epic test account of the personas', groupUuids: [],
            customAttributes: await requiredCustomAttributes(admin, 'users', username),
        });
        return new Persona(admin, String((created.json as Json).uuid), restrictedApi(grant, env), true);
    }

    /** A restore of an earlier test or worker that could not be confirmed: its file holds the account's own roles, which are put back before anything reads the account as a baseline. */
    private async finishUnconfirmedRestore(): Promise<void> {
        if (!fs.existsSync(this.pendingFile)) return;
        this.original = JSON.parse(fs.readFileSync(this.pendingFile, 'utf8')) as string[];
        await this.restore();
    }

    /** Removes the user `open` made; roles are put back first. */
    async dispose(): Promise<void> {
        try {
            await this.restore();
        } finally {
            await this.api.dispose();
            if (this.created) await sendOk(this.admin, 'DELETE', `/api/v1/users/${this.userUuid}`);
        }
    }

    private async setRoles(roleUuids: string[], doc?: PermissionDocument, timeoutMs = 60_000): Promise<Profile> {
        // the platform's gateway answers 502 now and then (seen in a three-run, 2026-12-02); replacing the roles is idempotent, so a gateway error is sent again
        for (let attempt = 1; ; attempt++) {
            const answer = await send(this.admin, 'PATCH', `/api/v1/users/${this.userUuid}/roles`, roleUuids);
            if (answer.status >= 200 && answer.status < 300) break;
            if (![502, 503, 504].includes(answer.status) || attempt === 3) throw new Error(`PATCH roles of the restricted account answered ${answer.status}: ${answer.text.slice(0, 300)}`);
        }
        let last: Profile | undefined;
        await waitUntil(async () => {
            last = await readProfileOf(this.api);
            return reflects(last, roleUuids, doc);
        }, `the profile of the restricted account reflects its roles ${roleUuids.join(', ') || '(none)'}`, timeoutMs);
        return last as Profile;
    }

    /** The account's own roles, read once before the first change and kept until `restore` has confirmed them again. */
    private async remember(): Promise<void> {
        if (this.original !== undefined) return;
        this.original = ((await sendOk(this.admin, 'GET', `/api/v1/users/${this.userUuid}/roles`)).json as Json[]).map((r) => String(r.uuid));
        fs.writeFileSync(this.pendingFile, JSON.stringify(this.original));
    }

    /** Makes the role of the document the account's only role and waits until its profile reflects it; returns that profile. */
    async become(cleanup: Cleanup, name: string, doc: PermissionDocument): Promise<Profile> {
        await this.remember();
        const role = await createRole(this.admin, cleanup, name, doc);
        return this.setRoles([role.uuid], doc);
    }

    /** No role at all, as a user whose only access is what objects give it; waits until the profile shows no role. */
    async becomeRoleless(): Promise<Profile> {
        await this.remember();
        return this.setRoles([]);
    }

    /**
     * The account's own roles again; call before the cleanup deletes the test's roles. Tried up to three times; when the profile still does not
     * show them, this throws (the test fails) and the roles stay remembered for the next `open`.
     */
    async restore(): Promise<void> {
        if (this.original === undefined) return;
        const roles = this.original;
        const errors: string[] = [];
        for (let attempt = 1; attempt <= RESTORE_ATTEMPTS; attempt++) {
            try {
                await this.setRoles(roles, undefined, 45_000);
                this.original = undefined;
                fs.rmSync(this.pendingFile, { force: true });
                return;
            } catch (error) {
                errors.push(`attempt ${attempt}: ${(error as Error).message}`);
            }
        }
        throw new Error(`The restricted account's own roles [${roles.join(', ') || 'none'}] could not be restored, so the account is not a baseline for any other test: ${errors.join('; ')}`);
    }
}

/** A certificate uploaded by the administrator without an owner, in the groups given, and removed by the cleanup. */
export async function uploadCertificate(
    admin: APIRequestContext, cleanup: Cleanup, keys: Keys, cn: string, opts: { groups?: string[]; ownerUuid?: string } = {},
): Promise<{ uuid: string; cn: string; identity: Identity }> {
    const identity = certificate(cn, { keys });
    const uuid = await uploadAndFind(admin, admin, cleanup, identity);
    await sendOk(admin, 'PATCH', `/api/v1/certificates/${uuid}`, { ownerUuid: opts.ownerUuid ?? '', groupUuids: opts.groups ?? [] });
    return { uuid, cn, identity };
}

export const allowedActions = (api: APIRequestContext, resource: string, uuids: unknown): Promise<ApiAnswer> =>
    send(api, 'POST', `/api/v1/resources/${resource}/objects/allowed-actions`, { uuids });

/** The allowed actions reported per object uuid. */
export function actionsByObject(answer: ApiAnswer): Record<string, string[]> {
    const items = ((answer.json as Json)?.items ?? []) as Json[];
    return Object.fromEntries(items.map((i) => [String(i.uuid), (i.allowedActions as string[]).map(String)]));
}

/** The uuids of the certificates the account's list shows, over all pages of the given size (the count is the answer's own). */
export async function listedCertificates(api: APIRequestContext, itemsPerPage = 100): Promise<{ uuids: string[]; totalItems: number; pages: string[][] }> {
    const pages: string[][] = [];
    let totalItems = 0;
    for (let pageNumber = 1; pageNumber <= 200; pageNumber++) {
        const body = (await sendOk(api, 'POST', '/api/v1/certificates', { itemsPerPage, pageNumber, filters: [] })).json as Json;
        totalItems = Number(body.totalItems);
        const rows = ((body.certificates ?? []) as Json[]).map((c) => String(c.uuid));
        pages.push(rows);
        if (pageNumber >= Number(body.totalPages ?? 1) || rows.length === 0) break;
    }
    return { uuids: pages.flat(), totalItems, pages };
}

export interface VaultProfileRef { vaultUuid: string; profileUuid: string; name: string }

/** An enabled vault profile in the platform's existing vault instance (a vault needs the provider's own connection attributes, which a test does not own); removed by the cleanup. */
export async function createVaultProfile(admin: APIRequestContext, cleanup: Cleanup, name: string): Promise<VaultProfileRef> {
    const vaults = ((await sendOk(admin, 'POST', '/api/v1/vaults/list', { itemsPerPage: 1000, pageNumber: 1, filters: [] })).json as Json).items as Json[];
    if (!vaults.length) throw new Error('No vault instance is registered on the platform: a vault profile cannot be made');
    const vaultUuid = String(vaults[0].uuid);
    const profile = await sendOk(admin, 'POST', `/api/v1/vaults/${vaultUuid}/vaultProfiles`, { name, description: '', attributes: [], customAttributes: [] });
    const profileUuid = String((profile.json as Json).uuid);
    cleanup.add('vault profile', name, () => sendOk(admin, 'DELETE', `/api/v1/vaults/${vaultUuid}/vaultProfiles/${profileUuid}`));
    await sendOk(admin, 'PATCH', `/api/v1/vaults/${vaultUuid}/vaultProfiles/${profileUuid}/enable`);
    return { vaultUuid, profileUuid, name };
}

/** A generic secret in the vault profile, active and enabled (Core activates it asynchronously), with owner and groups; removed by the cleanup. */
export async function createSecret(
    admin: APIRequestContext, cleanup: Cleanup, vault: VaultProfileRef, name: string, opts: { groups?: string[]; ownerUuid?: string } = {},
): Promise<Named> {
    const created = await sendOk(admin, 'POST', `/api/v1/vaults/${vault.vaultUuid}/vaultProfiles/${vault.profileUuid}/secrets`, {
        name, description: 'Epic test secret', secret: { type: 'generic', content: 'epic-367-content' }, attributes: [], customAttributes: [],
    });
    const uuid = String((created.json as Json).uuid);
    cleanup.add('secret', name, () => sendOk(admin, 'DELETE', `/api/v1/secrets/${uuid}?deleteInVaults=true`));
    await waitUntil(async () => {
        const detail = (await sendOk(admin, 'GET', `/api/v1/secrets/${uuid}`)).json as Json;
        if (String(detail.state).toLowerCase() === 'failed') throw new Error(`The secret ${name} is failed`);
        if (String(detail.state).toLowerCase() === 'active' && detail.enabled !== true) await sendOk(admin, 'PATCH', `/api/v1/secrets/${uuid}/enable`);
        return String(detail.state).toLowerCase() === 'active' && detail.enabled === true;
    }, `the secret ${name} is active and enabled`, 60_000);
    // Core returns before it reads the owner when the groups sent equal the stored ones, so groups are sent only when there are some
    await sendOk(admin, 'PATCH', `/api/v1/secrets/${uuid}`, { ownerUuid: opts.ownerUuid ?? '', ...(opts.groups?.length ? { groupUuids: opts.groups } : {}) });
    const stored = (await sendOk(admin, 'GET', `/api/v1/secrets/${uuid}`)).json as Json;
    if ((stored.owner?.uuid ?? '') !== (opts.ownerUuid ?? '')) throw new Error(`The secret ${name} has owner ${stored.owner?.uuid ?? '(none)'} after the update, expected ${opts.ownerUuid ?? '(none)'}`);
    const storedGroups = ((stored.groups ?? []) as Json[]).map((g) => String(g.uuid)).sort();
    if (JSON.stringify(storedGroups) !== JSON.stringify([...(opts.groups ?? [])].sort())) throw new Error(`The secret ${name} has groups [${storedGroups}] after the update`);
    return { uuid, name };
}

/** The uuids a list endpoint shows the account (`POST` with a page of 1,000); certificates answer `certificates`, keys `cryptographicKeys`, secrets `items`. */
export async function listedUuids(api: APIRequestContext, resource: 'certificates' | 'secrets' | 'keys'): Promise<string[]> {
    const body = (await sendOk(api, 'POST', `/api/v1/${resource}`, { itemsPerPage: 1000, pageNumber: 1, filters: [] })).json as Json;
    // the key list has a row for each key item (private and public key), the key's own uuid is the wrapper's
    return ((body.items ?? body.certificates ?? body.cryptographicKeys ?? []) as Json[]).map((r) => String(r.keyWrapperUuid ?? r.uuid));
}

/** An RSA key pair on a software token of its own (removed with it by the cleanup), in the groups given. */
export async function createKey(admin: APIRequestContext, cleanup: Cleanup, name: string, opts: { groups?: string[] } = {}): Promise<{ uuid: string; name: string; tokenProfileUuid: string }> {
    const tokenProfileUuid = await createSoftwareTokenProfile(admin, cleanup, `${name}-token`);
    const profile = ((await sendOk(admin, 'GET', '/api/v1/tokenProfiles?enabled=true')).json as Json[]).find((p) => p.uuid === tokenProfileUuid);
    if (!profile) throw new Error(`The token profile ${tokenProfileUuid} is not listed`);
    const tokenUuid = String(profile.tokenInstanceUuid);
    const base = `/api/v1/tokens/${tokenUuid}/tokenProfiles/${tokenProfileUuid}/keys/keyPair`;
    const schema = (await sendOk(admin, 'GET', `${base}/attributes`)).json as Json[];
    const attribute = (def: { name: string; uuid: string }, contentType: string, data: unknown, reference?: string) =>
        schemaRequestAttribute(schema.find((a) => a.name === def.name), def, contentType, [{ data, ...(reference ? { reference } : {}) }]);
    const created = await sendOk(admin, 'POST', base, {
        name,
        description: 'Epic test key',
        groupUuids: opts.groups ?? [],
        attributes: [
            attribute(SOFT_PROVIDER.keyAlias, 'string', `${name}key`.replace(/[^a-z0-9]/gi, '').slice(0, 30)),
            attribute(SOFT_PROVIDER.keyAlgorithm, 'string', 'RSA', 'RSA'),
            attribute(SOFT_PROVIDER.rsaKeySize, 'integer', 2048, 'RSA_2048'),
        ],
        customAttributes: await requiredCustomAttributes(admin, 'keys', name),
        enabled: true,
    });
    const uuid = String((created.json as Json).uuid);
    const stored = (await sendOk(admin, 'GET', `/api/v1/keys/${uuid}`)).json as Json;
    const storedGroups = ((stored.groups ?? []) as Json[]).map((g) => String(g.uuid)).sort();
    if (JSON.stringify(storedGroups) !== JSON.stringify([...(opts.groups ?? [])].sort())) throw new Error(`The key ${name} has groups [${storedGroups}] after it was created, expected [${opts.groups ?? []}]`);
    return { uuid, name, tokenProfileUuid };
}

/** An RA profile under the given authority (the global setup's when none is given), created disabled as the platform makes it and removed by the cleanup. */
export async function createRaProfileOfSetup(
    admin: APIRequestContext, cleanup: Cleanup, env: TestEnv, name: string, authorityUuid?: string,
): Promise<Named & { authorityUuid: string }> {
    const state = readSmokeState();
    if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
    const authority = authorityUuid ?? state.authorityUuid;
    const profile = await createRaProfile(admin, {
        name, authorityUuid: authority, endEntityProfileName: env.smoke.ejbcaEndEntityProfile!,
        certificateProfileName: env.smoke.ejbcaCertificateProfile!, caName: env.smoke.ejbcaCaName!, usernamePrefix: 'atf-',
    });
    cleanup.add('raProfile', name, () => deleteRaProfile(admin, authority, profile.uuid));
    return { ...profile, authorityUuid: authority };
}

const derFingerprint = (cert: forge.pki.Certificate): string => sha256Hex(Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary'));

/** A self-signed CA certificate of a throwaway key: the root the signing certificate chains to. */
function rootCertificate(commonName: string): { cert: forge.pki.Certificate; privateKey: forge.pki.rsa.PrivateKey } {
    const keys = newKeyPair();
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(15))}`;
    cert.validity.notBefore = new Date(Date.now() - 60_000);
    cert.validity.notAfter = new Date(Date.now() + 30 * 86_400_000);
    const subject = [{ name: 'commonName', value: commonName }];
    cert.setSubject(subject);
    cert.setIssuer(subject);
    cert.setExtensions([{ name: 'basicConstraints', cA: true, critical: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true }]);
    cert.sign(keys.privateKey, forge.md.sha256.create());
    return { cert, privateKey: keys.privateKey };
}

/** A certificate for the public key of a key on a token, issued by the root, with the signing key usage and the time-stamping extended key usage; so Core links it to that key. */
function certificateForKey(spkiBase64: string, commonName: string, root: { cert: forge.pki.Certificate; privateKey: forge.pki.rsa.PrivateKey }): forge.pki.Certificate {
    const cert = forge.pki.createCertificate();
    cert.publicKey = forge.pki.publicKeyFromAsn1(forge.asn1.fromDer(Buffer.from(spkiBase64, 'base64').toString('binary')));
    cert.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(15))}`;
    cert.validity.notBefore = new Date(Date.now() - 60_000);
    cert.validity.notAfter = new Date(Date.now() + 29 * 86_400_000);
    cert.setSubject([{ name: 'commonName', value: commonName }]);
    cert.setIssuer(root.cert.subject.attributes);
    cert.setExtensions([
        { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, critical: true },
        { name: 'extKeyUsage', timeStamping: true, critical: true },
    ]);
    cert.sign(root.privateKey, forge.md.sha256.create());
    return cert;
}

export interface SigningProfileRef { uuid: string; name: string; certificateUuid: string; body: Json }

/**
 * A timestamping profile with a static key: a key pair on a software token of its own, a certificate for it (uploaded, linked to the key by its public key)
 * and the profile on that certificate. The profile is not in the cleanup: the certificate cannot go while the profile uses it, so the test deletes it first (`deleteSigningProfile`).
 */
export async function createSigningProfile(admin: APIRequestContext, cleanup: Cleanup, name: string): Promise<SigningProfileRef> {
    const key = await createKey(admin, cleanup, name);
    const items = ((await sendOk(admin, 'GET', `/api/v1/keys/${key.uuid}`)).json as Json).items as Json[];
    const publicItem = items.find((i) => String(i.type).toLowerCase().startsWith('public'));
    if (!publicItem?.keyData) throw new Error(`The key ${name} has no public key data`);
    const root = rootCertificate(`${name}-root`);
    const leaf = certificateForKey(String(publicItem.keyData), `${name}.example.com`, root);
    const [leafFingerprint, rootFingerprint] = [derFingerprint(leaf), derFingerprint(root.cert)];
    // the signing certificate goes first when the cleanup removes them
    for (const fingerprint of [leafFingerprint, rootFingerprint]) {
        cleanup.certificate(fingerprint);
        cleanup.expectStored(fingerprint, true);
    }
    const uploadPem = async (cert: forge.pki.Certificate): Promise<void> => {
        const uploaded = await upload(admin, forge.pki.certificateToPem(cert));
        if (uploaded.status >= 300) throw new Error(`Upload of a signing certificate answered ${uploaded.status}: ${uploaded.text}`);
    };
    await uploadPem(root.cert);
    const rootUuid = await waitForCertificate(admin, rootFingerprint);
    await sendOk(admin, 'PATCH', `/api/v1/certificates/${rootUuid}`, { trustedCa: true });
    await uploadPem(leaf);
    const certificateUuid = await waitForCertificate(admin, leafFingerprint);
    const linked = ((await sendOk(admin, 'GET', `/api/v1/certificates/${certificateUuid}`)).json as Json).key?.uuid;
    if (linked !== key.uuid) throw new Error(`The certificate is linked to the key ${linked ?? '(none)'}, expected ${key.uuid}`);
    const detail = async (): Promise<Json> => (await sendOk(admin, 'GET', `/api/v1/certificates/${certificateUuid}`)).json as Json;
    await waitUntil(async () => ['valid', 'expiring'].includes(String((await detail()).validationStatus).toLowerCase()), `the signing certificate ${name} is valid`, 90_000)
        .catch(async (e) => { const d = await detail(); throw new Error(`${e.message}: state ${d.state}, validation ${d.validationStatus}, subject type ${d.subjectType}, key ${JSON.stringify(d.key)}`); });
    const definitions = (await sendOk(admin, 'GET', `/api/v1/signingProfiles/certificates/${certificateUuid}/signatureAttributes`)).json as Json[];
    // timestamping: raw signing needs a provider that signs data digests, which the software provider of the environment does not advertise
    const formatting = ((await sendOk(admin, 'POST', '/api/v2/connectors/list', { itemsPerPage: 200, pageNumber: 1 })).json as Json).items as Json[];
    const connector = formatting.find((c) => String(c.name).toLowerCase().includes('timestamp formatting') && c.version === 'v2');
    if (!connector) throw new Error('No Timestamp Formatting connector is registered');
    const formattingAttributes = (await sendOk(admin, 'GET', `/api/v1/signingProfiles/signatureFormattingConnectors/${connector.uuid}/formattingAttributes`)).json as Json[];
    const policyOid = '1.2.3.4.5.6';
    const workflow: Json = {
        type: 'timestamping',
        signatureFormattingConnectorUuid: connector.uuid,
        signatureFormattingConnectorAttributes: formattingAttributes.map((d) => ({ ...d, version: `v${String(d.version ?? '').replace(/^v/, '')}` })),
        qualifiedTimestamp: false,
        defaultPolicyId: policyOid,
        allowedPolicyIds: [policyOid],
        allowedDigestAlgorithms: ['SHA-256', 'SHA-384', 'SHA-512'],
    };
    const body: Json = {
        name,
        description: 'Epic test signing profile',
        workflow,
        signingScheme: {
            signingScheme: 'managed', managedSigningType: 'static_key', certificateUuid,
            signingOperationAttributes: signingOperationAttributes(definitions as any, 'PKCS1-v1_5', 'SHA-256'),
        },
        customAttributes: [],
    };
    const created = await sendOk(admin, 'POST', '/api/v1/signingProfiles', body);
    const uuid = String((created.json as Json).uuid);
    cleanup.addBeforeCertificates('signing profile', name, () => removeUnlessGone(admin, `/api/v1/signingProfiles/${uuid}`));
    return { uuid, name, certificateUuid, body };
}

/** DELETE that also accepts an object that is already gone. */
async function removeUnlessGone(admin: APIRequestContext, path: string): Promise<void> {
    const answer = await send(admin, 'DELETE', path);
    if (answer.status >= 300 && answer.status !== 404) throw new Error(`DELETE ${path} answered ${answer.status}: ${answer.text.slice(0, 300)}`);
}

export async function deleteSigningProfile(admin: APIRequestContext, uuid: string): Promise<void> {
    await sendOk(admin, 'DELETE', `/api/v1/signingProfiles/${uuid}`);
}

export interface SigningRecordRef { uuid: string; name: string; signingProfileUuid: string; releaseSigningProfile: () => Promise<void> }

/** The DER of a timestamp request for the SHA-256 of `content`, with certReq, as `openssl ts -query` writes it (the pod may have no openssl). */
function timestampQuery(content: string): Buffer {
    const { asn1 } = forge;
    const sequence = (children: forge.asn1.Asn1[]) => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, children);
    const hash = forge.md.sha256.create().update(content).digest().getBytes();
    const request = sequence([
        asn1.create(asn1.Class.UNIVERSAL, asn1.Type.INTEGER, false, asn1.integerToDer(1).getBytes()),
        sequence([
            sequence([
                asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer('2.16.840.1.101.3.4.2.1').getBytes()),
                asn1.create(asn1.Class.UNIVERSAL, asn1.Type.NULL, false, ''),
            ]),
            asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, hash),
        ]),
        asn1.create(asn1.Class.UNIVERSAL, asn1.Type.BOOLEAN, false, String.fromCharCode(0xff)),
    ]);
    return Buffer.from(asn1.toDer(request).getBytes(), 'binary');
}

/**
 * A signing record made the way a client makes it: a timestamp request to a TSP profile whose default signing profile is a new one, with
 * a Basic credential of a new user (no password of its own, an own all-resources role). The record's signing profile is the profile of
 * `createSigningProfile`. The signing profile is deleted by the caller (it holds its certificate), after `releaseSigningProfile` removed the
 * records and the TSP profile that block its deletion; the cleanup removes the user, role and vault profile.
 * `grant` is the unauthenticated context of the test: the TSP endpoint takes the credential in the request.
 */
export async function createSigningRecord(admin: APIRequestContext, grant: APIRequestContext, cleanup: Cleanup, name: string): Promise<SigningRecordRef> {
    const signing = await createSigningProfile(admin, cleanup, name);
    const vault = await createVaultProfile(admin, cleanup, `${name}-vault`);
    const username = `${name}-tsp`;
    const user = await sendOk(admin, 'POST', '/api/v1/users', {
        username, firstName: 'QA', lastName: 'Timestamp', email: `${username}@example.test`, enabled: true,
        description: 'Epic test mapped user of a TSP Basic credential', groupUuids: [],
        customAttributes: await requiredCustomAttributes(admin, 'users', username),
    });
    const userUuid = String((user.json as Json).uuid);
    cleanup.add('user', username, () => sendOk(admin, 'DELETE', `/api/v1/users/${userUuid}`));
    const role = await createRole(admin, cleanup, `${name}-tsp-role`, { allowAllResources: true, resources: [] });
    await sendOk(admin, 'PATCH', `/api/v1/users/${userUuid}/roles`, [role.uuid]);

    const methods = ['clientCertificate', 'basicPassword'];
    const tsp = await sendOk(admin, 'POST', '/api/v1/tspProfiles', { name, vaultProfileUuid: vault.profileUuid, allowedAuthenticationMethods: methods, customAttributes: [] });
    const tspUuid = String((tsp.json as Json).uuid);
    // the TSP profile names the signing profile, so it goes first; the records of the profile block both
    cleanup.addBeforeCertificates('TSP profile', name, async () => {
        await send(admin, 'PATCH', `/api/v1/signingProfiles/${signing.uuid}/protocols/tsp/deactivate`);
        const uuids = ((await send(admin, 'POST', `/api/v1/signingProfiles/${signing.uuid}/signingRecords`, { itemsPerPage: 100, pageNumber: 1, filters: [] })).json as Json | undefined)?.items as Json[] | undefined;
        if (uuids?.length) await send(admin, 'DELETE', '/api/v1/signingRecords', uuids.map((r) => String(r.uuid)));
        await removeUnlessGone(admin, `/api/v1/tspProfiles/${tspUuid}`);
    });
    await sendOk(admin, 'PATCH', `/api/v1/tspProfiles/${tspUuid}/enable`);
    await sendOk(admin, 'PATCH', `/api/v1/signingProfiles/${signing.uuid}/enable`);
    await sendOk(admin, 'PUT', `/api/v1/tspProfiles/${tspUuid}`, {
        name, defaultSigningProfileUuid: signing.uuid, vaultProfileUuid: vault.profileUuid, allowedAuthenticationMethods: methods, customAttributes: [],
    });
    await sendOk(admin, 'PATCH', `/api/v1/signingProfiles/${signing.uuid}/protocols/tsp/activate/${tspUuid}`);
    const password = `Ts${forge.util.bytesToHex(forge.random.getBytesSync(12))}`;
    await sendOk(admin, 'POST', `/api/v1/tspProfiles/${tspUuid}/basicCredentials`, { username, password, mappedUserUuid: userUuid });

    const records = async (): Promise<Json[]> => {
        const answer = await sendOk(admin, 'POST', `/api/v1/signingProfiles/${signing.uuid}/signingRecords`, { itemsPerPage: 100, pageNumber: 1, filters: [] });
        return ((answer.json as Json).items ?? []) as Json[];
    };
    const releaseSigningProfile = async (): Promise<void> => {
        const uuids = (await records()).map((r) => String(r.uuid));
        if (uuids.length) await sendOk(admin, 'DELETE', '/api/v1/signingRecords', uuids);
        await sendOk(admin, 'PATCH', `/api/v1/signingProfiles/${signing.uuid}/protocols/tsp/deactivate`);
        await sendOk(admin, 'DELETE', `/api/v1/tspProfiles/${tspUuid}`);
    };
    const answer = await grant.fetch(`/api/v1/protocols/tsp/signingProfiles/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/timestamp-query', Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` },
        data: timestampQuery(`epic-367 ${name}`),
    });
    if (answer.status() !== 200) throw new Error(`The timestamp request answered ${answer.status()}: ${(await answer.text()).slice(0, 300)}`);
    await waitUntil(async () => (await records()).length > 0, `a signing record of ${name}`, 60_000);
    const record = (await records())[0];
    return { uuid: String(record.uuid), name: String(record.name ?? ''), signingProfileUuid: signing.uuid, releaseSigningProfile };
}
