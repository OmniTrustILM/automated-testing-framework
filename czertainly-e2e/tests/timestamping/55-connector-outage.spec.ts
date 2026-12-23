import { bringBack, components, describeDisposableOnly, OUTAGE_TIMEOUTS, outageRowBudgetMs, restoreBudgetMs, Role } from '../../utils/timestamping/components';
import { timestampingConfig } from '../../utils/timestamping/config';
import { waitFor } from '../../utils/timestamping/docker';
import { expect, test } from '../../utils/timestamping/fixtures';
import { primaryFamily } from '../../utils/timestamping/provisioning';
import { devTests } from '../../utils/timestamping/tags';
import { describeOutcome, requestTimestamp, TimestampOutcome } from '../../utils/timestamping/tsp';

/**
 * A connector outage reaches the client as an in-band failure, never an HTTP error or a token, and issuing resumes when it is back.
 * On a docker local stack the connector is a container; on the kind ILM it is a Connector scaled to 0 and back to 1.
 */
describeDisposableOnly(test);

test.describe('connector outage @slow', devTests({ slow: true, disruptive: true, kind: true }), () => {
  const parts = components();
  const waits = OUTAGE_TIMEOUTS[parts.name];
  test.describe.configure({ timeout: outageRowBudgetMs(parts.name, 120_000) }); // the recovered-issuance wait
  test.skip(!timestampingConfig().allowDisruption, 'disruptive: set TSA_ALLOW_DISRUPTION=true');
  test.skip(() => !parts.available(), `the ${parts.name} executor is not available`);

  // The titles name the component as the docker stack does, so a row keeps one name on both executors.
  const outages: Array<{ role: Role; name: string; step: RegExp }> = [
    { role: 'cryptographyProvider', name: timestampingConfig().containers.cryptographyProvider, step: /signing/i },
    { role: 'timestampFormatting', name: timestampingConfig().containers.timestampFormatting, step: /formatting/i },
  ];

  const INTERNALS = /exception|sql|com\.otilm|hibernate|nullpointer|stacktrace|host\.docker|http:\/\//i;

  for (const { role, name, step } of outages) {
    test(`a ${name} outage is a system failure and issuing resumes when it returns`, devTests({ slow: true, disruptive: true, kind: true }), async ({ tsp }) => {
      const profileName = primaryFamily().nonQualified.signingProfile.name;
      const part = parts.label(role);
      const before = await requestTimestamp(tsp, { label: `outage-${name}-before`, profileName });
      expect(before.reply?.granted, `issuance before the outage: ${describeOutcome(before)}`).toBe(true);

      let refused: TimestampOutcome;
      try {
        await parts.stop(role);
        const stoppedState = await parts.waitFor(role, 'down', waits.down);
        expect(['down', 'missing'], `${part} is stopped (state: ${stoppedState})`).toContain(stoppedState);
        refused = await requestTimestamp(tsp, { label: `outage-${name}-down`, profileName });
      } finally {
        await parts.start(role);
      }

      expect(refused.httpStatus, describeOutcome(refused)).toBe(200);
      expect(refused.reply?.granted, describeOutcome(refused)).toBe(false);
      expect(refused.reply?.failureInfo, describeOutcome(refused)).toMatch(/system failure/i);
      expect(refused.reply?.statusDescription, 'the rejection names the failed step').toMatch(step);
      const text = `${refused.reply?.statusDescription ?? ''} ${refused.reply?.failureInfo ?? ''}`;
      expect(INTERNALS.test(text), `rejection text leaks internals: "${text}"`).toBe(false);

      const health = await parts.waitFor(role, 'up', waits.up);
      expect(health, `${part} is up again`).toBe('up');
      const recovered = await waitFor(
        () => requestTimestamp(tsp, { label: `outage-${name}-recovered`, profileName }),
        (outcome) => outcome.reply?.granted === true,
        120_000,
        5000,
      );
      expect(recovered.reply?.granted, `issuance after recovery: ${describeOutcome(recovered)}`).toBe(true);
    });
  }

  // The next spec file must find every connector serving again, whatever happened above. A hook gets the project timeout only
  // (not the describe's 900 s): size it to the restores.
  test.afterAll(async () => {
    test.setTimeout(restoreBudgetMs(parts.name, outages.length));
    if (!timestampingConfig().allowDisruption || !parts.available()) return; // no test ran, nothing was stopped
    const leftDown = await bringBack(parts, outages.map((o) => o.role), waits.up);
    expect(leftDown, 'connectors left down after the outage rows').toEqual([]);
  });
});
