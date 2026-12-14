/**
 * detail-and-types — Epic ilm#259: the certificate detail keeps its X.509 fields and gains the common ones; the supported operations and types.
 * WHY: the refactoring to certificate types moved the X.509 code behind a handler; no field may move, no operation may be lost, and both adapters must answer the types call.
 * HOW: issue through an own RA profile of each adapter (EJBCA-NG v2, MS-ADCS-NG v3) with an external CSR and read the API.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { apiJson, getCertificate } from '../../../utils/regression/apiReads';
import { sendRaw } from '../../../utils/regression/lifecycle/rawAnswers';
import { opsBase } from '../../../utils/regression/lifecycle/certificateLabels';
import { ISSUE_MS } from '../../../utils/regression/timeouts';
import { Adapter, test } from '../../../utils/epic259Utils';

const REGRESSION = ['@epic-259', '@regression'];

// the 41 top-level fields of the baseline detail of an EJBCA-NG certificate, each with its JSON type
const BASELINE_FIELDS: Record<string, string> = {
    archived: 'boolean', certificateContent: 'string', certificateRequest: 'object', certificateType: 'string', commonName: 'string',
    complianceStatus: 'string', customAttributes: 'array', extendedKeyUsage: 'array', fingerprint: 'string', groups: 'array',
    hybridCertificate: 'boolean', identifyAttributes: 'array', issueAttributes: 'array', issuerCertificateUuid: 'string', issuerCommonName: 'string',
    issuerDn: 'string', issuerSerialNumber: 'string', key: 'object', keySize: 'number', keyUsage: 'array',
    keystoreAvailable: 'boolean', metadata: 'array', notAfter: 'string', notBefore: 'string', privateKeyAvailability: 'boolean',
    protocolInfo: 'object', publicKeyAlgorithm: 'string', raProfile: 'object', registerAttributes: 'array', registrationRequestAttributes: 'array',
    relatedCertificates: 'array', renewAttributes: 'array', revokeAttributes: 'array', serialNumber: 'string', signatureAlgorithm: 'string',
    state: 'string', subjectAlternativeNames: 'object', subjectDn: 'string', subjectType: 'string', uuid: 'string',
    validationStatus: 'string',
};
const FULL_OPERATION_SET = ['revoke', 'renew', 'rekey', 'validate', 'checkCompliance', 'validateChain', 'pushToLocation', 'discover', 'enrollAcme', 'enrollScep', 'enrollCmp', 'enrollEst'];

const kindOf = (value: unknown): string => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);

test.describe('Certificate detail and supported types', () => {
    test.describe.configure({ timeout: ISSUE_MS * 2 });

    test('S4: the detail keeps all 41 baseline fields at their path with their type and adds displayName and supportedOperations', { tag: REGRESSION }, async ({ api, made }) => {
        const ra = await made.raProfile('ejbca');
        const issued = await made.issue(ra, { suffix: 's4', sans: { dns: ['s4.example.test'], ip: [] } });
        const detail = await getCertificate(api, issued.uuid);

        expect(Object.keys(BASELINE_FIELDS), 'the baseline list has 41 fields').toHaveLength(41);
        for (const [field, kind] of Object.entries(BASELINE_FIELDS)) {
            expect(detail, `the field ${field} is at the top level`).toHaveProperty(field);
            if (detail[field] !== null) expect(kindOf(detail[field]), `the type of ${field}`).toBe(kind);
        }
        expect(Object.keys(detail).filter((key) => /^x\.?509$/i.test(key)), 'the X.509 fields stay flat: no nested type section').toEqual([]);
        expect(detail.certificateType).toBe('X.509');
        expect(typeof detail.displayName, 'displayName is added').toBe('string');
        expect(Array.isArray(detail.supportedOperations), 'supportedOperations is added').toBe(true);
        expect(detail.subjectAlternativeNames, 'the SANs of the CSR').toMatchObject({ dNSName: expect.arrayContaining(['s4.example.test']) });
    });

    test('S5: the supported operations of an X.509 certificate are the full set', { tag: REGRESSION }, async ({ api, made }) => {
        const ra = await made.raProfile('ejbca');
        const issued = await made.issue(ra, { suffix: 's5', sans: { ip: [] } });
        const detail = await getCertificate(api, issued.uuid);
        expect([...(detail.supportedOperations as string[])].sort()).toEqual([...FULL_OPERATION_SET].sort());
    });

    for (const adapter of ['ejbca', 'adcs'] as Adapter[]) {
        test(`S6: the supported types of an RA profile on ${adapter === 'ejbca' ? 'EJBCA-NG (v2)' : 'MS-ADCS-NG (v3)'} are X.509 only, on both endpoints`, { tag: REGRESSION }, async ({ api, made }) => {
            const ra = await made.raProfile(adapter);
            const urls = [
                `/api/v1/authorities/${ra.authorityUuid}/raProfiles/${ra.uuid}/certificateTypes`,
                `${opsBase(ra)}/certificateTypes`,
            ];
            for (const url of urls) {
                const answer = await sendRaw(api, 'GET', url);
                expect(answer.status, `${url}: ${answer.text.slice(0, 300)}`).toBe(200);
                expect(answer.json, url).toEqual([{ certificateType: 'X.509' }]);
            }
        });
    }

    for (const adapter of ['ejbca', 'adcs'] as Adapter[]) {
        test(`S7: issue without certificateType and format on ${adapter === 'ejbca' ? 'EJBCA-NG (v2)' : 'MS-ADCS-NG (v3)'} gives an X.509 certificate with a PKCS#10 request`, { tag: REGRESSION }, async ({ api, made }) => {
            const ra = await made.raProfile(adapter);
            const issued = await made.issue(ra, { suffix: `s7-${adapter}`, sans: { ip: [] }, body: { format: undefined, certificateType: undefined } });
            const detail = await apiJson<Record<string, any>>(api, 'GET', `/api/v1/certificates/${issued.uuid}`);
            expect(detail.state).toBe('issued');
            expect(detail.certificateType).toBe('X.509');
            expect(detail.certificateRequest?.certificateRequestFormat).toBe('pkcs10');
        });
    }
});
