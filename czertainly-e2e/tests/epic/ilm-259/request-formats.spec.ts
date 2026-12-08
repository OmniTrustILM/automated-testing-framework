/**
 * request-formats — Epic ilm#259: issue with an explicit certificate type and each request format; content that does not match the stated format is refused.
 * WHY: the X.509 handler reads PKCS#10 and CRMF; the format says how to read the request, so a mismatch must be a clean 400, never a 5xx.
 * HOW: post the v2 issue on an own EJBCA-NG RA profile with a PKCS#10 and a CRMF request built in the test.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { expectRefused } from '../../../utils/regression/errorContract';
import { csrFromKey, newKeyPair } from '../../../utils/regression/pkiBuilders';
import { getCertificate } from '../../../utils/regression/apiReads';
import { opsBase } from '../../../utils/regression/lifecycle/certificateLabels';
import { sendRaw } from '../../../utils/regression/lifecycle/rawAnswers';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { waitIssued } from '../../../utils/regression/ownCertificates';
import { crmfWithSan } from '../../../utils/crmfBuilder';
import { certificatesNamed, test } from '../../../utils/epic259Utils';

const REGRESSION = ['@epic-259', '@regression'];

function requests(label: string) {
    const cn = ownCommonName(label);
    const keys = newKeyPair();
    return { cn, pkcs10: csrFromKey(keys, cn, { dns: [cn], ip: [] }).derBase64, crmf: crmfWithSan(keys, cn, [cn]).derBase64 };
}
const body = (request: string, format: string, extra: Record<string, unknown> = {}) => ({ request, format, certificateType: 'X.509', attributes: [], customAttributes: [], ...extra });

test.describe('Request formats of X.509 issue', () => {
    test.describe.configure({ timeout: 240_000 });

    for (const format of ['pkcs10', 'crmf'] as const) {
        test(`S8: issue with certificateType X.509 and format ${format} on EJBCA-NG gives an X.509 certificate with that request format`, { tag: REGRESSION }, async ({ api, made }) => {
            const ra = await made.raProfile('ejbca');
            const { cn, ...built } = requests(`s8-${format}`);
            const answer = await made.postIssue(ra, body(built[format], format));
            expect(answer.status, answer.text.slice(0, 300)).toBe(200);
            const uuid = String((answer.json as { uuid: string }).uuid);
            await waitIssued(api, uuid);
            const detail = await getCertificate(api, uuid);
            expect(detail.commonName).toBe(cn);
            expect(detail.certificateType).toBe('X.509');
            expect((detail.certificateRequest as { certificateRequestFormat?: string }).certificateRequestFormat).toBe(format === 'crmf' ? 'pkcs10' : 'crmf');
        });
    }

    test('S12: format crmf with PKCS#10 content is refused with 400 and nothing is created', { tag: REGRESSION }, async ({ api, made }) => {
        // bug draft: A request that does not match its stated format is refused with a generic message
        test.fail();
        const ra = await made.raProfile('ejbca');
        const { cn, pkcs10 } = requests('s12-a');
        const answer = await made.postIssue(ra, body(pkcs10, 'crmf'));
        expectRefused(answer, { status: 400, text: 'Cannot process CRMF request' });
        expect(await certificatesNamed(api, cn)).toEqual([]);
    });

    test('S12: format pkcs10 with CRMF content is refused with 400 and nothing is created', { tag: REGRESSION }, async ({ api, made }) => {
        // bug draft: A request that does not match its stated format is refused with a generic message
        test.fail();
        const ra = await made.raProfile('ejbca');
        const { cn, crmf } = requests('s12-b');
        const answer = await made.postIssue(ra, body(crmf, 'pkcs10'));
        expectRefused(answer, { status: 400, text: 'Cannot process PKCS#10 request' });
        expect(await certificatesNamed(api, cn)).toEqual([]);
    });

    test('S12: renew with a request that is not Base64 is refused with 400 and no successor is created', { tag: REGRESSION }, async ({ api, made }) => {
        const ra = await made.raProfile('ejbca');
        const issued = await made.issue(ra, { suffix: 's12-c', sans: { ip: [] } });
        const answer = await sendRaw(api, 'POST', `${opsBase(ra)}/certificates/${issued.uuid}/renew`, { request: 'not-base64!', format: 'pkcs10', attributes: [] });
        expectRefused(answer, { status: 400, text: 'The content is not a certificate request in Base64' });
        expect(await certificatesNamed(api, issued.cn), 'only the original certificate exists').toHaveLength(1);
    });
});
