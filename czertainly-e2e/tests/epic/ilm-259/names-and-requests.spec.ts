/**
 * names-and-requests — Epic ilm#259: `displayName` in every certificate response, and renew with a request on another key.
 * WHY: the common model names a certificate by its display name; an X.509 certificate without a common name must show "<empty>", and a renew with a foreign key must stay refused.
 * HOW: upload certificates with and without a CN, read each response that carries the name; renew an issued certificate with a CSR of another key.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { apiJson, getCertificate, searchCertificates, fingerprintFilter } from '../../../utils/regression/apiReads';
import { expectRefused } from '../../../utils/regression/errorContract';
import { certificate } from '../../../utils/regression/inventory/importFixtures';
import { opsBase } from '../../../utils/regression/lifecycle/certificateLabels';
import { sendRaw } from '../../../utils/regression/lifecycle/rawAnswers';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { csrFromKey, newKeyPair } from '../../../utils/regression/pkiBuilders';
import { certificateWithoutCommonName, certificatesNamed, test } from '../../../utils/epic259Utils';

const REGRESSION = ['@epic-259', '@regression'];
const uuidOf = (answer: { status: number; text: string; json?: unknown }): string => {
    expect(answer.status, answer.text.slice(0, 300)).toBe(201);
    return String((answer.json as { uuid: string }).uuid);
};

test.describe('Display name and renew with a foreign key', () => {
    test('S36: displayName is in the detail, the list row and the content, and is "<empty>" without a CN', { tag: REGRESSION }, async ({ api, made }) => {
        const named = certificate(ownCommonName('s36-cn'));
        const bare = certificateWithoutCommonName();
        const namedUuid = uuidOf(await made.upload(Buffer.from(named.pem), named.cn));
        const bareUuid = uuidOf(await made.upload(Buffer.from(bare.pem), 'certificate-without-cn'));

        for (const [uuid, fingerprint, expected] of [[namedUuid, named.fingerprint, named.cn], [bareUuid, bare.fingerprint, '<empty>']] as const) {
            expect((await getCertificate(api, uuid)).displayName, `detail of ${expected}`).toBe(expected);
            const rows = await searchCertificates(api, fingerprintFilter(fingerprint));
            expect(rows.map((row) => row.displayName), `list row of ${expected}`).toEqual([expected]);
            const content = await apiJson<Array<{ displayName?: string }>>(api, 'POST', '/api/v1/certificates/content', [uuid]);
            expect(content.map((item) => item.displayName), `content of ${expected}`).toEqual([expected]);
        }
        expect((await getCertificate(api, namedUuid)).commonName).toBe(named.cn);
    });

    test('S36: the certificate request of an issued certificate carries displayName equal to the common name', { tag: REGRESSION }, async ({ api, made }) => {
        const ra = await made.raProfile('ejbca');
        const cert = await made.issue(ra, { suffix: 's36-req', sans: { ip: [] } });
        const request = (await getCertificate(api, cert.uuid)).certificateRequest as { displayName?: string; commonName?: string };
        expect(request.displayName).toBe(`${cert.cn}-x`);
        expect(request.commonName).toBe(cert.cn);
    });

    test('S38: renew with a CSR of another key is refused with 422 and no successor is created', { tag: REGRESSION }, async ({ api, made }) => {
        const ra = await made.raProfile('ejbca');
        const cert = await made.issue(ra, { suffix: 's38', sans: { ip: [] } });
        const foreign = csrFromKey(newKeyPair(), cert.cn, { dns: [cert.cn], ip: [] });
        const answer = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates/${cert.uuid}/renew`, { request: foreign.derBase64, format: 'pkcs10', attributes: [] });
        expectRefused(answer, { status: 422, text: /Public key of certificate and CSR does not match$/ });
        expect(await certificatesNamed(api, cert.cn), 'only the original certificate exists').toHaveLength(1);
    });
});
