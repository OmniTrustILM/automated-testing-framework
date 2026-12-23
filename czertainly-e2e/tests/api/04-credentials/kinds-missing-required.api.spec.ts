/**
 * API-GEN-41, API-GEN-42 — A credential of the kind ApiKey or SoftKeyStore without a required attribute is refused by the connector and
 * relayed as 422 (ilm#428, interfaces#898).
 */
import { expect, test } from '../../../fixtures/regressionFixtures';
import { refused422 } from '../../../utils/regression/inventory/configProbes';
import { adoptByName, probeCredential } from '../../../utils/regression/inventory/credentialsApi';
import { kindBody, KINDS, kindSetup, omittableRequired, withoutAttribute, type BuiltAttributes, type CredentialKind, type KindConnector } from '../../../utils/regression/inventory/credentialKinds';
import { labelOf } from '../../../utils/regression/inventory/raProfileValidation';
import { escapeRegExp } from '../../../utils/regression/text';
import { ownName } from '../../../utils/regression/ledger/runState';
import { testMeta, tags } from '../../../utils/regression/tags';
import type { GuardedApi } from '../../../utils/regression/guard/types';

const ISSUE = 'ilm#428';

async function setupOf(kind: CredentialKind, api: GuardedApi): Promise<{ connector: KindConnector; built: BuiltAttributes }> {
    const setup = await kindSetup(api, kind);
    test.skip('skip' in setup, 'skip' in setup ? setup.skip : '');
    return setup as { connector: KindConnector; built: BuiltAttributes };
}

test.describe('credential kinds: required attributes', { tag: tags.api }, () => {
    for (const { kind, id, suffix } of KINDS) {
        test(`a ${kind} credential without a required attribute is refused 422`,
            testMeta({ id, row: 'missing-required', prio: 'P2', issue: ISSUE, rule: ['the connector decides the required attributes and its 422 is relayed as 422 (interfaces#898)', 'the credential row is saved before the attribute lookup fails (core#2512): an orphan is adopted and removed'] }),
            async ({ api, own }) => {
                const { connector, built } = await setupOf(kind, api);
                const omit = omittableRequired(connector.defs, built.attributes);
                test.skip(!omit.length, `${connector.name}: the ${kind} kind has no required attribute to leave out`);
                for (const attribute of omit) {
                    await test.step(`without ${attribute}`, async () => {
                        const name = ownName(`${suffix}-no-${attribute}`.slice(0, 40));
                        const probe = await probeCredential(api, own.spec, await kindBody(api, connector, kind, name, withoutAttribute(built.attributes, attribute)), `${kind} create without ${attribute}`);
                        await adoptByName(api, '/api/v1/credentials', 'credentials', name, own.spec, `orphan of a refused ${kind} create without ${attribute}`);
                        const messages = refused422(probe);
                        const def = connector.defs.find((d) => d.name === attribute) ?? {};
                        expect(messages.join(' ').toLowerCase(), `the refusal names ${attribute}`).toMatch(new RegExp(`${escapeRegExp(labelOf(def))}|${escapeRegExp(attribute)}`.toLowerCase()));
                    });
                }
            });
    }
});
