/**
 * otpki — Epic ilm#259: issue through an RA profile of the OTPKI authority (v3 adapter with certificate registration).
 * WHY: OTPKI is the one connector that registers a certificate before it is issued; the type model must keep that path working.
 * HOW: the key is RSA 3072, because the OTPKI certificate profile accepts only 3072 and 4096; the authority and RA profile of the QA environment are used by name (REG_OTPKI_AUTHORITY, REG_OTPKI_RA_PROFILE); the test skips where they do not exist.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { apiJson, getCertificate } from '../../../utils/regression/apiReads';
import type { JsonObject } from '../../../utils/regression/json';
import { newKeyMaterial } from '../../../utils/regression/pkiBuilders';
import { test } from '../../../utils/epic259Utils';

const AUTHORITY = process.env.REG_OTPKI_AUTHORITY ?? 'otpki-qa';
const RA_PROFILE = process.env.REG_OTPKI_RA_PROFILE ?? 'otpki-qa-tls-rsa';

test.describe('Issuance through OTPKI', () => {
    test.describe.configure({ timeout: 300_000 });

    test('S34: a certificate issued through the OTPKI RA profile is X.509', { tag: ['@epic-259', '@regression'] }, async ({ api, made }) => {
        const authorities = await apiJson<JsonObject[]>(api, 'GET', '/api/v1/authorities');
        const authority = authorities.find((a) => a.name === AUTHORITY);
        test.skip(!authority, `no authority ${AUTHORITY} on this environment`);
        const raProfiles = await apiJson<JsonObject[]>(api, 'GET', '/api/v1/raProfiles');
        const raProfile = raProfiles.find((r) => r.name === RA_PROFILE && r.authorityInstanceUuid === authority!.uuid);
        test.skip(!raProfile, `no RA profile ${RA_PROFILE} on ${AUTHORITY}`);

        const issued = await made.issue({ uuid: String(raProfile!.uuid), name: RA_PROFILE, authorityUuid: String(authority!.uuid) }, { suffix: 's34', sans: { ip: [] }, keys: newKeyMaterial(3072).keys });
        const detail = await getCertificate(api, issued.uuid);
        expect(detail.state).toBe('issued');
        expect(detail.certificateType).toBe('X.509');
    });
});
