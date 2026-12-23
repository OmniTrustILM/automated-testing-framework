/**
 * epicVisibility — helpers of the Epic ilm#367 tests: personas (a role with one scenario's grants on the account P), objects with owner and groups, signing profiles.
 * Every object goes into the test's Cleanup; the account's own roles are put back after each test.
 */

import { APIRequestContext } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TestEnv } from './env';
import { requiredCustomAttributes } from './regression/customAttributes';
import { PermissionDocument, permissionBody, userRoleUuids } from './regression/rbac/authApi';
import { Profile, readProfile } from './regression/rbac/identities';
import { certificate, Identity } from './regression/inventory/importFixtures';
import * as forge from 'node-forge';
import { newKeyMaterial, sha256Fingerprint } from './regression/pkiBuilders';
import { TIMESTAMP_REQUEST } from './epicDelegation';
import { waitForSecretState } from './regression/platform/secretsAndVaults';
import { signingOperationAttributes } from './timestamping/provision/attributes';
import { Cleanup, Json, accountCredentials, apiAs, createSoftwareTokenProfile, createTeamUser, send, sendOk, upload, uploadAndFind, waitForCertificate, waitUntil } from './epicOwnership';
import { SOFT_PROVIDER, schemaRequestAttribute } from './regression/protocols/protocolCa';
import { ApiAnswer } from './regression/apiReads';
import { createRaProfile, deleteRaProfile } from './raProfileUtils';
import { readSmokeState } from './smokeState';

export type Keys = ReturnType<typeof newKeyMaterial>;

/** The personas re-role the account P, so it must be nobody else's: not the nightly regression's restricted account, the Epic accounts U, V, R or the smoke user. */
export function checkPersonaAccount(env: TestEnv, vars: NodeJS.ProcessEnv = process.env): string {
    const { username } = accountCredentials(env, 'P');
    const others: Array<[string, string | undefined]> = [
        ['REG_RESTRICTED_USERNAME', vars.REG_RESTRICTED_USERNAME],
        ...(['U', 'V', 'R'] as const).map((a): [string, string | undefined] => [`EPIC_USER_${a}_USERNAME`, env.epicUsers?.[a]?.username]),
        ['SMOKE_USERNAME', env.username],
    ];
    const taken = others.find(([, other]) => (other ?? '').trim().toLowerCase() === username.trim().toLowerCase());
    if (taken) throw new Error(`EPIC_USER_P_USERNAME is also ${taken[0]}: the personas re-role their account, so it must be theirs alone`);
    return username;
}

interface Named { uuid: string; name: string }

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

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/**
 * The restricted account, whose roles a test replaces with its persona's and puts back afterwards.
 * The account's own roles are written to a file before the first change and the file is removed only when the restore is confirmed (the profile
 * reflects the roles again): a restore that failed is retried, then fails the test, and `open` of the next test or worker restores from the file
 * first, so a half-restored account is never read as the next baseline.
 */
export class Persona {
    private original: string[] | undefined;
    readonly api: APIRequestContext;

    private constructor(private readonly admin: APIRequestContext, readonly userUuid: string, readonly username: string, api: APIRequestContext) {
        this.api = api;
    }

    private get pendingFile(): string {
        return path.join(os.tmpdir(), `epic-persona-original-${this.userUuid}.json`);
    }

    /** The account's ILM user: the one that exists, or a new enabled one that stays (the sign-in of the account needs it). */
    static async open(admin: APIRequestContext, grant: APIRequestContext, env: TestEnv): Promise<Persona> {
        const username = checkPersonaAccount(env);
        const existing = ((await sendOk(admin, 'GET', '/api/v1/users')).json as Json[]).find((u) => String(u.username).toLowerCase() === username.toLowerCase());
        if (existing) {
            const persona = new Persona(admin, String(existing.uuid), username, apiAs(grant, env, 'P'));
            await persona.finishUnconfirmedRestore();
            return persona;
        }
        const created = await sendOk(admin, 'POST', '/api/v1/users', {
            username, firstName: 'QA', lastName: 'Persona', email: `${username}@example.test`, enabled: true,
            description: 'Epic test account of the personas', groupUuids: [],
            customAttributes: await requiredCustomAttributes(admin, 'users', username),
        });
        return new Persona(admin, String((created.json as Json).uuid), username, apiAs(grant, env, 'P'));
    }

