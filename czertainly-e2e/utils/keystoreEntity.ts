/**
 * keystoreEntity — an entity of the Keystore Entity Provider with PKCS12 locations, and pushing certificates into them.
 * WHY: the permission tests of Epic ilm#367 (S23, S31) need real locations a certificate can be pushed to and removed from.
 * HOW: the host and the logins come from the environment (`keystoreEntityEnv`); the entity gets a Basic credential made for the test. The attribute
 * schemas are read from the platform and filled by attribute name; a required attribute no rule fills fails the test with the names, never a guessed value.
 */

import { APIRequestContext } from '@playwright/test';
import { KeystoreEntityEnv, TestEnv, keystoreEntityEnv } from './env';
import { AttributeRequest, credentialAttr, secretAttr, stringAttr } from './attributeTypes';
import { findConnectorByName } from './connectorUtils';
import { Cleanup, Json, send, sendOk } from './epicOwnership';

const ENTITY_CONNECTOR = 'Keystore-Entity-Provider';
const KIND = 'Keystore';
export const L1_PATH = '/config/keystores/l1.p12';
export const L2_PATH = '/config/keystores/l2.p12';

interface SchemaAttribute { uuid: string; name: string; contentType: string; properties?: { required?: boolean }; content?: Array<{ data: unknown; reference?: string }> }
type Rule = [RegExp, (attribute: SchemaAttribute) => AttributeRequest];

function fill(what: string, schema: SchemaAttribute[], rules: Rule[]): AttributeRequest[] {
    const filled: AttributeRequest[] = [];
    const unfilled: string[] = [];
    for (const attribute of schema) {
        const rule = rules.find(([name]) => name.test(attribute.name));
        if (rule) filled.push(rule[1](attribute));
        else if (attribute.properties?.required) unfilled.push(`${attribute.name} (${attribute.contentType})`);
    }
    if (unfilled.length > 0) throw new Error(`${what}: no value is known for the required attributes ${unfilled.join(', ')}`);
    return filled;
}

const text = (value: string) => (a: SchemaAttribute): AttributeRequest => stringAttr(a.name, a.uuid, value, a.contentType === 'string' && !!a.content);
const secret = (value: string) => (a: SchemaAttribute): AttributeRequest => secretAttr(a.name, a.uuid, value);

async function schemaOf(admin: APIRequestContext, url: string): Promise<SchemaAttribute[]> {
    return (await sendOk(admin, 'GET', url)).json as SchemaAttribute[];
}

export interface KeystoreEntity { uuid: string; name: string }
export interface KeystoreLocation { uuid: string; name: string; entityUuid: string }

/** An entity on the SSH host of the environment with a Basic credential of its own; both are removed by the cleanup. */
export async function createKeystoreEntity(admin: APIRequestContext, cleanup: Cleanup, env: TestEnv, name: string): Promise<KeystoreEntity> {
    const login: KeystoreEntityEnv = keystoreEntityEnv();
    const credentialConnector = await findConnectorByName(admin, env.smoke.credentialConnectorName as string);
    const entityConnector = await findConnectorByName(admin, ENTITY_CONNECTOR);

    const credentialSchema = await schemaOf(admin, `/api/v1/connectors/${credentialConnector.uuid}/attributes/credentialProvider/Basic`);
    const credential = (await sendOk(admin, 'POST', '/api/v1/credentials', {
        name: `${name}-credential`, connectorUuid: credentialConnector.uuid, kind: 'Basic', customAttributes: [],
        attributes: fill('Basic credential', credentialSchema, [[/^username$/, text(login.username)], [/^password$/, secret(login.password)]]),
    })).json as Json;
    cleanup.add('credential', `${name}-credential`, () => sendOk(admin, 'DELETE', `/api/v1/credentials/${credential.uuid}`));

    const entitySchema = await schemaOf(admin, `/api/v1/connectors/${entityConnector.uuid}/attributes/entityProvider/${KIND}`);
    const entity = (await sendOk(admin, 'POST', '/api/v1/entities', {
        name, connectorUuid: entityConnector.uuid, kind: KIND, customAttributes: [],
        attributes: fill('Keystore entity', entitySchema, [
            [/^host$/, text(login.host)],
            [/^authType$/, text('Basic')],
            [/^credential$/, (a) => credentialAttr(a.name, a.uuid, String(credential.uuid), `${name}-credential`)],
        ]),
    })).json as Json;
    cleanup.add('entity', name, () => sendOk(admin, 'DELETE', `/api/v1/entities/${entity.uuid}`));
    return { uuid: String(entity.uuid), name };
}

