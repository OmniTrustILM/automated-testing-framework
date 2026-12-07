/**
 * API-GEN-41, API-GEN-42 — Credentials of the kinds ApiKey and SoftKeyStore are created, read back masked and deleted (ilm#428).
 */
import { expect, test } from '../../../fixtures/regressionFixtures';
import { deleteOwnAndProveGone } from '../../../utils/regression/inventory/configProbes';
import { attributeOf, containsSecret, contentWithData, findRowByUuid, readCredential } from '../../../utils/regression/inventory/credentialsApi';
import { createOwnKindCredential, KINDS, kindSetup, type BuiltAttributes, type CredentialKind, type KindConnector } from '../../../utils/regression/inventory/credentialKinds';
import { readAnswer } from '../../../utils/regression/inventory/searchApi';
import { testMeta, tags } from '../../../utils/regression/tags';
import type { GuardedApi } from '../../../utils/regression/guard/types';
import type { JsonObject } from '../../../utils/regression/json';

const ISSUE = 'ilm#428';

async function setupOf(kind: CredentialKind, api: GuardedApi): Promise<{ connector: KindConnector; built: BuiltAttributes }> {
    const setup = await kindSetup(api, kind);
    test.skip('skip' in setup, 'skip' in setup ? setup.skip : '');
    return setup as { connector: KindConnector; built: BuiltAttributes };
}

test.describe('credential kinds', { tag: tags.api }, () => {
    for (const { kind, id, suffix } of KINDS) {
        test(`an own ${kind} credential is created, read back with masked secrets and deleted`,
            testMeta({ id, row: 'create-read-delete', prio: 'P2', issue: ISSUE, rule: ['SECRET content is serialised with data null: ResponseAttributeSerializer; core#202, interfaces#125', 'the attributes of a credential come from its kind: GET /v1/connectors/{uuid}/attributes/credentialProvider/{kind}', 'delete: 204, then 404'] }),
            async ({ api, own }) => {
                const { connector, built } = await setupOf(kind, api);
                const credential = await createOwnKindCredential(api, own.spec, suffix, { connector, kind, attributes: built.attributes });

                await test.step('the 201 answer carries no secret', async () => {
                    for (const secret of built.secrets) expect(containsSecret(credential.createText, secret), 'a plain secret is not in the create answer').toBe(false);
                });
                await test.step('the detail shows the kind and connector and masks every secret attribute', async () => {
                    const read = await readCredential(api, credential.uuid);
                    expect(read.status, read.text.slice(0, 300)).toBe(200);
                    const detail = read.json as JsonObject;
                    expect([detail.name, detail.kind, detail.connectorUuid]).toEqual([credential.name, kind, connector.uuid]);
                    for (const a of (detail.attributes ?? []) as JsonObject[]) {
                        if (String(a.contentType).toLowerCase() === 'secret') expect(contentWithData(a), `attribute ${String(a.name)}: no secret data`).toEqual([]);
                    }
                    expect(built.attributes.every((a) => attributeOf(detail, String(a.name))), 'every attribute sent is listed in the detail').toBe(true);
                    for (const secret of built.secrets) expect(containsSecret(read.text, secret), 'a plain secret is not in the detail').toBe(false);
                });
                await test.step('the list has the credential and no plain secret', async () => {
                    const list = await readAnswer(api, '/api/v1/credentials');
                    expect(list.status, list.text.slice(0, 300)).toBe(200);
                    const row = (list.json as JsonObject[]).find((r) => r.uuid === credential.uuid);
                    expect(row, 'the own credential is listed').toBeTruthy();
                    expect(row!.kind).toBe(kind);
                    for (const secret of built.secrets) expect(containsSecret(list.text, secret), 'a plain secret is not in the list').toBe(false);
                });
                await deleteOwnAndProveGone(api, 'credentials', credential, 'Credential', own.spec);
                expect(await findRowByUuid(api, '/api/v1/credentials', credential.uuid), 'the credential is not listed any more').toBeUndefined();
            });
    }
});
