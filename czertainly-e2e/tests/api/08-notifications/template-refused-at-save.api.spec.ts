/**
 * API-WFL-21 — notification templates that cannot be parsed are refused at save with a 422, never a 5xx, and leave no instance. ilm#434.
 * Plain rows, not test.fail: they re-test email-notification-provider#72 (PR #80) and webhook-notification-provider#38 (PR #48).
 * Save only parses: a template that parses but uses `?new` or a missing variable is accepted and refused at send (PR #80, PR #48).
 */
import { expect, test } from '../../../fixtures/regressionFixtures';
import { codeBlock, emailAttributes, requestAttribute, reservedSender, reservedWebhookUrl, webhookAttributes, webhookTemplateAttribute } from '../../../utils/regression/events/notificationAttributes';
import { createOwnInstance, getInstance, instanceBody, mentions, probeInstance } from '../../../utils/regression/events/notificationInstances';
import { findNotificationConnector, instanceDefinitions, NotificationConnector, NotificationKind, webhookDefinitions } from '../../../utils/regression/events/notificationConnector';
import { recordNamed } from '../../../utils/regression/events/notificationProfiles';
import { expectRefused } from '../../../utils/regression/errorContract';
import { testMeta, tags, type Needs } from '../../../utils/regression/tags';
import { ownName } from '../../../utils/regression/ledger/runState';
import { ApiAnswer } from '../../../utils/regression/apiReads';

type Api = Parameters<typeof findNotificationConnector>[0];
type Json = Record<string, any>;

/** The notification connector of a kind; the row's declared need has already skipped the test when there is none. */
async function connectorOf(api: Api, kind: NotificationKind): Promise<NotificationConnector> {
    const connector = await findNotificationConnector(api, kind);
    expect(connector, `the ${kind} notification connector the declared need resolved`).toBeTruthy();
    return connector!;
}

/** What the webhook connector says when a template does not parse (webhook PR #48). */
const WEBHOOK_TEMPLATE_UNPARSABLE = /The webhook content template cannot be rendered/;

function expectRefusedAtSave(sent: ApiAnswer): void {
    expect(sent.status, `never a server error: ${sent.text.slice(0, 300)}`).toBeLessThan(500);
    expectRefused(sent, { status: 422, what: 'refused at save' });
}

