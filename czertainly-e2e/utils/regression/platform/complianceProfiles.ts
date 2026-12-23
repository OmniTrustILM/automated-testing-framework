/**
 * complianceProfiles — an own compliance profile, its provider rules, its association with an own RA profile and the compliance check of an
 * own certificate; every create is recorded and every change is for own objects only (`assertOwnLive`).
 */
import type { APIRequestContext, APIResponse } from '@playwright/test';
import type { GuardedApi } from '../guard/types';
import { assertOwnLive } from '../ledger/ownership';
import { apiJson } from '../apiReads';
import { requestAttributesFrom, requiredCustomAttributes } from '../customAttributes';
import { connectorVersion, listConnectors } from './connectorApi';
import type { AttributeDefinition } from './cryptoAlgorithmCases';
import { OwnRef } from '../ledger/ledger';
import { createOwn } from '../ownCrud';
import { ownName, runName, runId } from '../ledger/runState';
import type { JsonObject } from '../json';

export async function createOwnComplianceProfile(api: GuardedApi, spec: string, suffix: string): Promise<OwnRef> {
    const { answer: _answer, ...ref } = await createOwn(api, spec, {
        type: 'complianceProfiles',
        path: '/api/v2/complianceProfiles',
        name: ownName(suffix),
        note: 'own compliance profile',
        body: { description: `REG run ${runId()}`, customAttributes: await requiredCustomAttributes(api, 'complianceProfiles', runName('ca')) },
    });
    return ref;
}

export async function listProviderRules(api: APIRequestContext, query: { connectorUuid?: string; kind?: string; resource?: string } = {}): Promise<JsonObject[]> {
    const q = Object.entries(query).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
    return apiJson<JsonObject[]>(api, 'GET', `/api/v2/complianceProfiles/rules${q ? `?${q}` : ''}`);
}

/**
 * `PATCH /v2/complianceProfiles/{own}/rules`: add or remove one provider rule; `ruleUuid` is a catalogue entry, waived by the guard
 * (ROUTE_FIELD_WAIVERS). The raw response.
 */
export async function patchOwnComplianceRule(api: GuardedApi, profile: OwnRef, rule: { ruleUuid: string; connectorUuid: string; kind: string }, attributes: JsonObject[], removal = false): Promise<APIResponse> {
    await assertOwnLive(api, 'complianceProfiles', profile, 'complianceProfiles.patchOwnComplianceRule');
    return api.patch(`/api/v2/complianceProfiles/${profile.uuid}/rules`, { data: { removal, ruleUuid: rule.ruleUuid, connectorUuid: rule.connectorUuid, kind: rule.kind, attributes } });
}

export async function associateOwnComplianceProfile(api: GuardedApi, profile: OwnRef, resource: 'raProfiles', object: OwnRef): Promise<APIResponse> {
    await assertOwnLive(api, 'complianceProfiles', profile, 'complianceProfiles.associateOwnComplianceProfile');
    return api.patch(`/api/v2/complianceProfiles/${profile.uuid}/associations/${resource}/${object.uuid}`);
}

export async function checkOwnCertificateCompliance(api: GuardedApi, certificate: OwnRef): Promise<JsonObject> {
    await assertOwnLive(api, 'certificates', certificate, 'complianceProfiles.checkOwnCertificateCompliance');
    const res = await api.post(`/api/v2/compliance/certificates/${certificate.uuid}`);
    if (!res.ok()) throw new Error(`POST /v2/compliance/certificates/{uuid} answered ${res.status()} ${(await res.text()).slice(0, 300)}`);
    return apiJson<JsonObject>(api, 'GET', `/api/v2/compliance/certificates/${certificate.uuid}`);
}

export const overallComplianceStatus = (result: JsonObject): string | undefined => {
    const s = result?.status ?? result?.complianceStatus ?? result?.overallStatus;
    return typeof s === 'string' ? s.toLowerCase() : undefined;
};

export function expectedOverallStatus(ruleStatuses: readonly string[]): 'ok' | 'nok' | 'na' {
    const s = ruleStatuses.map((x) => x.toLowerCase());
    if (s.some((x) => x === 'nok')) return 'nok';
    if (s.length === 0 || s.every((x) => x === 'na')) return 'na';
    return 'ok';
}

/**
 * The first connected x509 compliance provider that offers the `cus_key_length` rule, with its catalogue entry.
 * Undefined when no connected x509 compliance provider exists (the caller skips); throws when a provider exists but none offers the rule (the test fails).
 */
export async function x509KeyLengthRule(api: GuardedApi): Promise<{ ref: { ruleUuid: string; connectorUuid: string; kind: string }; rule: JsonObject } | undefined> {
    let providers = 0;
    for (const connector of (await listConnectors(api)).filter((c) => c.status === 'connected')) {
        const groups = ((await connectorVersion(api, connector.uuid)).detail?.functionGroups ?? []) as JsonObject[];
        if (!groups.some((g) => (g.functionGroupCode === 'complianceProvider' || g.code === 'complianceProvider') && ((g.kinds ?? []) as string[]).includes('x509'))) continue;
        providers++;
        const rule = (await listProviderRules(api, { connectorUuid: connector.uuid, kind: 'x509' })).find((r) => String(r.name) === 'cus_key_length');
        if (rule) return { ref: { ruleUuid: String(rule.uuid), connectorUuid: connector.uuid, kind: 'x509' }, rule };
    }
    if (providers > 0) throw new Error(`the provider offers cus_key_length: ${providers} connected x509 compliance provider(s), none lists the rule`);
    return undefined;
}

/** The `cus_key_length` rule attributes: the condition option matching `condition`, the integer `length`. */
export function keyLengthAttributes(rule: JsonObject, condition: 'Equals' | 'NotEquals' | 'Greater' | 'Lesser', length: number): JsonObject[] {
    const defs = (rule.attributes ?? []) as AttributeDefinition[];
    const values: Record<string, unknown> = {};
    for (const d of defs) {
        if (/condition/i.test(d.name)) values[d.name] = (d.content ?? []).find((o) => String(o.reference ?? o.data).toLowerCase() === condition.toLowerCase())?.data ?? condition;
        else if (/length|value/i.test(d.name) || /integer/i.test(String(d.contentType))) values[d.name] = length;
    }
    return requestAttributesFrom(defs, values, String(length));
}