    /**
     * A restore of an earlier test or worker that could not be confirmed: its file holds the account's own roles, which are put back before anything
     * reads the account as a baseline. A file of a process that is still alive means two workers use the account: the test fails instead.
     */
    private async finishUnconfirmedRestore(): Promise<void> {
        if (!fs.existsSync(this.pendingFile)) return;
        // the file of an earlier version holds the roles alone (an array), the current one the roles and the pid of the process that wrote it
        const stored = JSON.parse(fs.readFileSync(this.pendingFile, 'utf8')) as string[] | { pid?: number; roles: string[] };
        const pending = Array.isArray(stored) ? { roles: stored } : stored;
        if (pending.pid !== undefined && pending.pid !== process.pid && isAlive(pending.pid)) {
            throw new Error(`The personas' account is in use by the running process ${pending.pid}: files that use Persona run with one worker`);
        }
        this.original = pending.roles;
        await this.restore();
    }

    /** Puts the account's roles back; the account and its ILM user stay. */
    async dispose(): Promise<void> {
        try {
            await this.restore();
        } finally {
            await this.api.dispose();
        }
    }

    private async setRoles(roleUuids: string[], doc?: PermissionDocument, timeoutMs = 60_000): Promise<Profile> {
        // the gateway answers 502 now and then; replacing the roles is idempotent, so a gateway error is sent again
        for (let attempt = 1; ; attempt++) {
            const answer = await send(this.admin, 'PATCH', `/api/v1/users/${this.userUuid}/roles`, roleUuids);
            if (answer.status >= 200 && answer.status < 300) break;
            if (![502, 503, 504].includes(answer.status) || attempt === 3) throw new Error(`PATCH roles of the restricted account answered ${answer.status}: ${answer.text.slice(0, 300)}`);
        }
        let last: Profile | undefined;
        await waitUntil(async () => {
            last = await readProfile(this.api);
            return reflects(last, roleUuids, doc);
        }, `the profile of the restricted account reflects its roles ${roleUuids.join(', ') || '(none)'}`, timeoutMs);
        return last as Profile;
    }