test.describe('Notification templates are refused at save', { tag: tags.api }, () => {
    const rowMeta = (row: string, rule: string, needs: Needs[]) =>
        testMeta({ id: 'API-WFL-21', prio: 'P1', issue: 'ilm#434', needs, rule: [`templates are validated at save (PR email-notification-provider#80, PR webhook-notification-provider#48), row ${row}: ${rule}`] });

    /** An e-mail instance request whose content template is exactly `code` (an empty string = the connector's "missing" case). */
    async function emailWith(api: Api, connector: NotificationConnector, name: string, template: string): Promise<Json> {
        const defs = await instanceDefinitions(api, connector);
        const base = emailAttributes(defs, { sender: reservedSender(), subject: 'QA API-WFL-21' });
        const def = defs.find((d) => d.name === 'data_emailContentTemplate')!;
        return instanceBody(connector, name, [...base, requestAttribute(def, [{ data: codeBlock('html', template) }])]);
    }

    const emailRefusals: Array<[string, string, string, RegExp]> = [
        ['a', 'a syntax error (unclosed ${)', '<html><body><p>${</p></body></html>', /The email content template cannot be rendered/],
        ['b', 'a value escaped with ?html', '<html><body><p>${event?html}</p></body></html>', /escapes a value with \?html/],
    ];
    for (const [row, what, template, text] of emailRefusals) {
        test(`an e-mail template with ${what} is refused at save`, rowMeta(row, `422 for ${what}`, ['email-provider']), async ({ api, own }) => {
            const connector = await connectorOf(api, 'EMAIL');
            const name = ownName(`wf21-${row}`);
            const sent = await probeInstance(api, own.spec, await emailWith(api, connector, name, template));
            const left = await recordNamed(api, 'instances', name, own.spec);
            expectRefusedAtSave(sent);
            expect(mentions(sent, text), `the message names the cause: ${JSON.stringify(sent.json)}`).toBe(true);
            expect(left, 'a list by name shows no instance the refused request left').toEqual([]);
        });
    }

    // Parked, not a known bug yet: the `parked` annotation names the open question; when it is answered, the row becomes a plain
    // 422 row or test.fail() with the bug.
    test.fixme('an empty e-mail template is refused at save',
        testMeta({ id: 'API-WFL-21', prio: 'P1', issue: 'ilm#434', needs: ['email-provider'], rule: [
            'row d: 422 for a content template whose code is an empty string: the connector declares the template required (the form will not save it empty) and PR email-notification-provider#80 refuses a template that is absent or has no code',
        ], parked: 'open question to the developers: the API accepts code "" with 201 (only null is refused), while the form requires the field; is that a bug?' }),
        async ({ api, own }) => {
            const connector = await connectorOf(api, 'EMAIL');
            const name = ownName('wf21-d');
            const sent = await probeInstance(api, own.spec, await emailWith(api, connector, name, ''));
            const left = await recordNamed(api, 'instances', name, own.spec);
            expectRefusedAtSave(sent);
            expect(mentions(sent, /The content template is missing/), `the message names the cause: ${JSON.stringify(sent.json)}`).toBe(true);
            expect(left, 'a list by name shows no instance the refused request left').toEqual([]);
        });

    const webhookRefusals: Array<[string, string, 'JSON' | 'XML', string]> = [
        ['e', 'a JSON syntax error', 'JSON', '{"event": ${'],
        ['f', 'an XML syntax error', 'XML', '<notification><event>${</event></notification>'],
    ];
    for (const [row, what, contentType, template] of webhookRefusals) {
        test(`a webhook ${contentType} template with ${what} is refused at save`, rowMeta(row, `422 for ${what} (webhook PR #48)`, ['webhook-provider']), async ({ api, own }) => {
            const connector = await connectorOf(api, 'WEBHOOK');
            const name = ownName(`wf21-${row}`);
            const defs = await webhookDefinitions(api, connector, contentType);
            const sent = await probeInstance(api, own.spec, instanceBody(connector, name, webhookAttributes(defs, { url: reservedWebhookUrl(), contentType, template })));
            const left = await recordNamed(api, 'instances', name, own.spec);
            expectRefusedAtSave(sent);
            expect(mentions(sent, WEBHOOK_TEMPLATE_UNPARSABLE), `the message names the cause: ${JSON.stringify(sent.json)}`).toBe(true);
            expect(left, 'a list by name shows no instance the refused request left').toEqual([]);
        });
    }

    test('a webhook template that is not Base64, or missing, is refused at save', rowMeta('g', '422 not Base64 / missing', ['webhook-provider']), async ({ api, own }) => {
        const connector = await connectorOf(api, 'WEBHOOK');
        const defs = await webhookDefinitions(api, connector, 'JSON');
        const notBase64: Json = { ...webhookTemplateAttribute('JSON', '{"event":"x"}'), content: [{ data: { language: 'json', code: '***not base64***' } }] };
        const base = webhookAttributes(defs, { url: reservedWebhookUrl(), contentType: 'JSON' });
        for (const [label, attributes, text] of [['not Base64', [...base, notBase64], /The content template could not be read/], ['missing', base, /The content template is missing/]] as Array<[string, Json[], RegExp]>) {
            const name = ownName('wf21-g');
            const sent = await probeInstance(api, own.spec, instanceBody(connector, name, attributes));
            const left = await recordNamed(api, 'instances', name, own.spec);
            expectRefusedAtSave(sent);
            expect(mentions(sent, text), `template ${label}: the message names the cause: ${JSON.stringify(sent.json)}`).toBe(true);
            expect(left, 'a list by name shows no instance the refused request left').toEqual([]);
            test.info().annotations.push({ type: 'checked', description: `template ${label}: ${sent.status}` });
        }
    });

    // Save only parses: these templates parse, so they are accepted and refused at send (PR email-notification-provider#80, PR webhook-notification-provider#48).
    test('an e-mail template using the ?new built-in is ACCEPTED at save (it fails at send)', rowMeta('c', '201 for the ?new built-in (e-mail)', ['email-provider']), async ({ api, own }) => {
        const email = await connectorOf(api, 'EMAIL');
        const instance = await createOwnInstance(api, own.spec, 'wf21-c', { connector: email, attributes: emailAttributes(await instanceDefinitions(api, email), { sender: reservedSender(), subject: 'QA API-WFL-21', template: '<html><body><p>${"java.lang.String"?new()}</p></body></html>' }) });
        expect((await getInstance(api, instance.uuid)).status, 'the instance exists').toBe(200);
    });

    test('a webhook JSON template using the ?new built-in is ACCEPTED at save (it fails at send)', rowMeta('h', '201 for the ?new built-in (webhook JSON)', ['webhook-provider']), async ({ api, own }) => {
        const webhook = await connectorOf(api, 'WEBHOOK');
        const instance = await createOwnInstance(api, own.spec, 'wf21-h', { connector: webhook, attributes: webhookAttributes(await webhookDefinitions(api, webhook, 'JSON'), { url: reservedWebhookUrl(), contentType: 'JSON', template: '{"event": "${"java.lang.String"?new()}"}' }) });
        expect((await getInstance(api, instance.uuid)).status, 'the instance exists').toBe(200);
    });

    test('a template that parses but names a missing variable is ACCEPTED (it fails at send)', rowMeta('i', '201 for ${notificationData.missing}', ['email-provider', 'webhook-provider']), async ({ api, own }) => {
        const email = await connectorOf(api, 'EMAIL');
        const webhook = await connectorOf(api, 'WEBHOOK');
        const mailInstance = await createOwnInstance(api, own.spec, 'wf21-i-mail', { connector: email, attributes: emailAttributes(await instanceDefinitions(api, email), { sender: reservedSender(), subject: 'QA API-WFL-21', template: '<html><body><p>${notificationData.missing}</p></body></html>' }) });
        const hookInstance = await createOwnInstance(api, own.spec, 'wf21-i-hook', { connector: webhook, attributes: webhookAttributes(await webhookDefinitions(api, webhook, 'JSON'), { url: reservedWebhookUrl(), contentType: 'JSON', template: '{"missing": "${notificationData.missing}"}' }) });
        for (const i of [mailInstance, hookInstance]) expect((await getInstance(api, i.uuid)).status, 'the instance exists').toBe(200);
        // Nothing here sends a notification: the failure at send is covered by the UI regression (local-stack notification rows).
    });
});
