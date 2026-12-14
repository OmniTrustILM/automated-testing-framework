/**
 * lifecycle — Epic ilm#259: renew, rekey and revoke work as before on both adapters, with and without the new `format` field.
 * WHY: the operations were moved behind the certificate type handler; a request that does not mention the type or the format must behave as it did.
 * HOW: issue certificates on an own RA profile of each adapter and run each operation through the v2 API.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { getCertificate } from '../../../utils/regression/apiReads';
import { csrFromKey, newKeyPair, parseCertificate, publicKeyPemOf } from '../../../utils/regression/pkiBuilders';
import { opsBase } from '../../../utils/regression/lifecycle/certificateLabels';
import { sendRaw } from '../../../utils/regression/lifecycle/rawAnswers';
import { waitIssued, waitRevoked } from '../../../utils/regression/ownCertificates';
import { ADAPTERS, adapterLabel, test } from '../../../utils/epic259Utils';

const REGRESSION = ['@epic-259', '@regression'];
const WITH_AND_WITHOUT: Array<[string, Record<string, unknown>]> = [['without format', {}], ['with format pkcs10', { format: 'pkcs10' }]];

for (const adapter of ADAPTERS) {
    const label = adapterLabel(adapter);
    test.describe(`Renew, rekey and revoke on ${label}`, () => {
        test.describe.configure({ timeout: 360_000 });

        for (const [mode, format] of WITH_AND_WITHOUT) {
            test(`S9: renew ${mode} on ${label} gives an issued X.509 successor`, { tag: REGRESSION }, async ({ api, made }) => {
                const ra = await made.raProfile(adapter);
                const cert = await made.issue(ra, { suffix: `s9-renew-${adapter}`, sans: { ip: [] } });
                const answer = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates/${cert.uuid}/renew`, { ...format, attributes: [] });
                const successor = made.track(answer, cert.cn, 'S9 renew successor')!;
                expect(answer.status, answer.text.slice(0, 300)).toBe(200);
                expect(successor, 'a new certificate, not the old one').not.toBe(cert.uuid);
                await waitIssued(api, successor);
                const detail = await getCertificate(api, successor);
                expect(detail.certificateType).toBe('X.509');
                expect(detail.commonName).toBe(cert.cn);
                expect(detail.fingerprint, 'a different certificate').not.toBe((await getCertificate(api, cert.uuid)).fingerprint);
                expect((await getCertificate(api, cert.uuid)).state).toBe('issued');
            });

            test(`S9: rekey ${mode} on ${label} gives an issued X.509 successor with the new key`, { tag: REGRESSION }, async ({ api, made }) => {
                const ra = await made.raProfile(adapter);
                const cert = await made.issue(ra, { suffix: `s9-rekey-${adapter}`, sans: { ip: [] } });
                const csr = csrFromKey(newKeyPair(), cert.cn, { dns: [cert.cn], ip: [] });
                const answer = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates/${cert.uuid}/rekey`, { request: csr.derBase64, ...format, attributes: [] });
                const successor = made.track(answer, cert.cn, 'S9 rekey successor')!;
                expect(answer.status, answer.text.slice(0, 300)).toBe(200);
                await waitIssued(api, successor);
                const detail = await getCertificate(api, successor);
                expect(detail.certificateType).toBe('X.509');
                expect(publicKeyPemOf(parseCertificate(String(detail.certificateContent))), 'the successor carries the key of the new CSR').toBe(csr.publicKeyPem);
                expect(detail.fingerprint, 'a different certificate').not.toBe((await getCertificate(api, cert.uuid)).fingerprint);
            });
        }

        test(`S9: revoke without the new fields on ${label} leaves the certificate revoked`, { tag: REGRESSION }, async ({ api, made }) => {
            const ra = await made.raProfile(adapter);
            const cert = await made.issue(ra, { suffix: `s9-revoke-${adapter}`, sans: { ip: [] } });
            const answer = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates/${cert.uuid}/revoke`, { reason: 'unspecified', attributes: [], destroyKey: false });
            expect(answer.status, answer.text.slice(0, 300)).toBe(204);
            await waitRevoked(api, cert.uuid);
            expect((await getCertificate(api, cert.uuid)).state).toBe('revoked');
        });
    });
}
