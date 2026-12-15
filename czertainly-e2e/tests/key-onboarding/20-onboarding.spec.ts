import type { TestInfo } from '@playwright/test';
import { KeyDetail, OnboardingResult } from '../../utils/keyOnboarding/adminApi';
import { requestAttribute } from '../../utils/keyOnboarding/attributes';
import { expect, keyPairMetaOf, onboardedKey, plantedKeyByStorageName, test } from '../../utils/keyOnboarding/fixtures';
import { signThroughCore, verifiesWithRecordedPublicKey } from '../../utils/keyOnboarding/signing';
import { ledgerSpec, recordOwnKeyItems } from '../../utils/keyOnboarding/provisioning';
import { devTests } from '../../utils/keyOnboarding/tags';
import type { Provisioning } from '../../utils/keyOnboarding/types';
import { recordCreated } from '../../utils/regression/ledger/ledger';
import { runName } from '../../utils/regression/ledger/runState';

const COST_CENTER = { attribute: runName('cost-center'), value: 'Payments' };

/** Teardown removes the keys recorded here, including a duplicate from a second onboarding that Core failed to refuse. */
function recordOnboardedKeys(results: OnboardingResult[], provisioned: Provisioning, testInfo: TestInfo): { uuid: string; name: string }[] {
  const onboarded = results.filter((result) => result.outcome === 'onboarded').map(onboardedKey);
  for (const key of onboarded) {
    recordCreated('keys', key, {
      spec: ledgerSpec(testInfo),
      note: 'onboarded token key',
      parents: { token: provisioned.token.uuid, tokenProfile: provisioned.tokenProfile.uuid },
    });
  }
  return onboarded;
}

