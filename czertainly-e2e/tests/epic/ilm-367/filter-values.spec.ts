/**
 * filter-values — Epic ilm#367: the value lists of filter fields (search catalogues and rule filter fields) hold only objects the caller may list.
 */

import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { externalAuthorityProviderEnv, loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, Json, adminApi, createGroup, issueThroughRaProfile, send, sendOk } from '../../../utils/epicOwnership';
import { enableRaProfile } from '../../../utils/raProfileUtils';
import { ensureConnectorRegistered, deleteConnector } from '../../../utils/connectorUtils';
import { createAuthority, deleteAuthority } from '../../../utils/authorityUtils';
import { Persona, createKey, createRaProfileOfSetup, uploadCertificate } from '../../../utils/epicVisibility';
import { newKeyMaterial } from '../../../utils/regression/pkiBuilders';
import { L1_PATH, createKeystoreEntity, createKeystoreLocation } from '../../../utils/keystoreEntity';
import { readSmokeState } from '../../../utils/smokeState';

const REGRESSION = ['@epic-367', '@regression', '@exclusive'];

test.describe.configure({ timeout: 240_000 });

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
let cleanup = new Cleanup();
const run = uniqueName('e367f').toLowerCase();

test.beforeAll(async () => {
    test.setTimeout(90_000);
    env = loadEnv();
    grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    admin = adminApi(grant, env);
    persona = await Persona.open(admin, grant, env);
});

test.afterEach(async () => {
    test.setTimeout(test.info().timeout + 300_000);
    try {
        await persona.restore();
    } finally {
        await cleanup.run(admin);
        cleanup = new Cleanup();
    }
});

test.afterAll(async () => {
    try {
        await persona?.dispose();
    } finally {
        await admin?.dispose();
        await grant?.dispose();
    }
});

interface Field { fieldLabel: string; type: string; value?: unknown; multiValue?: boolean }

/** The fields of a catalogue (search or rule filter fields), flattened over its groups. */
async function fieldsOf(api: APIRequestContext, path: string): Promise<Field[]> {
    const groups = (await sendOk(api, 'GET', path)).json as Array<{ searchFieldData?: Field[] }>;
    return groups.flatMap((g) => g.searchFieldData ?? []);
}

function field(fields: Field[], label: string): Field {
    const found = fields.find((f) => f.fieldLabel === label);
    if (!found) throw new Error(`The catalogue has no field "${label}": ${fields.map((f) => f.fieldLabel).join(', ')}`);
    return found;
}

const valueNames = (f: Field): string[] => ((f.value ?? []) as Json[]).map((v) => String(typeof v === 'object' && v !== null ? v.name : v));

/** A field with no value list is offered as typed input: text, or a number for a numeric column. */
function expectTyped(f: Field, what: string): void {
    expect(f.value ?? null, `${what}: no value list`).toBeNull();
    expect(f.type, `${what}: typed input`).not.toBe('list');
}

const CERTIFICATES_SEARCH = '/api/v1/certificates/search';
const KEYS_SEARCH = '/api/v1/keys/search';
const CERTIFICATES_RULES = '/api/v1/resources/certificates/filters/rules';

/** P-cert: certificates list and detail, members on every RA profile, list on RA profile A only, list on authorities. */
const certPersona = (a: { uuid: string; name: string }, raProfileActions: string[] = ['list']) => ({
    allowAllResources: false,
    resources: [
        { name: 'certificates', actions: ['list', 'detail'] },
        { name: 'raProfiles', actions: ['members'], objects: [{ uuid: a.uuid, name: a.name, allow: raProfileActions, deny: [] }] },
        { name: 'authorities', actions: ['list'] },
    ],
});

