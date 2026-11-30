/**
 * epicVisibility — helpers of the Epic ilm#367 tests: the personas (a role with the permissions of one scenario, assigned to the
 * dedicated restricted account), certificates with owner and groups, the allowed-actions request.
 * WHY: every scenario needs another set of grants on the same account; the role is made, assigned and waited for here, and the account's own
 * roles are put back after each test, before the test's roles are deleted.
 * HOW: the restricted account's context renews its token like the Epic accounts' ones; every object goes into the test's Cleanup.
 */

import { APIRequestContext } from '@playwright/test';
import { TestEnv } from './env';
import { openAuthenticatedApiContext } from './auth/apiContext';
import { RENEW_MARGIN_MS, renewingContext } from './auth/renewingContext';
import { requiredCustomAttributes } from './regression/customAttributes';
import { PermissionDocument, permissionBody } from './regression/rbac/authApi';
import { Profile, parseProfile, restrictedIdentity } from './regression/rbac/identities';
import { certificate, Identity } from './regression/inventory/importFixtures';
import { newKeyMaterial } from './regression/pkiBuilders';
import { Cleanup, Json, createSoftwareTokenProfile, send, sendOk, uploadAndFind, waitUntil } from './epicOwnership';
import { SOFT_PROVIDER, schemaRequestAttribute } from './regression/protocols/protocolCa';
import { ApiAnswer } from './regression/apiReads';
import { createRaProfile, deleteRaProfile } from './raProfileUtils';
import { readSmokeState } from './smokeState';

export type Keys = ReturnType<typeof newKeyMaterial>;
export { newKeyMaterial };

/** The restricted account of the tier (REG_RESTRICTED_USERNAME / _PASSWORD); the test fails with the missing variable named. */
export function restrictedCredentials(): { username: string; password: string } {
    const credentials = restrictedIdentity();
    if (!credentials) throw new Error('REG_RESTRICTED_USERNAME and REG_RESTRICTED_PASSWORD are required: the account the personas of this Epic are assigned to');
    return credentials;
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

/** The restricted account, whose roles a test replaces with its persona's and puts back afterwards. */
export class Persona {
    private original: string[] | undefined;
    readonly api: APIRequestContext;

    private constructor(private readonly admin: APIRequestContext, readonly userUuid: string, api: APIRequestContext, private readonly created: boolean) {
        this.api = api;
    }

    /** The account's ILM user: the one that exists, or a new enabled one that `dispose` removes (the regression suite removes its own the same way). */
    static async open(admin: APIRequestContext, grant: APIRequestContext, env: TestEnv): Promise<Persona> {
        const { username } = restrictedCredentials();
        const existing = ((await sendOk(admin, 'GET', '/api/v1/users')).json as Json[]).find((u) => String(u.username).toLowerCase() === username.toLowerCase());
        if (existing) return new Persona(admin, String(existing.uuid), restrictedApi(grant, env), false);
        const created = await sendOk(admin, 'POST', '/api/v1/users', {
            username, firstName: 'QA', lastName: 'Persona', email: `${username}@example.test`, enabled: true,
            description: 'Epic test account of the personas', groupUuids: [],
            customAttributes: await requiredCustomAttributes(admin, 'users', username),
        });
        return new Persona(admin, String((created.json as Json).uuid), restrictedApi(grant, env), true);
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

    private async setRoles(roleUuids: string[], doc?: PermissionDocument): Promise<Profile> {
        await sendOk(this.admin, 'PATCH', `/api/v1/users/${this.userUuid}/roles`, roleUuids);
        let last: Profile | undefined;
        await waitUntil(async () => {
            last = await readProfileOf(this.api);
            return reflects(last, roleUuids, doc);
        }, `the profile of the restricted account reflects its roles ${roleUuids.join(', ') || '(none)'}`, 60_000);
        return last as Profile;
    }

    /** Makes the role of the document the account's only role and waits until its profile reflects it; returns that profile. */
    async become(cleanup: Cleanup, name: string, doc: PermissionDocument): Promise<Profile> {
        if (this.original === undefined) {
            this.original = ((await sendOk(this.admin, 'GET', `/api/v1/users/${this.userUuid}/roles`)).json as Json[]).map((r) => String(r.uuid));
        }
        const role = await createRole(this.admin, cleanup, name, doc);
        return this.setRoles([role.uuid], doc);
    }

    /** No role at all, as a user whose only access is what objects give it; waits until the profile shows no role. */
    async becomeRoleless(): Promise<Profile> {
        if (this.original === undefined) {
            this.original = ((await sendOk(this.admin, 'GET', `/api/v1/users/${this.userUuid}/roles`)).json as Json[]).map((r) => String(r.uuid));
        }
        return this.setRoles([]);
    }

    /** The account's own roles again; call before the cleanup deletes the test's roles. */
    async restore(): Promise<void> {
        if (this.original === undefined) return;
        const roles = this.original;
        this.original = undefined;
        await this.setRoles(roles);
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
