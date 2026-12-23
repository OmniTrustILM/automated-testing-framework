/**
 * authority-metadata — Epic ilm#658: the ACME account an ACME authority's connection check returns as authority metadata.
 * Runs against Let's Encrypt staging: saving the authority registers an account there, no certificate is ordered.
 * Needs a connected acme-connector (`ACME_CONNECTOR_NAME`, default: the first connector named like "acme"); the account keys go into a
 * vault profile the test creates. Not @regression: an outage of LE staging must not turn the nightly red, so it runs in the weekly Epic step.
 * A connector answering 204 is covered in Core's tests.
 */
import type { APIRequestContext } from '@playwright/test';
import { AuthorityPage } from '../../../pages/AuthorityPage';
import { expect, getAuthenticatedApiContext, loginAsSmokeUser, test } from '../../../fixtures/testFixtures';
import { recordCleanupFailure, statusOf } from '../../../utils/cleanupLedger';
import { Json, send, sendOk } from '../../../utils/epicOwnership';
import {
    ACCOUNT_THUMBPRINT, ACCOUNT_URL, AccountKey, AcmeConnector, acmeAuthorityAttributes, attributeValue, createAccountKey, deleteAccountKey,
    deleteRunVaultProfile, findAcmeConnector, findAuthorityByName, LE_STAGING_DIRECTORY, metadataCount, metadataValues, MISSING_DIRECTORY,
    saveAuthority,
} from '../../../utils/epicAuthorityMetadata';
import { createEnabledVaultProfile, VaultProfileRef } from '../../../utils/epicVisibility';
import { requiredCustomAttributes } from '../../../utils/regression/customAttributes';
import { AUTHORITY_CREATE_MS } from '../../../utils/regression/timeouts';
import { uniqueName } from '../../../utils/names';

const TAGS = ['@epic-658'];
/** Each save waits for the connector's check against LE staging (up to 90 s). */
const TEST_TIMEOUT_MS = 480_000;
const LE_STAGING_ACCOUNT = /^https:\/\/acme-staging-v02\.api\.letsencrypt\.org\/acme\/acct\/\d+$/;

// A trace records request bodies, and the account key secrets carry private keys.
test.use({ trace: 'off' });