/** P-cert-a: members on RA profile A only; the resource-wide members grant of P-cert is replaced by the object grant. */
const narrowCertPersona = (a: { uuid: string; name: string }) => ({
    allowAllResources: false,
    resources: [
        { name: 'certificates', actions: ['list', 'detail'] },
        { name: 'raProfiles', actions: [], objects: [{ uuid: a.uuid, name: a.name, allow: ['list', 'members'], deny: [] }] },
        { name: 'authorities', actions: ['list'] },
    ],
});

test.describe('filter value lists', () => {
    test('S32: the filter dropdowns list only values the caller may list', { tag: REGRESSION }, async () => {
        const profileA = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s32-a`);
        const profileB = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s32-b`);
        await createGroup(admin, cleanup, `${run}-s32-g`);
        const entity = await createKeystoreEntity(admin, cleanup, env, `${run}-s32-e`);
        await createKeystoreLocation(admin, cleanup, entity, `${run}-s32-l`, L1_PATH);
        await persona.become(cleanup, `${run}-s32-role`, certPersona(profileA));

        const caller = await fieldsOf(persona.api, CERTIFICATES_SEARCH);
        const administrator = await fieldsOf(admin, CERTIFICATES_SEARCH);

        expect(valueNames(field(caller, 'RA Profile')), 'P-cert: the RA Profile field lists A').toContain(profileA.name);
        expect(valueNames(field(caller, 'RA Profile')), 'P-cert: the RA Profile field does not list B').not.toContain(profileB.name);
        expect(valueNames(field(caller, 'RA Profile')).filter((n) => n !== profileA.name), 'P-cert: the RA Profile field lists A only').toEqual([]);
        for (const label of ['Owner', 'Groups', 'Locations']) expectTyped(field(caller, label), `P-cert: ${label}`);
        for (const label of ['State', 'Validation status']) {
            expect((field(administrator, label).value as unknown[]).length, `${label}: the administrator's list is not empty`).toBeGreaterThan(0);
            expect(field(caller, label).value, `${label}: the same enum list as for the administrator`).toEqual(field(administrator, label).value);
        }

        expect(valueNames(field(administrator, 'RA Profile')), 'administrator: every RA profile').toEqual(expect.arrayContaining([profileA.name, profileB.name]));
        for (const label of ['Owner', 'Groups', 'Locations']) {
            expect(valueNames(field(administrator, label)).length, `administrator: ${label} has values`).toBeGreaterThan(0);
        }
    });

    test('S33: the rule filter fields list only objects the caller may list', { tag: REGRESSION }, async () => {
        const profileA = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s33-a`);
        const profileB = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s33-b`);
        const group = await createGroup(admin, cleanup, `${run}-s33-g`);
        await persona.become(cleanup, `${run}-s33-role`, certPersona(profileA));

        const caller = await fieldsOf(persona.api, CERTIFICATES_RULES);
        expect(valueNames(field(caller, 'RA Profile')), 'P-cert: the RA Profile field lists A only').toEqual([profileA.name]);
        expect(valueNames(field(caller, 'RA Profile')), 'P-cert: B is not listed').not.toContain(profileB.name);
        for (const label of ['Groups', 'Locations']) expect(valueNames(field(caller, label)), `P-cert: ${label} has an empty value list`).toEqual([]);
        expect(valueNames(field(caller, 'Groups')), 'P-cert: the group is not named').not.toContain(group.name);

        await persona.restore();
        await persona.becomeRoleless();
        const nobody = await fieldsOf(persona.api, CERTIFICATES_RULES);
        for (const label of ['RA Profile', 'Groups', 'Locations', 'Owner']) {
            expect(valueNames(field(nobody, label)), `P0: ${label} has an empty value list`).toEqual([]);
        }
    });

    test('S35: values read from stored objects are offered only to a caller who may list every object', { tag: REGRESSION }, async () => {
        const profileA = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s35-a`);
        const keys = newKeyMaterial();
        await uploadCertificate(admin, cleanup, keys, `${run}-s35.example.com`);
        const storedFields = ['Signature Algorithm', 'Key Size'];

        const narrow = narrowCertPersona(profileA);
        await persona.become(cleanup, `${run}-s35-role-narrow`, narrow);
        for (const path of [CERTIFICATES_SEARCH, CERTIFICATES_RULES]) {
            const fields = await fieldsOf(persona.api, path);
            for (const label of storedFields) expectTyped(field(fields, label), `P-cert-a ${path}: ${label}`);
        }

        await persona.restore();
        await persona.become(cleanup, `${run}-s35-role-wide`, certPersona(profileA));
        for (const path of [CERTIFICATES_SEARCH, CERTIFICATES_RULES]) {
            const caller = await fieldsOf(persona.api, path);
            const administrator = await fieldsOf(admin, path);
            for (const label of storedFields) {
                const values = (field(caller, label).value ?? []) as unknown[];
                expect(values.length, `P-cert ${path}: ${label} lists stored values`).toBeGreaterThan(0);
                expect([...values].map(String).sort(), `P-cert ${path}: ${label} the same as for the administrator`).toEqual(((field(administrator, label).value ?? []) as unknown[]).map(String).sort());
            }
        }

        await persona.restore();
        const key = await createKey(admin, cleanup, `${run}-s35-key`);
        // Parameter Set is read from the stored keys; Key Size is a number field for every caller, so it cannot show the difference
        const administratorKeyFields = await fieldsOf(admin, KEYS_SEARCH);
        expect(valueNames(field(administratorKeyFields, 'Parameter Set')).length, 'administrator: Parameter Set lists the stored values').toBeGreaterThan(0);
        const token = (await sendOk(admin, 'GET', `/api/v1/keys/${key.uuid}`)).json as Json;
        const tokenUuid = String(token.tokenInstanceUuid);
        await persona.become(cleanup, `${run}-s35-role-key`, {
            allowAllResources: false,
            resources: [
                { name: 'keys', actions: ['list', 'detail'] },
                { name: 'tokens', actions: [], objects: [{ uuid: tokenUuid, name: String(token.tokenInstanceName), allow: ['list', 'members'], deny: [] }] },
            ],
        });
        expectTyped(field(await fieldsOf(persona.api, KEYS_SEARCH), 'Parameter Set'), 'P-key-t: Parameter Set');
    });

    test('S36: an RA profile under an authority the caller may not list stays out of the filters', { tag: REGRESSION }, async () => {
        const state = readSmokeState();
        if (!state) throw new Error('The authority of the global setup is missing (.smoke-state.json)');
        const setupAuthority = (await sendOk(admin, 'GET', `/api/v1/authorities/${state.authorityUuid}`)).json as Json;
        const authorityY = await createAuthority(admin, {
            name: `${run}-s36-y`, connectorUuid: String(setupAuthority.connectorUuid), wsUrl: env.smoke.ejbcaWsUrl!,
            credential: { uuid: state.credentialUuid, name: state.credentialName },
        });
        // added before its RA profile: the cleanup runs the last added step first, so the authority goes after the profile
        cleanup.add('authority', authorityY.name, () => deleteAuthority(admin, authorityY.uuid));
        const profileB = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s36-by`, authorityY.uuid);
        const profileA = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s36-ax`);

        const authorityX = { uuid: state.authorityUuid, name: state.authorityName };
        await persona.become(cleanup, `${run}-s36-role-x`, {
            allowAllResources: false,
            resources: [
                { name: 'certificates', actions: ['list', 'detail'] },
                { name: 'raProfiles', actions: ['list', 'members'] },
                { name: 'authorities', actions: [], objects: [{ ...authorityX, allow: ['list'], deny: [] }] },
            ],
        });
        for (const path of [CERTIFICATES_SEARCH, CERTIFICATES_RULES]) {
            const names = valueNames(field(await fieldsOf(persona.api, path), 'RA Profile'));
            expect(names, `P-auth-x ${path}: lists A`).toContain(profileA.name);
            expect(names, `P-auth-x ${path}: does not list B-y`).not.toContain(profileB.name);
        }
        const adminNames = valueNames(field(await fieldsOf(admin, CERTIFICATES_RULES), 'RA Profile'));
        expect(adminNames, 'administrator: the rule filter fields list B-y').toContain(profileB.name);
        const objects = ((await sendOk(persona.api, 'GET', '/api/v1/auth/resources/raProfiles/objects')).json as Json[]).map((o) => String(o.name));
        expect(objects, 'P-auth-x: the objects answer holds A').toContain(profileA.name);
        expect(objects, 'P-auth-x: the objects answer does not hold B-y').not.toContain(profileB.name);

        await persona.restore();
        await persona.become(cleanup, `${run}-s36-role-none`, {
            allowAllResources: false,
            resources: [
                { name: 'certificates', actions: ['list', 'detail'] },
                { name: 'raProfiles', actions: ['list', 'members'] },
            ],
        });
        expectTyped(field(await fieldsOf(persona.api, CERTIFICATES_SEARCH), 'RA Profile'), 'P-auth-none: the search catalogue RA Profile');
        expect(valueNames(field(await fieldsOf(persona.api, CERTIFICATES_RULES), 'RA Profile')), 'P-auth-none: the rule filter fields offer no RA profile').toEqual([]);
        expect((await send(persona.api, 'GET', '/api/v1/auth/resources/raProfiles/objects')).status, 'P-auth-none: the objects call').toBe(403);
    });

    test('S37: a connector picker lists only certificates the caller may list', { tag: REGRESSION }, async () => {
        const connectorEnv = externalAuthorityProviderEnv();
        const { connector, registered } = await ensureConnectorRegistered(admin, connectorEnv);
        if (registered) cleanup.add('connector', connector.name, () => deleteConnector(admin, connector.uuid));

        const profileA = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s37-a`);
        const profileB = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s37-b`);
        for (const profile of [profileA, profileB]) await enableRaProfile(admin, profile.authorityUuid, profile.uuid);
        const caA = { uuid: await issueThroughRaProfile(admin, admin, cleanup, { authorityUuid: profileA.authorityUuid, raProfileUuid: profileA.uuid }, `${run}-s37-ca-a.example.com`) };
        const caB = { uuid: await issueThroughRaProfile(admin, admin, cleanup, { authorityUuid: profileB.authorityUuid, raProfileUuid: profileB.uuid }, `${run}-s37-ca-b.example.com`) };

        const attributes = (await sendOk(admin, 'GET', `/api/v1/connectors/${connector.uuid}/attributes/authorityProvider/External`)).json as Json[];
        const labelOf = (a: Json): string => String(a.properties?.label ?? a.label ?? a.name);
        const picker = attributes.find((a) => labelOf(a) === 'CA Certificates');
        if (!picker) throw new Error(`The connector offers no "CA Certificates" attribute: ${attributes.map(labelOf).join(', ')}`);
        const offered = async (api: APIRequestContext): Promise<string[]> => {
            const answer = await sendOk(api, 'POST', `/api/v1/connectors/${connector.uuid}/authorityProvider/External/callback`, { uuid: picker.uuid, name: picker.name });
            return (answer.json as Json[]).map((item) => String(item.data?.uuid));
        };

        // the callback endpoint itself needs a permission on connectors (list and detail)
        const narrow = narrowCertPersona(profileA);
        await persona.become(cleanup, `${run}-s37-role`, { ...narrow, resources: [...narrow.resources, { name: 'connectors', actions: ['list', 'detail'] }] });
        const caller = await offered(persona.api);
        expect(caller, 'P-cert-a: CA-a is offered').toContain(caA.uuid);
        expect(caller, 'P-cert-a: CA-b is not offered').not.toContain(caB.uuid);

        const administrator = await offered(admin);
        expect(administrator, 'administrator: CA-a and CA-b are offered').toEqual(expect.arrayContaining([caA.uuid, caB.uuid]));
    });
});