/** A location of the entity on a PKCS12 keystore path, enabled. */
export async function createKeystoreLocation(admin: APIRequestContext, cleanup: Cleanup, entity: KeystoreEntity, name: string, path: string): Promise<KeystoreLocation> {
    const login = keystoreEntityEnv();
    const schema = await schemaOf(admin, `/api/v1/entities/${entity.uuid}/attributes/location`);
    const location = (await sendOk(admin, 'POST', `/api/v1/entities/${entity.uuid}/locations`, {
        name, description: 'Epic test location', enabled: true, customAttributes: [],
        attributes: fill(`Location ${name}`, schema, [
            [/path|file/i, text(path)],
            [/type/i, (a) => stringAttr(a.name, a.uuid, 'PKCS12', !!a.content)],
            [/password/i, secret(login.keystorePassword)],
        ]),
    })).json as Json;
    cleanup.add('location', name, () => sendOk(admin, 'DELETE', `/api/v1/entities/${entity.uuid}/locations/${location.uuid}`));
    return { uuid: String(location.uuid), name, entityUuid: entity.uuid };
}

/** Pushes the certificate as `api` (the push attributes are read as `admin`, so a refusal is the push's own) with an alias of the run; the alias stays in the keystore until the certificate is removed from the location. */
export async function pushCertificate(api: APIRequestContext, admin: APIRequestContext, location: KeystoreLocation, certificateUuid: string, alias: string): Promise<{ status: number; text: string }> {
    const login = keystoreEntityEnv();
    const schema = await schemaOf(admin, `/api/v1/entities/${location.entityUuid}/locations/${location.uuid}/attributes/push`);
    const attributes = fill(`Push to ${location.name}`, schema, [
        [/alias/i, text(alias)],
        [/type/i, (a) => stringAttr(a.name, a.uuid, 'PKCS12', !!a.content)],
        [/password/i, secret(login.keystorePassword)],
    ]);
    const answer = await send(api, 'PUT', `/api/v1/entities/${location.entityUuid}/locations/${location.uuid}/certificates/${certificateUuid}`, { attributes });
    return { status: answer.status, text: answer.text };
}

export function removeCertificate(api: APIRequestContext, location: KeystoreLocation, certificateUuid: string) {
    return send(api, 'DELETE', `/api/v1/entities/${location.entityUuid}/locations/${location.uuid}/certificates/${certificateUuid}`);
}

/** The uuids of the locations the certificate is in. */
export async function locationsOf(api: APIRequestContext, certificateUuid: string): Promise<string[]> {
    const body = (await sendOk(api, 'GET', `/api/v1/certificates/${certificateUuid}/locations`)).json as Json;
    return ((body.locations ?? []) as Json[]).map((l) => String(l.uuid));
}

/** Takes the certificate out of the locations it is in, so the keystore keeps nothing of the test; the cleanup then deletes the certificate. */
export async function removeFromLocations(admin: APIRequestContext, locations: KeystoreLocation[], certificateUuid: string): Promise<void> {
    const held = await locationsOf(admin, certificateUuid);
    for (const location of locations.filter((l) => held.includes(l.uuid))) {
        await sendOk(admin, 'DELETE', `/api/v1/entities/${location.entityUuid}/locations/${location.uuid}/certificates/${certificateUuid}`);
    }
}