test.describe('@epic-658 authority metadata', () => {
    test.describe.configure({ timeout: TEST_TIMEOUT_MS });

    let authorityName: string | undefined;
    /** Set while the create request is out: if it is cut off, Core may still store the authority when its connector check ends. */
    let createInFlight = false;
    let authorityUuid: string | undefined;
    const keys: AccountKey[] = [];
    let vaultProfile: VaultProfileRef | undefined;

    test.afterEach(async ({ request, env }) => {
        // the hook may wait about 4 minutes (a cut-off create, slow key removals): the token must outlive it
        const api = await getAuthenticatedApiContext(request, env, { minLifetimeMs: TEST_TIMEOUT_MS });
        let blockedBy: string | undefined;
        try {
            if (!authorityUuid && authorityName) {
                try {
                    authorityUuid = await findAuthorityByName(api, authorityName, createInFlight ? AUTHORITY_CREATE_MS + 30_000 : 0);
                    if (!authorityUuid && createInFlight) {
                        recordCleanupFailure({ resource: 'authorities', name: authorityName, message: 'the create was cut off and the authority did not appear; it may still be stored' });
                    }
                } catch (e) {
                    blockedBy = `authorities ${authorityName}`;
                    recordCleanupFailure({ resource: 'authorities', name: authorityName, status: statusOf(e), message: String(e) });
                }
            }
            if (authorityUuid) {
                try {
                    const answer = await send(api, 'DELETE', `/api/v1/authorities/${authorityUuid}`);
                    if (answer.status !== 404 && (answer.status < 200 || answer.status >= 300)) {
                        blockedBy = `authorities ${authorityUuid}`;
                        recordCleanupFailure({ resource: 'authorities', uuid: authorityUuid, status: answer.status, message: answer.text.slice(0, 300) });
                    }
                } catch (e) {
                    blockedBy = `authorities ${authorityUuid}`;
                    recordCleanupFailure({ resource: 'authorities', uuid: authorityUuid, status: statusOf(e), message: String(e) });
                }
            }
            let keysLeft = false;
            for (const key of keys) {
                try {
                    await deleteAccountKey(api, key.uuid);
                } catch (e) {
                    keysLeft = true;
                    recordCleanupFailure({ resource: 'secrets', uuid: key.uuid, name: key.name, status: statusOf(e), message: String(e), blockedBy });
                }
            }
            if (vaultProfile && keysLeft) {
                // Core refuses to delete a vault profile that still holds secrets
                recordCleanupFailure({ resource: 'vaultProfiles', uuid: vaultProfile.profileUuid, name: vaultProfile.name, message: 'kept: its account keys are still there', blockedBy: 'secrets' });
            } else if (vaultProfile) {
                try {
                    await deleteRunVaultProfile(api, vaultProfile);
                } catch (e) {
                    recordCleanupFailure({ resource: 'vaultProfiles', uuid: vaultProfile.profileUuid, name: vaultProfile.name, status: statusOf(e), message: String(e) });
                }
            }
        } finally {
            authorityName = undefined;
            createInFlight = false;
            authorityUuid = undefined;
            keys.length = 0;
            vaultProfile = undefined;
            await api.dispose();
        }
    });

    test('S1-S4: create, edit with a new key, failed edit and delete of an ACME authority', { tag: TAGS }, async ({ page, request, env }) => {
        const run = uniqueName('atf-e658').toLowerCase();
        const api: APIRequestContext = await getAuthenticatedApiContext(request, env, { minLifetimeMs: TEST_TIMEOUT_MS });
        try {
            const connector = await findAcmeConnector(api, process.env.ACME_CONNECTOR_NAME || undefined);
            expect(connector, 'a connected acme-connector with a v3 authority interface (ACME_CONNECTOR_NAME)').toBeDefined();
            const vault = await createEnabledVaultProfile(api, `${run}-vp`, (profile) => { vaultProfile = profile; });
            const acme = connector as AcmeConnector;
            const customAttributes = await requiredCustomAttributes(api, 'authorities', 'qa');
            const read = async (): Promise<Json> => (await sendOk(api, 'GET', `/api/v1/authorities/${authorityUuid}`)).json as Json;
            const edit = (directoryUrl: string, key: AccountKey) =>
                saveAuthority(api, 'PUT', `/api/v1/authorities/${authorityUuid}`, { attributes: acmeAuthorityAttributes(directoryUrl, key), customAttributes });
            const newKey = (suffix: string): Promise<AccountKey> => createAccountKey(api, vault, `${run}-${suffix}`, (key) => keys.push(key));

            const key1 = await newKey('key-1');
            let accountUrl = '';

            await test.step('S1: create shows the account URL and thumbprint (API and UI)', async () => {
                authorityName = run;
                createInFlight = true;
                const created = await saveAuthority(api, 'POST', '/api/v1/authorities', {
                    name: run, connectorUuid: acme.uuid, interfaceUuid: acme.interfaceUuid,
                    attributes: acmeAuthorityAttributes(LE_STAGING_DIRECTORY, key1), customAttributes,
                });
                createInFlight = false;
                const createdUuid = (created.json as Json | undefined)?.uuid;
                if (createdUuid) authorityUuid = String(createdUuid);
                expect(created.status, `the create: ${created.text.slice(0, 300)}`).toBe(201);

                const detail = await read();
                const values = metadataValues(detail, acme.uuid);
                accountUrl = String(values[ACCOUNT_URL]);
                expect(accountUrl, 'the account URL').toMatch(LE_STAGING_ACCOUNT);
                expect(values[ACCOUNT_THUMBPRINT], 'the thumbprint of key 1').toBe(key1.thumbprint);
                expect(((detail.metadata ?? []) as Json[]).find((m) => m.connectorUuid === acme.uuid)?.connectorName).toBe(acme.name);

                const authorities = new AuthorityPage(page);
                await loginAsSmokeUser(page, env);
                await authorities.openDetail(String(authorityUuid));
                await expect(authorities.metadataWidget()).toBeVisible();
                const dialog = await authorities.openConnectorMetadata(acme.name);
                await expect(dialog).toContainText(accountUrl);
                await expect(dialog).toContainText(key1.thumbprint);
            });

            const key2 = await newKey('key-2');
            await test.step('S2: an edit with a new account key changes the thumbprint', async () => {
                const answer = await edit(LE_STAGING_DIRECTORY, key2);
                expect(answer.status, `the edit: ${answer.text.slice(0, 300)}`).toBe(200);
                const detail = await read();
                const values = metadataValues(detail, acme.uuid);
                expect(values[ACCOUNT_THUMBPRINT], 'the thumbprint of key 2').toBe(key2.thumbprint);
                expect(values[ACCOUNT_THUMBPRINT], 'the thumbprint changed from key 1').not.toBe(key1.thumbprint);
                expect(values[ACCOUNT_URL], 'a new key registers a new account').toMatch(LE_STAGING_ACCOUNT);
                expect(values[ACCOUNT_URL], 'the account URL of key 2').not.toBe(accountUrl);
                expect(metadataValues(answer.json as Json, acme.uuid), 'the edit answer carries the same metadata').toEqual(values);
                expect(metadataCount(detail, ACCOUNT_URL), 'the set is replaced, not appended').toBe(1);
                expect(metadataCount(detail, ACCOUNT_THUMBPRINT)).toBe(1);
            });

            await test.step('S3: a failed check on edit keeps the attributes and the metadata', async () => {
                const before = await read();
                const answer = await edit(MISSING_DIRECTORY, key1);
                expect(answer.status, `the edit with a directory that answers 404: ${answer.text.slice(0, 300)}`).toBe(502);
                expect(answer.text, 'the refusal names the failed directory read').toMatch(/ACME directory/);
                const after = await read();
                expect(after.metadata, 'the metadata').toEqual(before.metadata);
                expect(attributeValue(after, 'data_directoryUrl')).toBe(LE_STAGING_DIRECTORY);
                expect(attributeValue(after, 'data_accountKey')).toEqual(expect.objectContaining({ uuid: key2.uuid }));
            });

            await test.step('S4: delete removes the authority and its metadata from every read', async () => {
                const answer = await send(api, 'DELETE', `/api/v1/authorities/${authorityUuid}`);
                expect(answer.status, `the delete: ${answer.text.slice(0, 300)}`).toBe(204);
                const gone = await send(api, 'GET', `/api/v1/authorities/${authorityUuid}`);
                expect(gone.status, 'the deleted authority').toBe(404);
                const list = (await sendOk(api, 'GET', '/api/v1/authorities')).json as Json[];
                expect(list.some((a) => a.uuid === authorityUuid), 'the authority list').toBe(false);
                authorityUuid = undefined;
                authorityName = undefined;
            });
        } finally {
            await api.dispose();
        }
    });
});
