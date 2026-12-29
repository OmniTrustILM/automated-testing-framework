/**
 * ejbcaRaProfile — the attributes of an own RA profile on a named EJBCA authority, with a named end-entity profile, certificate
 * profile and CA (the REG_PROTOCOL_EJBCA_* settings). The protocol flows issue through it when the run CA's chain does not validate.
 * Read-only, except the attribute callbacks the RA-profile form sends; the only callback target it registers is the authority it found
 * itself by name. Reasons name the variables, not their values: they end up in reports.
 */
import { registerCallbackTarget } from '../guard/callbackTargets';
import type { GuardedApi } from '../guard/types';
import { apiJson, apiJsonWithDate } from '../apiReads';
import { settings } from '../run/settings';
import type { JsonObject } from '../json';
import { rowsOf } from '../json';

export interface ProtocolEjbcaSettings {
    authority: string;
    endEntityProfile: string;
    certificateProfile: string;
    ca: string;
}

const VARIABLES: Record<keyof ProtocolEjbcaSettings, string> = {
    authority: 'REG_PROTOCOL_EJBCA_AUTHORITY',
    endEntityProfile: 'REG_PROTOCOL_EJBCA_EE_PROFILE',
    certificateProfile: 'REG_PROTOCOL_EJBCA_CERT_PROFILE',
    ca: 'REG_PROTOCOL_EJBCA_CA',
};

/** The REG_PROTOCOL_EJBCA_* settings: undefined when none is set; a part of them is a configuration error. */
export function protocolEjbcaSettings(env: NodeJS.ProcessEnv = process.env): ProtocolEjbcaSettings | undefined {
    const s = settings(env).protocolEjbca;
    const keys = Object.keys(VARIABLES) as Array<keyof ProtocolEjbcaSettings>;
    const missing = keys.filter((k) => !s[k]);
    if (missing.length === keys.length) return undefined;
    if (missing.length) throw new Error(`set all four REG_PROTOCOL_EJBCA_* settings or none: ${missing.map((k) => VARIABLES[k]).join(', ')} missing`);
    return s as ProtocolEjbcaSettings;
}

export type EjbcaRaProfilePlan = { authorityUuid: string; attributes: JsonObject[] } | { skip: string };

interface Option {
    id: unknown;
    name: string;
}

const optionNamed = (options: JsonObject[], name: string): Option | undefined => {
    const hit = options.find((o) => (o.data as JsonObject | undefined)?.name === name);
    return hit ? { id: (hit.data as JsonObject).id, name } : undefined;
};

const objectContent = (o: Option): JsonObject[] => [{ data: { id: o.id, name: o.name } as JsonObject, reference: o.name }];

/** What the RA-profile form of the authority offers and the attributes that name the configured options; `{ skip }` with the reason. */
export async function ejbcaRaProfilePlan(api: GuardedApi, cfg: ProtocolEjbcaSettings): Promise<EjbcaRaProfilePlan> {
    const authorities = await apiJson<JsonObject[]>(api, 'GET', '/api/v1/authorities');
    const authority = authorities.find((a) => a.name === cfg.authority);
    if (!authority) return { skip: `no authority instance has the name ${VARIABLES.authority} gives` };
    if (authority.status !== 'connected') return { skip: `the authority ${VARIABLES.authority} names is ${String(authority.status)}, not connected` };
    const authorityUuid = String(authority.uuid);

    const defs = rowsOf(await apiJson(api, 'GET', `/api/v1/authorities/${authorityUuid}/attributes/raProfile`));
    const def = (name: string, contentType: string): JsonObject | undefined => defs.find((d) => d.name === name && d.contentType === contentType);
    const wanted: Array<[string, string]> = [
        ['endEntityProfile', 'object'], ['certificateProfile', 'object'], ['certificationAuthority', 'object'],
        ['sendNotifications', 'boolean'], ['keyRecoverable', 'boolean'], ['usernameGenMethod', 'string'],
    ];
    const absent = wanted.filter(([n, t]) => !def(n, t)?.uuid).map(([n]) => n);
    if (absent.length) return { skip: `the authority ${VARIABLES.authority} names is not an EJBCA authority this helper can use (no RA-profile attribute ${absent.join(', ')})` };
    const uuidOf = (name: string, contentType: string): string => String(def(name, contentType)!.uuid);

    const mappings = rowsOf((def('certificationAuthority', 'object')!.attributeCallback as JsonObject | undefined)?.mappings);
    const authorityId = mappings.find((m) => m.to === 'authorityId' && m.value !== undefined)?.value;
    if (authorityId === undefined) return { skip: `the authority ${VARIABLES.authority} names: its certificationAuthority attribute carries no authorityId callback mapping` };

    const endEntityProfile = optionNamed(rowsOf(def('endEntityProfile', 'object')!.content), cfg.endEntityProfile);
    if (!endEntityProfile) return { skip: `the authority ${VARIABLES.authority} names offers no end-entity profile named by ${VARIABLES.endEntityProfile}` };

    registerCallbackTarget(api, 'authority', authorityUuid);
    const callback = async (name: string): Promise<JsonObject[]> => {
        const answer = await apiJsonWithDate(api, 'POST', `/api/v1/raProfiles/${authorityUuid}/callback`, {
            uuid: uuidOf(name, 'object'), name, pathVariable: { endEntityProfileId: endEntityProfile.id, authorityId }, requestParameter: {}, body: {}, filter: {},
        });
        if (answer.status !== 200) throw new Error(`the ${name} callback of the authority ${VARIABLES.authority} names answered ${answer.status}: ${answer.text.slice(0, 200)}`);
        return rowsOf(answer.json);
    };
    const certificateProfile = optionNamed(await callback('certificateProfile'), cfg.certificateProfile);
    if (!certificateProfile) return { skip: `the end-entity profile ${VARIABLES.endEntityProfile} names offers no certificate profile named by ${VARIABLES.certificateProfile}` };
    const ca = optionNamed(await callback('certificationAuthority'), cfg.ca);
    if (!ca) return { skip: `the end-entity profile ${VARIABLES.endEntityProfile} names offers no CA named by ${VARIABLES.ca}` };

    const attribute = (name: string, contentType: string, content: JsonObject[]): JsonObject => ({ name, uuid: uuidOf(name, contentType), contentType, content, version: 'v2' });
    return {
        authorityUuid,
        attributes: [
            attribute('endEntityProfile', 'object', objectContent(endEntityProfile)),
            attribute('certificateProfile', 'object', objectContent(certificateProfile)),
            attribute('certificationAuthority', 'object', objectContent(ca)),
            attribute('sendNotifications', 'boolean', [{ data: false }]),
            attribute('keyRecoverable', 'boolean', [{ data: false }]),
            // The end entity is named after the certificate's CN (run-prefixed, unique).
            attribute('usernameGenMethod', 'string', [{ data: 'CN' }]),
        ],
    };
}