    /** The account's own roles, read once before the first change and kept until `restore` has confirmed them again. */
    private async remember(): Promise<void> {
        if (this.original !== undefined) return;
        this.original = await userRoleUuids(this.admin, this.userUuid);
        fs.writeFileSync(this.pendingFile, JSON.stringify({ pid: process.pid, roles: this.original }));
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

/** An enabled vault profile in the platform's existing vault instance (a vault needs the provider's own connection attributes, which a test does not own); `track` gets it as soon as it exists. */
export async function createEnabledVaultProfile(admin: APIRequestContext, name: string, track: (profile: VaultProfileRef) => void): Promise<VaultProfileRef> {
    const vaults = ((await sendOk(admin, 'POST', '/api/v1/vaults/list', { itemsPerPage: 1000, pageNumber: 1, filters: [] })).json as Json).items as Json[];
    if (!vaults.length) throw new Error('No vault instance is registered on the platform: a vault profile cannot be made');
    const vaultUuid = String(vaults[0].uuid);
    const customAttributes = await requiredCustomAttributes(admin, 'vaultProfiles', 'qa');
    const profile = await sendOk(admin, 'POST', `/api/v1/vaults/${vaultUuid}/vaultProfiles`, { name, description: '', attributes: [], customAttributes });
    const profileUuid = (profile.json as Json | undefined)?.uuid;
    if (!profileUuid) throw new Error(`The create of vault profile ${name} answered without a uuid: ${profile.text.slice(0, 300)}`);
    const ref = { vaultUuid, profileUuid: String(profileUuid), name };
    track(ref);
    await sendOk(admin, 'PATCH', `/api/v1/vaults/${vaultUuid}/vaultProfiles/${ref.profileUuid}/enable`);
    return ref;
}

/** An enabled vault profile (createEnabledVaultProfile), removed by the cleanup. */
export async function createVaultProfile(admin: APIRequestContext, cleanup: Cleanup, name: string): Promise<VaultProfileRef> {
    return createEnabledVaultProfile(admin, name, (ref) => {
        cleanup.add('vault profile', name, () => sendOk(admin, 'DELETE', `/api/v1/vaults/${ref.vaultUuid}/vaultProfiles/${ref.profileUuid}`));
    });
}

/** A generic secret in the vault profile, active and enabled (Core activates it asynchronously), with owner and groups; removed by the cleanup. */
export async function createSecret(
    admin: APIRequestContext, cleanup: Cleanup, vault: VaultProfileRef, name: string, opts: { groups?: string[]; ownerUuid?: string } = {},
): Promise<Named> {
    const created = await sendOk(admin, 'POST', `/api/v1/vaults/${vault.vaultUuid}/vaultProfiles/${vault.profileUuid}/secrets`, {
        name, description: 'Epic test secret', secret: { type: 'generic', content: 'epic-367-content' }, attributes: [], customAttributes: [],
    });
    const uuid = String((created.json as Json).uuid);
    cleanup.add('secret', name, async () => {
        await sendOk(admin, 'DELETE', `/api/v1/secrets/${uuid}?deleteInVaults=true`);
        // Core removes the secret asynchronously and refuses to delete its vault profile until it is gone
        await waitUntil(async () => (await send(admin, 'GET', `/api/v1/secrets/${uuid}`)).status === 404, `the secret ${name} is gone`, 60_000);
    });
    await waitForSecretState(admin, uuid, 'active');
    await sendOk(admin, 'PATCH', `/api/v1/secrets/${uuid}/enable`);
    await waitUntil(async () => ((await sendOk(admin, 'GET', `/api/v1/secrets/${uuid}`)).json as Json).enabled === true, `the secret ${name} is enabled`, 60_000);
    // Core returns before it reads the owner when the groups sent equal the stored ones, so groups are sent only when there are some
    await sendOk(admin, 'PATCH', `/api/v1/secrets/${uuid}`, { ownerUuid: opts.ownerUuid ?? '', ...(opts.groups?.length ? { groupUuids: opts.groups } : {}) });
    const stored = (await sendOk(admin, 'GET', `/api/v1/secrets/${uuid}`)).json as Json;
    if ((stored.owner?.uuid ?? '') !== (opts.ownerUuid ?? '')) throw new Error(`The secret ${name} has owner ${stored.owner?.uuid ?? '(none)'} after the update, expected ${opts.ownerUuid ?? '(none)'}`);
    const storedGroups = ((stored.groups ?? []) as Json[]).map((g) => String(g.uuid)).sort();
    if (JSON.stringify(storedGroups) !== JSON.stringify([...(opts.groups ?? [])].sort())) throw new Error(`The secret ${name} has groups [${storedGroups}] after the update`);
    return { uuid, name };
}

/** The uuids a list endpoint shows the account (`POST` with a page of 1,000); keys answer `cryptographicKeys`, secrets `items`. */
export async function listedUuids(api: APIRequestContext, resource: 'secrets' | 'keys'): Promise<string[]> {
    const body = (await sendOk(api, 'POST', `/api/v1/${resource}`, { itemsPerPage: 1000, pageNumber: 1, filters: [] })).json as Json;
    // the key list has a row for each key item (private and public key), the key's own uuid is the wrapper's
    return ((body.items ?? body.cryptographicKeys ?? []) as Json[]).map((r) => String(r.keyWrapperUuid ?? r.uuid));
}

/** The certificates, keys and secrets the user owns, read through the lists of `api` (the administrator's), over all pages. */
export async function ownedObjects(api: APIRequestContext, userUuid: string): Promise<Array<{ resource: string; name: string; uuid: string }>> {
    const owned: Array<{ resource: string; name: string; uuid: string }> = [];
    for (const resource of ['certificates', 'keys', 'secrets'] as const) {
        for (let pageNumber = 1; pageNumber <= 500; pageNumber++) {
            const body = (await sendOk(api, 'POST', `/api/v1/${resource}`, { itemsPerPage: 1000, pageNumber, filters: [] })).json as Json;
            const rows = (body.items ?? body.certificates ?? body.cryptographicKeys ?? []) as Json[];
            for (const row of rows) {
                if ((row.ownerUuid ?? row.owner?.uuid) === userUuid) owned.push({ resource, name: String(row.name ?? row.commonName), uuid: String(row.keyWrapperUuid ?? row.uuid) });
            }
            if (pageNumber >= Number(body.totalPages ?? 1) || rows.length === 0) break;
        }
    }
    return owned;
}

/** An RSA key pair on a software token of its own (removed with it by the cleanup), or on the token profile given, in the groups given. */
export async function createKey(admin: APIRequestContext, cleanup: Cleanup, name: string, opts: { groups?: string[]; tokenProfileUuid?: string } = {}): Promise<Named & { tokenProfileUuid: string }> {
    const tokenProfileUuid = opts.tokenProfileUuid ?? await createSoftwareTokenProfile(admin, cleanup, `${name}-token`);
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

interface RaProfileEdit { description?: string; customAttributes?: unknown[] }

/** The body of an RA profile edit: the stored attributes kept as they are, the description (the stored one when none is given) and custom attributes when given. */
export async function raProfileEditBody(admin: APIRequestContext, profile: { uuid: string; authorityUuid: string }, edit: RaProfileEdit = {}): Promise<Json> {
    const detail = (await sendOk(admin, 'GET', `/api/v1/authorities/${profile.authorityUuid}/raProfiles/${profile.uuid}`)).json as Json;
    return {
        description: edit.description ?? detail.description ?? '',
        attributes: (detail.attributes as Json[]).map((a) => ({ uuid: a.uuid, name: a.name, content: a.content })),
        ...(edit.customAttributes ? { customAttributes: edit.customAttributes } : {}),
    };
}

/** Edits an RA profile as the administrator. */
export async function editRaProfile(admin: APIRequestContext, profile: { uuid: string; authorityUuid: string }, edit: RaProfileEdit = {}): Promise<void> {
    await sendOk(admin, 'PUT', `/api/v1/authorities/${profile.authorityUuid}/raProfiles/${profile.uuid}`, await raProfileEditBody(admin, profile, edit));
}

/** A certificate for the public key of a key on a token, issued by the root, with the signing key usage and the time-stamping extended key usage; so Core links it to that key. */
function certificateForKey(spkiBase64: string, commonName: string, root: Identity): forge.pki.Certificate {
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
    cert.sign(root.keys.privateKey, forge.md.sha256.create());
    return cert;
}

interface SigningProfileRef { uuid: string; name: string; body: Json }

/**
 * A timestamping profile on a key, a linked certificate and a root of its own; the cleanup removes the profile before the certificates.
 * The creators of utils/timestamping are not reused: they need the timestamping setup of the environment, which is disabled.
 */
export async function createSigningProfile(admin: APIRequestContext, cleanup: Cleanup, name: string): Promise<SigningProfileRef> {
    const key = await createKey(admin, cleanup, name);
    const items = ((await sendOk(admin, 'GET', `/api/v1/keys/${key.uuid}`)).json as Json).items as Json[];
    const publicItem = items.find((i) => String(i.type).toLowerCase().startsWith('public'));
    if (!publicItem?.keyData) throw new Error(`The key ${name} has no public key data`);
    const root = certificate(`${name}-root`, { ca: true });
    const leaf = certificateForKey(String(publicItem.keyData), `${name}.example.com`, root);
    const [leafFingerprint, rootFingerprint] = [sha256Fingerprint(leaf), root.fingerprint];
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
    // a trusted certificate cannot be deleted; this runs after the profile and TSP steps (registered later, so removed first) and before the certificates
    cleanup.addBeforeCertificates('trusted root', name, async () => {
        const answer = await send(admin, 'PATCH', `/api/v1/certificates/${rootUuid}`, { trustedCa: false });
        if (answer.status >= 300 && answer.status !== 404) throw new Error(`Removing the trust of ${name}-root answered ${answer.status}: ${answer.text.slice(0, 300)}`);
    });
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
    return { uuid, name, body };
}

/** DELETE that also accepts an object that is already gone. */
async function removeUnlessGone(admin: APIRequestContext, path: string): Promise<void> {
    const answer = await send(admin, 'DELETE', path);
    if (answer.status >= 300 && answer.status !== 404) throw new Error(`DELETE ${path} answered ${answer.status}: ${answer.text.slice(0, 300)}`);
}

interface SigningRecordRef { uuid: string; signingProfileUuid: string }

/** A signing record made as a client makes it: a timestamp request with a Basic credential of a new user to a TSP profile of its own; `grant` is the unauthenticated context. */
export async function createSigningRecord(admin: APIRequestContext, grant: APIRequestContext, cleanup: Cleanup, name: string): Promise<SigningRecordRef> {
    const signing = await createSigningProfile(admin, cleanup, name);
    const vault = await createVaultProfile(admin, cleanup, `${name}-vault`);
    const username = `${name}-tsp`;
    const { uuid: userUuid } = await createTeamUser(admin, cleanup, username, { enabled: true });
    const role = await createRole(admin, cleanup, `${name}-tsp-role`, { allowAllResources: true, resources: [] });
    await sendOk(admin, 'PATCH', `/api/v1/users/${userUuid}/roles`, [role.uuid]);

    const methods = ['clientCertificate', 'basicPassword'];
    const tsp = await sendOk(admin, 'POST', '/api/v1/tspProfiles', { name, vaultProfileUuid: vault.profileUuid, allowedAuthenticationMethods: methods, customAttributes: [] });
    const tspUuid = String((tsp.json as Json).uuid);
    // the TSP profile names the signing profile, so it goes first; the records of the profile block both
    cleanup.addBeforeCertificates('TSP profile', name, async () => {
        const deactivated = await send(admin, 'PATCH', `/api/v1/signingProfiles/${signing.uuid}/protocols/tsp/deactivate`);
        if (deactivated.status >= 300 && deactivated.status !== 404) throw new Error(`Deactivating TSP on ${name} answered ${deactivated.status}: ${deactivated.text.slice(0, 300)}`);
        const listed = await send(admin, 'POST', `/api/v1/signingProfiles/${signing.uuid}/signingRecords`, { itemsPerPage: 100, pageNumber: 1, filters: [] });
        if (listed.status === 200) {
            const uuids = (((listed.json as Json).items ?? []) as Json[]).map((r) => String(r.uuid));
            if (uuids.length) {
                const removed = await send(admin, 'DELETE', '/api/v1/signingRecords', uuids);
                if (removed.status >= 300 && removed.status !== 404) throw new Error(`Deleting the signing records of ${name} answered ${removed.status}: ${removed.text.slice(0, 300)}`);
            }
        } else if (listed.status !== 404) {
            throw new Error(`Listing the signing records of ${name} answered ${listed.status}: ${listed.text.slice(0, 300)}`);
        }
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
    const answer = await grant.fetch(`/api/v1/protocols/tsp/signingProfiles/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/timestamp-query', Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` },
        data: TIMESTAMP_REQUEST,
    });
    if (answer.status() !== 200) throw new Error(`The timestamp request answered ${answer.status()}: ${(await answer.text()).slice(0, 300)}`);
    await waitUntil(async () => (await records()).length > 0, `a signing record of ${name}`, 60_000);
    const record = (await records())[0];
    return { uuid: String(record.uuid), signingProfileUuid: signing.uuid };
}
