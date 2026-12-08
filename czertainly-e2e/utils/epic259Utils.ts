/**
 * epic259Utils — Epic ilm#259 (certificate types): an own RA profile on a named authority connector, and the reads the type scenarios share.
 * WHY: the run's RA profile (`ownRaProfile`) is on whichever CA is healthy first; the scenarios need the EJBCA-NG (v2) and the MS-ADCS-NG (v3) adapter on purpose.
 * HOW: copy an enabled RA profile of a connected authority of that connector into an own one, as the regression fixtures do.
 */
import type { APIRequestContext } from '@playwright/test';
import { apiJson } from './regression/apiReads';
import type { GuardedApi } from './regression/guard/types';
import type { JsonObject } from './regression/json';
import { rowsOf } from './regression/json';
import { createOwnRaProfileLike, OwnRaProfile } from './regression/ownRaProfiles';
import { hasRunFamilyPrefix } from './regression/run/runId';
import { DEFAULT_EJBCA_CONNECTOR, settings } from './regression/run/settings';

export type Adapter = 'ejbca' | 'adcs';

export const connectorOf = (adapter: Adapter): string => (adapter === 'ejbca' ? DEFAULT_EJBCA_CONNECTOR : settings().adcsConnector);

/** A new own RA profile on a connected authority of the adapter's connector; undefined when the environment has none. */
export async function ownRaProfileOn(api: GuardedApi, spec: string, adapter: Adapter): Promise<OwnRaProfile | undefined> {
    const connectorName = connectorOf(adapter);
    const authorities = await apiJson<JsonObject[]>(api, 'GET', '/api/v1/authorities');
    const onConnector = authorities.filter((a) => a.connectorName === connectorName && a.status === 'connected' && !hasRunFamilyPrefix(String(a.name)));
    const raProfiles = await apiJson<JsonObject[]>(api, 'GET', '/api/v1/raProfiles');
    const source = raProfiles.find((r) => r.enabled === true && !hasRunFamilyPrefix(String(r.name)) && onConnector.some((a) => a.uuid === r.authorityInstanceUuid));
    if (!source) return undefined;
    return createOwnRaProfileLike(api, spec, `t-${adapter}`, {
        source: { uuid: String(source.uuid), authorityUuid: String(source.authorityInstanceUuid) },
        note: `Epic ilm#259: own RA profile on ${connectorName}`,
    });
}

/** The certificates of the inventory with this common name (any state). */
export async function certificatesNamed(api: APIRequestContext, commonName: string): Promise<JsonObject[]> {
    const body = await apiJson<JsonObject>(api, 'POST', '/api/v1/certificates', {
        itemsPerPage: 50, pageNumber: 1,
        filters: [{ fieldSource: 'property', fieldIdentifier: 'COMMON_NAME', condition: 'EQUALS', value: commonName }],
    });
    return rowsOf(body.certificates);
}
