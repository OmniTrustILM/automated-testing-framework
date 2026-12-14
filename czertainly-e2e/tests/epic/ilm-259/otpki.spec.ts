/**
 * otpki — Epic ilm#259: issue through an RA profile of the OTPKI authority (v3 adapter with certificate registration).
 * WHY: OTPKI is the one connector that registers a certificate before it is issued; the type model must keep that path working.
 * HOW: the key is RSA 3072, because the OTPKI certificate profile accepts only 3072 and 4096; the authority and RA profile are named by REG_OTPKI_AUTHORITY and REG_OTPKI_RA_PROFILE.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { apiJson, getCertificate } from '../../../utils/regression/apiReads';
import type { JsonObject } from '../../../utils/regression/json';
import { newKeyMaterial } from '../../../utils/regression/pkiBuilders';
import { settings } from '../../../utils/regression/run/settings';
import { test } from '../../../utils/epic259Utils';

const required = (variable: string, value: string | undefined): string => {
    if (!value) throw new Error(`${variable} is not set: it names the OTPKI object of this environment`);
    return value;
};

test.describe('Issuance through OTPKI', () => {
    test.describe.configure({ timeout: 300_000 });

    test('S34: a certificate issued through the OTPKI RA profile is X.509', { tag: ['@epic-259', '@regression'] }, async ({ api, made }) => {
        const authorityName = required('REG_OTPKI_AUTHORITY', settings().otpkiAuthority);
        const raProfileName = required('REG_OTPKI_RA_PROFILE', settings().otpkiRaProfile);
        const authorities = await apiJson<JsonObject[]>(api, 'GET', '/api/v1/authorities');
        const authority = authorities.find((a) => a.name === authorityName);
        expect(authority, `REG_OTPKI_AUTHORITY: no authority ${authorityName} on this environment`).toBeTruthy();
        const raProfiles = await apiJson<JsonObject[]>(api, 'GET', '/api/v1/raProfiles');
        const raProfile = raProfiles.find((r) => r.name === raProfileName && r.authorityInstanceUuid === authority!.uuid);
        expect(raProfile, `REG_OTPKI_RA_PROFILE: no RA profile ${raProfileName} on ${authorityName}`).toBeTruthy();

        const issued = await made.issue({ uuid: String(raProfile!.uuid), name: raProfileName, authorityUuid: String(authority!.uuid) }, { suffix: 's34', sans: { ip: [] }, keys: newKeyMaterial(3072).keys });
        const detail = await getCertificate(api, issued.uuid);
        expect(detail.state).toBe('issued');
        expect(detail.certificateType).toBe('X.509');
    });
});
