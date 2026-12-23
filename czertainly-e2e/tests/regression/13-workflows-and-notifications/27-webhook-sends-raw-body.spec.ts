/**
 * REG-WFL-27 — A webhook without a template sends the raw body (local stack). ilm#434.
 * `@local:notif`: a runner-hosted receiver reached through a dotted alias (REG_WEBHOOK_HOST), closed in `finally`.
 */
import { expect, test } from '../../../fixtures/regressionFixtures';
import { WebhookReceiver } from '../../../utils/regression/events/notificationCatchers';
import { armGroup, buildRig, firedRow, revokeAndValidate } from '../../../utils/regression/events/notificationDeliveryFixtures';
import { BLIND_REVOKE_SKIP } from '../../../utils/regression/events/workflowFixtures';
import { createOwnInstance } from '../../../utils/regression/events/notificationInstances';
import { createOwnProfile } from '../../../utils/regression/events/notificationProfiles';
import { findNotificationConnector, instanceDefinitions } from '../../../utils/regression/events/notificationConnector';
import { webhookAttributes } from '../../../utils/regression/events/notificationAttributes';
import { describeLocalOnly } from '../../../utils/regression/tier/localProof';
import { testMeta, tags } from '../../../utils/regression/tags';
import { DELIVERY_WAIT_MS, EVENT_DELIVERY_MS, WEBHOOK_CLOCK_TOLERANCE_MS } from '../../../utils/regression/timeouts';
import { ownName } from '../../../utils/regression/ledger/runState';

const GOLDEN_KEYS = ['event', 'eventType', 'notificationData', 'recipients', 'resource'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test.describe('Webhook raw body, headers, no signature', { tag: tags.regression }, () => {
    describeLocalOnly(test);

    test('the raw body has the documented keys and the headers carry a timestamp and a nonce, no signature',
        testMeta({
            id: 'REG-WFL-27', prio: 'P2', issue: 'ilm#434', local: true, phaseB: true, needs: ['webhook-receiver', 'webhook-provider', 'ca'],
            rule: ['notify request: recipients, eventType, event, resource, notificationData; headers Content-Type, X-Webhook-Timestamp, X-Webhook-Nonce, NO signature / HMAC; objectData omitted when no category', 'ilm#434 steps 5 and 6; the documented shape has no signature header'],
        }),
        async ({ api, own }) => {
            test.setTimeout(EVENT_DELIVERY_MS);
            // present and healthy: the `webhook-provider` need is resolved before the test body
            const connector = (await findNotificationConnector(api, 'WEBHOOK'))!;
            const receiver = await WebhookReceiver.start();
            try {
                const definitions = await instanceDefinitions(api, connector);
                const deliveries = [];
                for (const n of [1, 2]) {
                    // each certificate has its own URL marker, so a repeated request of the first never stands in for the second
                    const marker = ownName(`wf27-${n}`);
                    const instance = await createOwnInstance(api, own.spec, `wf27-inst-${n}`, { connector, attributes: webhookAttributes(definitions, { url: receiver.url(marker), contentType: 'RAW_JSON' }) });
                    const profile = await createOwnProfile(api, own.spec, `wf27-prof-${n}`, { recipientType: 'default', instance });
                    const rig = await buildRig(api, own.spec, `wf27-${n}`);
                    const armed = await armGroup(api, own.spec, rig, `wf27-${n}`, [profile]);
                    test.skip((await revokeAndValidate(api, rig)).blind, BLIND_REVOKE_SKIP);
                    const row = await firedRow(api, rig, armed);
                    expect({ matched: row.conditionsMatched, records: row.records.map((x) => x.message) }, `delivery ${n}: matched, no failure record`).toEqual({ matched: true, records: [] });
                    deliveries.push((await receiver.waitForRequests(marker, 1, DELIVERY_WAIT_MS))[0]);
                }

                const nonces = new Set<string>();
                for (const [i, d] of deliveries.entries()) {
                    await test.step(`Delivery ${i + 1}: method, headers and body`, async () => {
                        expect(d.method, 'the webhook is a POST').toBe('POST');
                        expect(d.headers['content-type'], 'the raw body is sent as JSON').toMatch(/^application\/json/);
                        const ts = Number(d.headers['x-webhook-timestamp']);
                        expect(Number.isFinite(ts), 'X-Webhook-Timestamp is epoch milliseconds').toBe(true);
                        expect(Math.abs(d.receivedAt - ts), 'the timestamp is within the clock tolerance of the moment the receiver got the request').toBeLessThan(WEBHOOK_CLOCK_TOLERANCE_MS);
                        const nonce = Buffer.from(String(d.headers['x-webhook-nonce'] ?? ''), 'base64').toString('utf8');
                        expect(nonce, 'X-Webhook-Nonce is the Base64 of a UUID string').toMatch(UUID_RE);
                        nonces.add(d.headers['x-webhook-nonce']);
                        expect(Object.keys(d.headers).filter((h) => /signature|hmac/i.test(h)), 'no signature header exists').toEqual([]);
                        const body = JSON.parse(d.body) as Record<string, unknown>;
                        expect(Object.keys(body).sort(), 'the raw body keys').toEqual(GOLDEN_KEYS);
                        expect(body, 'no objectData without an event data category').not.toHaveProperty('objectData');
                        expect(body.eventType, 'legacy event type').toBe('certificate_status_changed');
                        expect(body.event, 'the event code').toBe('certificate_status_changed');
                        expect(Array.isArray(body.recipients), 'recipients is a list').toBe(true);
                        expect(body.notificationData !== null && typeof body.notificationData === 'object' && !Array.isArray(body.notificationData), `notificationData is a JSON object: ${JSON.stringify(body.notificationData)?.slice(0, 200)}`).toBe(true);
                        test.info().annotations.push({ type: `resource-type-${i + 1}`, description: typeof body.resource });
                    });
                }
                expect(nonces.size, 'the nonce differs on the second delivery').toBe(2);
            } finally {
                await receiver.close();
            }
        });
});
