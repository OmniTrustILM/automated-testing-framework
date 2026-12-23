import { components, skipUnlessDisposableStack } from '../../utils/timestamping/components';
import { expect, test } from '../../utils/timestamping/fixtures';
import { cryptographyConnectors } from '../../utils/timestamping/provisioning';
import { devTests } from '../../utils/timestamping/tags';

/** The environment itself, asserted before anything is blamed on the code under test: a failure here means the stack is broken. */
test.describe('environment', devTests(), () => {
  // Containers on a docker local stack, pods of ilm and ejbca on the kind ILM (utils/timestamping/components.ts).
  const parts = components();

  test('Core answers its health probes', devTests(), async ({ admin }) => {
    const liveness = await admin.raw('GET', '/v1/health/liveness');
    expect(liveness.status(), 'Core liveness').toBe(200);

    const readiness = await admin.raw('GET', '/v1/health/readiness');
    expect(readiness.status(), 'Core readiness').toBe(200);
  });

  test('every part of the stack is up', devTests({ local: true, kind: true }), async () => {
    skipUnlessDisposableStack();
    test.skip(!parts.available(), `the ${parts.name} executor is not available`);
    const notUp = await parts.notUp();
    expect(notUp, `parts not up: ${JSON.stringify(notUp)}`).toEqual([]);
  });

  test('the connectors backing timestamping are connected and healthy', devTests(), async ({ admin, ts }) => {
    const expected = [
      ts.connectors.credentialProvider,
      ts.connectors.ejbca,
      ...cryptographyConnectors(),
      ts.connectors.timestampFormatting,
      ts.connectors.vault,
    ];
    const alwaysV2 = [ts.connectors.timestampFormatting.uuid, ts.connectors.vault.uuid];

    const connectors = await admin.get<
      Array<{ uuid: string; name: string; status: string; functionGroups?: unknown[] }>
    >('/v1/connectors');
    for (const connector of expected) {
      const registered = connectors.find((candidate) => candidate.uuid === connector.uuid);
      expect(registered, `connector '${connector.name}' (${connector.uuid}) is registered`).toBeDefined();
      expect(registered!.status, `connector '${connector.name}' status`).toBe('connected');

      const servesV1 = (registered!.functionGroups ?? []).length > 0 && !alwaysV2.includes(connector.uuid);
      if (servesV1) {
        const health = await admin.get<{ status: string }>(`/v1/connectors/${connector.uuid}/health`);
        expect(health.status, `connector '${connector.name}' health`).toBe('ok');
      } else {
        const health = await admin.get<{ status: string }>(`/v2/connectors/${connector.uuid}/health`);
        expect(health.status, `connector '${connector.name}' health`).toBe('UP');
      }
    }
  });

  test('Core is subscribed to the time-quality exchange', devTests({ local: true, kind: true }), async () => {
    skipUnlessDisposableStack();
    test.skip(!parts.available(), `the ${parts.name} executor is not available`);
    const queues = await parts.queues(/time-quality/);
    expect(queues.length, 'time-quality queues exist').toBeGreaterThan(0);

    const configRequest = queues.find((queue) => queue.name.includes('config-request'));
    expect(configRequest, `time-quality.config-request queue exists (found: ${queues.map((q) => q.name)})`).toBeDefined();
    expect(configRequest!.consumers, 'consumers on time-quality.config-request').toBeGreaterThan(0);
  });
});
