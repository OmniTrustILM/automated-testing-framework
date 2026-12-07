import { APIRequestContext } from '@playwright/test';
import { bringBack, components, describeDisposableOnly, OUTAGE_TIMEOUTS, outageRowBudgetMs, restoreBudgetMs, Role } from '../../utils/timestamping/components';
import { timestampingConfig } from '../../utils/timestamping/config';
import { waitFor } from '../../utils/timestamping/docker';
import { expect, test } from '../../utils/timestamping/fixtures';
import { isoDurationToMicroseconds } from '../../utils/timestamping/openssl';
import { provisionedFamilies, readSummary } from '../../utils/timestamping/provisioning';
import { devTests } from '../../utils/timestamping/tags';
import { describeOutcome, requestTimestamp, TimestampOutcome } from '../../utils/timestamping/tsp';

/**
 * Time quality gates the qualified profile only: degraded time must not stop the non-qualified one and must stop the qualified one.
 * On a docker local stack the NTP server and the monitor are containers; on the kind ILM the NTP server is a Deployment and the
 * monitor is Core's sidecar, switched by the Platform (each switch recreates Core's pod, so the waits are longer there).
 */
describeDisposableOnly(test);

test.describe('time quality @slow', devTests({ slow: true, disruptive: true, kind: true }), () => {
  const parts = components();
  const waits = OUTAGE_TIMEOUTS[parts.name];
  const requestWait = parts.name === 'kind' ? 300_000 : 180_000;
  test.describe.configure({ timeout: outageRowBudgetMs(parts.name, 2 * requestWait) }); // degraded, then recovered
  test.skip(!timestampingConfig().allowDisruption, 'disruptive: set TSA_ALLOW_DISRUPTION=true');
  test.skip(() => !parts.available(), `the ${parts.name} executor is not available`);

  const outageRoles: Role[] = ['ntp', 'timeQualityMonitor'];

  async function qualifiedStopsAndResumes(
    tsp: APIRequestContext,
    role: Role,
    labelBase: string,
    expectedAccuracy: number,
  ): Promise<void> {
    const families = provisionedFamilies();
    const [leading] = families;
    const qualified = leading.qualified.signingProfile.name;
    const part = parts.label(role);

    for (const family of families) {
      const baseline = await requestTimestamp(tsp, {
        label: `${labelBase}-baseline-${family.label}`,
        profileName: family.qualified.signingProfile.name,
      });
      expect(
        baseline.reply?.granted,
        `${family.label} qualified issuance before the outage: ${describeOutcome(baseline)}`,
      ).toBe(true);
    }

    try {
      await parts.stop(role);
      const stoppedState = await parts.waitFor(role, 'down', waits.down);
      expect(['down', 'missing'], `${part} is stopped (state: ${stoppedState})`).toContain(stoppedState);

      const degraded = await waitFor(
        () => requestTimestamp(tsp, { label: `${labelBase}-degraded`, profileName: qualified }),
        (outcome) => outcome.reply?.granted === false,
        requestWait,
        5000,
      );
      expect(degraded.reply?.granted, `qualified issuance during the outage: ${describeOutcome(degraded)}`).toBe(false);
      expect(
        `${degraded.reply?.failureInfo ?? ''} ${degraded.reply?.statusDescription ?? ''}`.toLowerCase(),
        'the rejection names the time source as the reason',
      ).toMatch(/time/);

      // The platform has noticed by now, so any other qualified profile must already refuse.
      for (const family of families.slice(1)) {
        const alsoDegraded = await requestTimestamp(tsp, {
          label: `${labelBase}-degraded-${family.label}`,
          profileName: family.qualified.signingProfile.name,
        });
        expect(
          alsoDegraded.reply?.granted,
          `${family.label} qualified issuance during the outage: ${describeOutcome(alsoDegraded)}`,
        ).toBe(false);
      }

      for (const family of families) {
        const plain = await requestTimestamp(tsp, {
          label: `${labelBase}-degraded-non-qualified-${family.label}`,
          profileName: family.nonQualified.signingProfile.name,
        });
        expect(
          plain.reply?.granted,
          `${family.label} non-qualified issuance must survive the outage: ${describeOutcome(plain)}`,
        ).toBe(true);
      }
    } finally {
      await parts.start(role);
    }

    const health = await parts.waitFor(role, 'up', waits.up);
    expect(health, `${part} is up again`).toBe('up');

    const recovered = await waitFor(
      () => requestTimestamp(tsp, { label: `${labelBase}-recovered`, profileName: qualified }),
      (outcome) => outcome.reply?.granted === true,
      requestWait,
      5000,
    );
    expect(recovered.reply?.granted, `qualified issuance after recovery: ${describeOutcome(recovered)}`).toBe(true);
    expect(recovered.reply?.accuracyMicroseconds, 'configured accuracy is stated again').toBe(expectedAccuracy);

    for (const family of families.slice(1)) {
      const alsoRecovered = await requestTimestamp(tsp, {
        label: `${labelBase}-recovered-${family.label}`,
        profileName: family.qualified.signingProfile.name,
      });
      expect(
        alsoRecovered.reply?.granted,
        `${family.label} qualified issuance after recovery: ${describeOutcome(alsoRecovered)}`,
      ).toBe(true);
      expect(
        alsoRecovered.reply?.accuracyMicroseconds,
        `${family.label} states the configured accuracy again`,
      ).toBe(expectedAccuracy);
    }
  }

  test('qualified timestamps stop while the NTP source is gone and resume when it returns', devTests({ slow: true, disruptive: true, kind: true }), async ({ tsp, ts }) => {
    await qualifiedStopsAndResumes(tsp, 'ntp', 'time-quality', isoDurationToMicroseconds(ts.timeQuality.accuracy));
  });

  test('qualified timestamps stop while the time-quality monitor is gone and resume when it returns', devTests({ slow: true, disruptive: true, kind: true }), async ({
    tsp,
    ts,
  }) => {
    await qualifiedStopsAndResumes(
      tsp,
      'timeQualityMonitor',
      'time-quality-monitor',
      isoDurationToMicroseconds(ts.timeQuality.accuracy),
    );
  });

  // Whatever happened above, the next spec file must find an environment that can issue qualified timestamps.
  // A hook gets the project timeout only (not the describe's 900 s): size it to the restores and the qualified-issuance wait.
  test.afterAll(async ({ tsp }) => {
    test.setTimeout(restoreBudgetMs(parts.name, outageRoles.length, requestWait));
    if (!timestampingConfig().allowDisruption || !parts.available() || readSummary().status !== 'ready') return;
    const [leading] = provisionedFamilies();
    const leftDown = await bringBack(parts, outageRoles, waits.up);
    expect(leftDown, 'parts of the stack left down after the time-quality rows').toEqual([]);
    const restored: TimestampOutcome = await waitFor(
      () =>
        requestTimestamp(tsp, {
          label: 'time-quality-restore',
          profileName: leading.qualified.signingProfile.name,
        }),
      (outcome) => outcome.reply?.granted === true,
      requestWait,
      5000,
    );
    expect(
      restored.reply?.granted,
      `the environment was left unable to issue qualified timestamps: ${describeOutcome(restored)}`,
    ).toBe(true);
  });
});
