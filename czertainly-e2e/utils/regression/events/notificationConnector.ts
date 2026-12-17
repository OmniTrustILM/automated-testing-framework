/**
 * notificationConnector — the notification connector of the tier and its
 * live definitions; a tier without one is a named skip, not a failure.
 */

import { GuardedApi } from '../guard/types';
import { registerCallbackTarget } from '../guard/callbackTargets';
import { findConnector, healthByVersion, listConnectors } from '../platform/connectorApi';
import { sendJson } from './workflowRequests';
import { ApiAnswer } from '../apiReads';
import type { JsonObject } from '../json';
import { rowsOf } from '../json';
import type { WebhookContentType } from './notificationAttributes';

export type NotificationKind = 'EMAIL' | 'WEBHOOK';

const NOTIFICATION_FUNCTION_GROUP = 'notificationProvider';

export interface NotificationConnector {
    uuid: string;
    name: string;
    kind: NotificationKind;
    unhealthy?: string;
}

/**
 * The connected notification connector offering `kind`, with its live health: the first healthy one, else the first unhealthy one with the
 * reason; `undefined` = none (the spec skips). Read-only.
 */
export async function findNotificationConnector(api: GuardedApi, kind: NotificationKind): Promise<NotificationConnector | undefined> {
    const rows = await api.get('/api/v1/connectors');
    if (!rows.ok()) throw new Error(`GET /v1/connectors answered ${rows.status()}`);
    const all = (await rows.json()) as JsonObject[];
    const candidates = all.filter(
        (c) =>
            c.status === 'connected' &&
            rowsOf(c.functionGroups).some((g) => g.functionGroupCode === NOTIFICATION_FUNCTION_GROUP && ((g.kinds ?? []) as string[]).includes(kind)),
    );
    let unhealthy: NotificationConnector | undefined;
    for (const c of candidates) {
        const connector = (await listConnectors(api)).find((x) => x.uuid === c.uuid) ?? (await findConnector(api, String(c.name)));
        if (!connector) continue;
        const health = await healthByVersion(api, connector);
        if (health.healthy) return { uuid: String(c.uuid), name: String(c.name), kind };
        unhealthy ??= { uuid: String(c.uuid), name: String(c.name), kind, unhealthy: health.why };
    }
    return unhealthy;
}

export async function instanceDefinitions(api: GuardedApi, connector: NotificationConnector): Promise<JsonObject[]> {
    const res = await api.get(`/api/v1/connectors/${connector.uuid}/attributes/${NOTIFICATION_FUNCTION_GROUP}/${connector.kind}`);
    if (!res.ok()) throw new Error(`GET attribute definitions of ${connector.name} (${connector.kind}) answered ${res.status()}`);
    return (await res.json()) as JsonObject[];
}

/**
 * The definitions a WEBHOOK instance of `contentType` needs, as the admin form gets them: the connector's list, plus for JSON and XML
 * the template attribute the content-type callback returns. Core knows that attribute only after the callback ran through it, so a
 * create that skips the callback is refused with 422 "definition is not found". Only the WEBHOOK connector this helper finds itself
 * (a pre-existing one, by listing) becomes this context's callback target: a uuid the caller hands in is never registered.
 */
export async function webhookDefinitions(api: GuardedApi, connector: NotificationConnector, contentType: WebhookContentType): Promise<JsonObject[]> {
    const found = await findNotificationConnector(api, 'WEBHOOK');
    if (connector.kind !== 'WEBHOOK' || found?.uuid !== connector.uuid) throw new Error(`webhookDefinitions: ${connector.name} is not the webhook notification connector of this tier`);
    const defs = await instanceDefinitions(api, connector);
    if (contentType === 'RAW_JSON') return defs;
    const group = defs.find((d) => d.name === 'group_contentTemplate');
    if (!group) throw new Error(`the webhook connector offers no group_contentTemplate (offers: ${defs.map((d) => d.name).join(', ')})`);
    registerCallbackTarget(api, 'connector', found.uuid);
    const sent = await sendJson(api, 'POST', `/api/v1/connectors/${connector.uuid}/${NOTIFICATION_FUNCTION_GROUP}/WEBHOOK/callback`, { uuid: group.uuid, name: group.name, pathVariable: { contentType } });
    if (sent.status !== 200 || !Array.isArray(sent.json)) throw new Error(`the ${contentType} template callback of ${connector.name} answered ${sent.status}: ${sent.text.slice(0, 200)}`);
    return [...defs, ...(sent.json as JsonObject[])];
}

export async function getMappingAttributes(api: GuardedApi, connector: NotificationConnector): Promise<ApiAnswer> {
    return sendJson(api, 'GET', `/api/v1/notificationInstances/attributes/mapping/${connector.uuid}/${connector.kind}`);
}