test.describe.serial('Onboarding key pairs from a token', devTests(), () => {
  let results: OnboardingResult[];
  let chosenEcName: string;

  test('onboards the selected keys under their names, a private key without its public key included', devTests(), async ({ admin, provisioned }, testInfo) => {
    const keys = await admin.allTokenKeys(provisioned.token.uuid, provisioned.tokenProfile.uuid);
    const costCenter = await admin.keyCustomAttribute(COST_CENTER.attribute, (uuid) =>
      recordCreated('customAttributes', { uuid, name: COST_CENTER.attribute }, { spec: ledgerSpec(testInfo), note: 'own custom attribute on keys (not required)' }),
    );
    chosenEcName = `${provisioned.planted.ec}-edge-signer`;

    results = (
      await admin.onboardTokenKeys(
        provisioned.token.uuid,
        provisioned.tokenProfile.uuid,
        [
          { keyPairMeta: keyPairMetaOf(keys, provisioned.planted.rsa) },
          { keyPairMeta: keyPairMetaOf(keys, provisioned.planted.ec), name: chosenEcName },
          { keyPairMeta: keyPairMetaOf(keys, provisioned.planted.orphan) },
        ],
        [requestAttribute(costCenter, [{ data: COST_CENTER.value }])],
      )
    ).results;
    const onboarded = recordOnboardedKeys(results, provisioned, testInfo);
    for (const key of onboarded) {
      // The signing rows name the private item: the guard lets them through only for an item with its own line.
      recordOwnKeyItems(await admin.get<KeyDetail>(`/v1/keys/${key.uuid}`), ledgerSpec(testInfo), 'item of an onboarded token key');
    }

    expect(results.map((result) => result.outcome)).toEqual(['onboarded', 'onboarded', 'onboarded']);
    expect(onboardedKey(results[0]).name).toBe(provisioned.planted.rsa);
    expect(onboardedKey(results[1]).name).toBe(chosenEcName);
    expect(onboardedKey(results[2]).name).toBe(provisioned.planted.orphan);
    const orphan = await admin.get<KeyDetail>(`/v1/keys/${onboardedKey(results[2]).uuid}`);
    expect(orphan.items.map((item) => item.type)).toEqual(['Private']);
  });

  test('records an onboarded key as disabled, not exportable and with the custom attributes sent', devTests(), async ({ admin, provisioned }) => {
    const key = await admin.get<KeyDetail>(`/v1/keys/${onboardedKey(results[0]).uuid}`);

    expect(key.tokenProfileUuid).toBe(provisioned.tokenProfile.uuid);
    expect(key.items).toHaveLength(2);
    for (const item of key.items) {
      expect(item).toMatchObject({ state: 'active', enabled: false, exportable: false });
    }
    const costCenter = key.customAttributes?.find((attribute) => attribute.name === COST_CENTER.attribute);
    expect(costCenter?.content?.map((content) => content.data)).toEqual([COST_CENTER.value]);
  });

  for (const [label, resultIndex] of [
    ['an RSA key under a SHA-1 sized ID', 0],
    ['an EC key under a short ID', 1],
  ] as const) {
    test(`signs through Core with ${label} once it is enabled`, devTests(), async ({ admin, provisioned }) => {
      const { uuid } = onboardedKey(results[resultIndex]);
      await admin.enableKey(uuid);
      const key = await admin.get<KeyDetail>(`/v1/keys/${uuid}`);
      const data = Buffer.from(`signed by ${key.name}`);

      const signature = await signThroughCore(admin, provisioned, key, data);

      expect(verifiesWithRecordedPublicKey(key, data, signature)).toBe(true);
    });
  }

  test('lists the onboarded pairs as held by their keys and refuses to onboard one again', devTests(), async ({ admin, provisioned }, testInfo) => {
    const keys = await admin.allTokenKeys(provisioned.token.uuid, provisioned.tokenProfile.uuid);
    const rsa = plantedKeyByStorageName(keys, provisioned.planted.rsa);

    const again = (
      await admin.onboardTokenKeys(provisioned.token.uuid, provisioned.tokenProfile.uuid, [
        { keyPairMeta: keyPairMetaOf(keys, provisioned.planted.rsa) },
      ])
    ).results;
    recordOnboardedKeys(again, provisioned, testInfo);

    expect(rsa).toMatchObject({ status: 'inInventory', inventoryKeyUuid: onboardedKey(results[0]).uuid });
    expect(plantedKeyByStorageName(keys, provisioned.planted.ec)).toMatchObject({ status: 'inInventory', inventoryKeyName: chosenEcName });
    expect(again).toMatchObject([
      {
        outcome: 'blocked',
        status: 'inInventory',
        keyUuid: onboardedKey(results[0]).uuid,
        reason: expect.stringContaining(provisioned.planted.rsa),
      },
    ]);
  });

  test('lists the onboarded private key as held by its key', devTests(), async ({ admin, provisioned }) => {
    const keys = await admin.allTokenKeys(provisioned.token.uuid, provisioned.tokenProfile.uuid);

    expect(plantedKeyByStorageName(keys, provisioned.planted.orphan)).toMatchObject({
      status: 'inInventory',
      privateOnly: true,
      inventoryKeyUuid: onboardedKey(results[2]).uuid,
    });
  });

  test('refuses to onboard the private key again', devTests(), async ({ admin, provisioned }, testInfo) => {
    const keys = await admin.allTokenKeys(provisioned.token.uuid, provisioned.tokenProfile.uuid);

    const again = (
      await admin.onboardTokenKeys(provisioned.token.uuid, provisioned.tokenProfile.uuid, [
        { keyPairMeta: keyPairMetaOf(keys, provisioned.planted.orphan) },
      ])
    ).results;
    recordOnboardedKeys(again, provisioned, testInfo);

    expect(again).toMatchObject([
      {
        outcome: 'blocked',
        status: 'inInventory',
        keyUuid: onboardedKey(results[2]).uuid,
        reason: expect.stringContaining(provisioned.planted.orphan),
      },
    ]);
  });

  test('refuses the metadata of a listed pair stripped of its content', devTests(), async ({ admin, provisioned }) => {
    const keys = await admin.allTokenKeys(provisioned.token.uuid, provisioned.tokenProfile.uuid);
    const stripped = keyPairMetaOf(keys, provisioned.planted.rsa).map((attribute) => ({ ...attribute, content: undefined }));

    const response = await admin.raw(
      'POST',
      `/v1/tokens/${provisioned.token.uuid}/tokenProfiles/${provisioned.tokenProfile.uuid}/tokenKeys/onboard`,
      { keys: [{ keyPairMeta: stripped }] },
    );

    expect(response.status()).toBe(422);
    expect(await response.text()).toContain('content is required');
  });
});
