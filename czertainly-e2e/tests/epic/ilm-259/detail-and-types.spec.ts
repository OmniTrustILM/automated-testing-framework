/**
 * detail-and-types — Epic ilm#259: the certificate detail keeps its X.509 fields and gains the common ones; the supported operations and types.
 * WHY: the refactoring to certificate types moved the X.509 code behind a handler; no field may move, no operation may be lost, and both adapters must answer the types call.
 * HOW: issue through an own RA profile of each adapter (EJBCA-NG v2, MS-ADCS-NG v3) with an external CSR and read the API.
 */
import { test, expect } from '../../../fixtures/regressionFixtures';
import { apiJson, getCertificate } from '../../../utils/regression/apiReads';
import { sendRaw } from '../../../utils/regression/lifecycle/rawAnswers';
import { opsBase } from '../../../utils/regression/lifecycle/certificateLabels';
import { issueOwnCertificate } from '../../../utils/regression/ownCertificates';
import { ISSUE_MS } from '../../../utils/regression/timeouts';
import { Adapter, connectorOf, ownRaProfileOn } from '../../../utils/epic259Utils';

const REGRESSION = ['@epic-259', '@regression'];

// every field the baseline detail of an EJBCA-NG certificate has, at its flat path
const BASELINE_FIELDS: Record<string, string> = {
    uuid: 'string', commonName: 'string', serialNumber: 'string', issuerCommonName: 'string', issuerDn: 'string', subjectDn: 'string',
    notBefore: 'string', notAfter: 'string', publicKeyAlgorithm: 'string', signatureAlgorithm: 'string', keySize: 'number', state: 'string',
    fingerprint: 'string', certificateContent: 'string', raProfile: 'object', subjectAlternativeNames: 'object', keyUsage: 'array', extendedKeyUsage: 'array',
};
const FULL_OPERATION_SET = ['revoke', 'renew', 'rekey', 'validate', 'checkCompliance', 'validateChain', 'pushToLocation', 'discover', 'enrollAcme', 'enrollScep', 'enrollCmp', 'enrollEst'];

const kindOf = (value: unknown): string => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);

test.describe('Certificate detail and supported types', () => {
    test.describe.configure({ timeout: ISSUE_MS * 2 });

    test('S4: the detail keeps every existing field at its path and adds displayName and supportedOperations', { tag: REGRESSION }, async ({ api, own }) => {
        const ra = await ownRaProfileOn(api, own.spec, 'ejbca');
        test.skip(!ra, 'no connected EJBCA-NG authority with an enabled RA profile');
        const issued = await own.certificate.issue(ra!, { suffix: 's4', sans: { dns: ['s4.example.test', 'alt.s4.example.test'] } });
        const detail = await getCertificate(api, issued.uuid);

        for (const [field, kind] of Object.entries(BASELINE_FIELDS)) {
            expect(detail, `the field ${field} is at the top level`).toHaveProperty(field);
            expect(kindOf(detail[field]), `the type of ${field}`).toBe(kind);
        }
        expect(Object.keys(detail).filter((key) => /^x\.?509$/i.test(key)), 'the X.509 fields stay flat: no nested type section').toEqual([]);
        expect(detail.certificateType).toBe('X.509');
        expect(typeof detail.displayName, 'displayName is added').toBe('string');
        expect(Array.isArray(detail.supportedOperations), 'supportedOperations is added').toBe(true);
        expect(detail.subjectAlternativeNames, 'the SANs of the CSR').toMatchObject({ dNSName: expect.arrayContaining(['s4.example.test', 'alt.s4.example.test']) });
    });

    test('S5: the supported operations of an X.509 certificate are the full set', { tag: REGRESSION }, async ({ api, own }) => {
        const ra = await ownRaProfileOn(api, own.spec, 'ejbca');
        test.skip(!ra, 'no connected EJBCA-NG authority with an enabled RA profile');
        const issued = await own.certificate.issue(ra!, { suffix: 's5' });
        const detail = await getCertificate(api, issued.uuid);
        expect([...(detail.supportedOperations as string[])].sort()).toEqual([...FULL_OPERATION_SET].sort());
    });

    for (const adapter of ['ejbca', 'adcs'] as Adapter[]) {
        test(`S6: the supported types of an RA profile on ${adapter === 'ejbca' ? 'EJBCA-NG (v2)' : 'MS-ADCS-NG (v3)'} are X.509 only, on both endpoints`, { tag: REGRESSION }, async ({ api, own }) => {
            const ra = await ownRaProfileOn(api, own.spec, adapter);
            test.skip(!ra, `no connected ${connectorOf(adapter)} authority with an enabled RA profile`);
            const urls = [
                `/api/v1/authorities/${ra!.authorityUuid}/raProfiles/${ra!.uuid}/certificateTypes`,
                `${opsBase(ra!)}/certificateTypes`,
            ];
            for (const url of urls) {
                const answer = await sendRaw(api, 'GET', url);
                expect(answer.status, `${url}: ${answer.text.slice(0, 300)}`).toBe(200);
                expect(answer.json, url).toEqual([{ certificateType: 'X.509' }]);
            }
        });
    }

    for (const adapter of ['ejbca', 'adcs'] as Adapter[]) {
        test(`S7: issue without certificateType and format on ${adapter === 'ejbca' ? 'EJBCA-NG (v2)' : 'MS-ADCS-NG (v3)'} gives an X.509 certificate with a PKCS#10 request`, { tag: REGRESSION }, async ({ api, own }) => {
            const ra = await ownRaProfileOn(api, own.spec, adapter);
            test.skip(!ra, `no connected ${connectorOf(adapter)} authority with an enabled RA profile`);
            const issued = await own.certificate.issue(ra!, { suffix: `s7-${adapter}`, body: { format: undefined, certificateType: undefined } });
            const detail = await apiJson<Record<string, any>>(api, 'GET', `/api/v1/certificates/${issued.uuid}`);
            expect(detail.state).toBe('issued');
            expect(detail.certificateType).toBe('X.509');
            expect(detail.certificateRequest?.certificateRequestFormat).toBe('pkcs10');
        });
    }
});
