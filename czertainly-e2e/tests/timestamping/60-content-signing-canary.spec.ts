import { recordCreated } from '../../utils/regression/ledger/ledger';
import { runName } from '../../utils/regression/ledger/runState';
import { attributeValues, SigningRecordListItem } from '../../utils/timestamping/adminApi';
import { waitFor } from '../../utils/timestamping/docker';
import { expect, test } from '../../utils/timestamping/fixtures';
import { ledgerSpec, primaryFamily, runStartedAt } from '../../utils/timestamping/provisioning';
import { signatureField } from '../../utils/timestamping/signatureOptions';
import { devTests } from '../../utils/timestamping/tags';
import { describeOutcome, requestTimestamp } from '../../utils/timestamping/tsp';

/** Canaries for the ground content signing and timestamping share: the signing engine and the signing records. */
test.describe('content-signing canary', devTests(), () => {
  test('a timestamp produces a signing record that traces back to its token', devTests(), async ({ admin, tsp }) => {
    const primary = primaryFamily();
    const set = primary.nonQualified;
    const outcome = await requestTimestamp(tsp, {
      label: 'record-timestamp',
      profileName: set.signingProfile.name,
    });
    expect(outcome.reply?.granted, describeOutcome(outcome)).toBe(true);

    const serial = outcome.reply!.serialNumberHex!;
    const records = await waitFor(
      () => admin.listSigningRecords(200, set.signingProfile.uuid),
      (all) => all.some((record) => record.timestampTokenSerialNumbers?.includes(serial)),
      60_000,
      2000,
    );

    const record = records.find((candidate) => candidate.timestampTokenSerialNumbers?.includes(serial));
    expect(
      record,
      `no signing record carries token serial '${serial}' (records seen: ${records.length}, artifacts: ${outcome.dir})`,
    ).toBeDefined();
    expect(record!.protocol, 'the record is attributed to the TSP protocol').toBe('tsp');
    expect(record!.signingProfile?.uuid, 'the record names the signing profile that issued the token').toBe(
      set.signingProfile.uuid,
    );

    const detail = await admin.get<{ uuid: string; protocol: string; signingTime: string; dtbs?: string | null }>(
      `/v1/signingRecords/${record!.uuid}`,
    );
    expect(detail.uuid, 'the record detail is retrievable').toBe(record!.uuid);
    expect(Date.parse(detail.signingTime), 'the record carries a parsable signing time').not.toBeNaN();
  });

  test('the timestamping profile exposes a coherent signing-record policy', devTests(), async ({ admin }) => {
    const primary = primaryFamily();
    const profile = await admin.getSigningProfile(primary.nonQualified.signingProfile.uuid);
    const policy = profile.recordPolicy as Record<string, unknown> | undefined;

    expect(policy, 'the signing profile carries a record policy').toBeDefined();
    expect(policy!.recordingEnabled, 'recording is enabled by default').toBe(true);
    expect(
      ['immediate', 'deferred_durable', 'best_effort'],
      `persistence mode was '${policy!.persistenceMode}'`,
    ).toContain(String(policy!.persistenceMode).toLowerCase());
    expect(policy!.recordSignedDocument, 'timestamping does not record a signed document').toBe(false);
  });

  test('the platform still advertises all three signing workflow types', devTests(), async ({ admin }) => {
    const enums = await admin.get<Record<string, Record<string, { code: string }>>>('/v1/enums');
    const workflowTypes = enums.SigningWorkflowType;
    expect(workflowTypes, 'SigningWorkflowType is published in the enum catalogue').toBeDefined();

    const codes = Object.values(workflowTypes).map((entry) => entry.code);
    expect(codes, 'timestamping is still a workflow type').toContain('timestamping');
    expect(codes, 'content signing is still a workflow type').toContain('content_signing');
    expect(codes, 'raw signing is still a workflow type').toContain('raw_signing');
  });

  test('a content-signing profile cannot be built on the timestamping connector, and timestamping still works', devTests(), async ({
    admin,
    tsp,
    ts,
  }, testInfo) => {
    const primary = primaryFamily();
    const set = primary.nonQualified;
    const name = runName(`content-signing-${Date.now().toString(36)}`);
    // Core resolves the signing algorithm before it asks the connector, so the profile signs the way timestamping does.
    const timestampingProfile = await admin.getSigningProfile(set.signingProfile.uuid);
    const offer = await admin.signatureAttributes(set.certificate.uuid);
    const signingOptions = Object.entries(
      attributeValues(timestampingProfile.signingScheme?.signingOperationAttributes ?? []),
    ).map(([option, [value]]) => signatureField(offer, option, value));
    const response = await admin.raw('POST', '/v1/signingProfiles', {
      name,
      workflow: {
        type: 'content_signing',
        family: 'cades',
        level: 'signed',
        signatureFormattingConnectorUuid: ts.connectors.timestampFormatting.uuid,
        signatureFormattingConnectorAttributes: [],
      },
      signingScheme: {
        signingScheme: 'managed',
        managedSigningType: 'static_key',
        certificateUuid: set.certificate.uuid,
        signingOperationAttributes: signingOptions,
      },
      customAttributes: [],
    });

    const body = await response.text();
    if (response.ok()) {
      recordCreated('signingProfiles', { uuid: (JSON.parse(body) as { uuid: string }).uuid, name }, { spec: ledgerSpec(testInfo), note: 'accepted although a refusal was expected' });
    }
    expect(response.status(), `content-signing profile creation: ${body}`).toBe(422);
    expect(body, 'the refusal names the workflow and the feature the connector does not serve').toMatch(/does not serve the Content Signing workflow, which requires the 'contentSigning' feature on signatureFormatting v2/);
    expect(body, 'the refusal names the connector it checked').toContain(ts.connectors.timestampFormatting.name);

    const afterwards = await requestTimestamp(tsp, {
      label: 'canary-timestamp-after-content-signing',
      profileName: set.signingProfile.name,
    });
    expect(afterwards.reply?.granted, `timestamping after the refusal: ${describeOutcome(afterwards)}`).toBe(true);
  });

  test('every timestamp issued during this run carries its token serial number', devTests(), async ({ admin, tsp }) => {
    const primary = primaryFamily();
    // Scoped to this run: the database keeps records of older runs and platform versions.
    const since = runStartedAt();
    const sets = [primary.nonQualified, primary.qualified];
    const issued: string[] = [];
    for (const set of sets) {
      const outcome = await requestTimestamp(tsp, {
        label: `record-serial-coverage-${set.qualified ? 'qualified' : 'non-qualified'}`,
        profileName: set.signingProfile.name,
      });
      expect(outcome.reply?.granted, describeOutcome(outcome)).toBe(true);
      issued.push(outcome.reply!.serialNumberHex!);
    }

    const records: SigningRecordListItem[] = await waitFor(
      async () => (await Promise.all(sets.map((set) => admin.listSigningRecords(1000, set.signingProfile.uuid)))).flat(),
      (all) => issued.every((serial) => all.some((record) => record.timestampTokenSerialNumbers?.includes(serial))),
      60_000,
      2000,
    );

    const fromThisRun = records.filter(
      (record) => record.protocol === 'tsp' && Date.parse(record.createdAt) >= since,
    );
    expect(fromThisRun.length, 'the run produced TSP records').toBeGreaterThanOrEqual(issued.length);

    const withoutSerial = fromThisRun.filter(
      (record) => !record.timestampTokenSerialNumbers || record.timestampTokenSerialNumbers.length === 0,
    );
    expect(
      withoutSerial.map((record) => record.uuid),
      'every TSP record from this run carries the serial number of the token it issued',
    ).toEqual([]);

    for (const set of sets) {
      expect(
        fromThisRun.some((record) => record.signingProfile?.uuid === set.signingProfile.uuid),
        `records exist for '${set.signingProfile.name}'`,
      ).toBe(true);
    }
  });
});
