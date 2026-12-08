/**
 * issue-refusals — Epic ilm#259: a certificate type the authority does not issue, and a malformed type value, are refused before any authority is called.
 * WHY: the type decides which handler and which request format apply; a refusal must be a clear 4xx and must leave no certificate behind, never a 5xx.
 * HOW: post the v2 issue with a valid PKCS#10 and a changed certificateType, on an own RA profile of each adapter, and look for certificates of the CSR's name.
 */
import { test, expect } from '../../../fixtures/regressionFixtures';
import { expectRefused } from '../../../utils/regression/errorContract';
import { csrFromKey, newKeyPair } from '../../../utils/regression/pkiBuilders';
import { sendRaw } from '../../../utils/regression/lifecycle/rawAnswers';
import { opsBase } from '../../../utils/regression/lifecycle/certificateLabels';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { Adapter, certificatesNamed, connectorOf, ownRaProfileOn } from '../../../utils/epic259Utils';

const ADAPTERS: Adapter[] = ['ejbca', 'adcs'];
const nameOfAdapter = (adapter: Adapter): string => (adapter === 'ejbca' ? 'EJBCA-NG (v2)' : 'MS-ADCS-NG (v3)');

interface Refusal { label: string; certificateType: string; format?: string; message: (raName: string) => string }
const REFUSED_TYPES: Refusal[] = [
    { label: 'CVC without a format', certificateType: 'CVC', message: (ra) => `The authority of the RA profile ${ra} does not issue certificates of type CVC` },
    { label: 'CVC with format pkcs10', certificateType: 'CVC', format: 'pkcs10', message: () => 'The request format pkcs10 is not supported for certificates of type CVC' },
    { label: 'SSH without a format', certificateType: 'SSH', message: () => 'Unsupported certificate type: SSH' },
    { label: 'SSH with format pkcs10', certificateType: 'SSH', format: 'pkcs10', message: () => 'Unsupported certificate type: SSH' },
];

const MALFORMED_TYPES: Array<[string, unknown]> = [
    ['FOO', 'FOO'], ['x.509 in the wrong case', 'x.509'], ['an empty string', ''], ['a number', 12345], ['a 10 kB string', 'A'.repeat(10 * 1024)],
];

async function issueBody(certificateType: unknown, format?: string): Promise<{ cn: string; body: Record<string, unknown> }> {
    const cn = ownCommonName('t259');
    const csr = csrFromKey(newKeyPair(), cn, { dns: [cn], ip: [] });
    return { cn, body: { request: csr.derBase64, format, certificateType, attributes: [], customAttributes: [] } };
}

test.describe('Issue refusals by certificate type', () => {
    for (const adapter of ADAPTERS) {
        for (const refusal of REFUSED_TYPES) {
            test(`S10: ${refusal.label} is refused with 422 before the authority on ${nameOfAdapter(adapter)}`, { tag: ['@epic-259'] }, async ({ api, own }) => {
                const ra = await ownRaProfileOn(api, own.spec, adapter);
                test.skip(!ra, `no connected ${connectorOf(adapter)} authority with an enabled RA profile`);
                const { cn, body } = await issueBody(refusal.certificateType, refusal.format);
                const answer = await sendRaw(api, 'POST', `${opsBase(ra!)}/certificates`, body);
                expectRefused(answer, { status: 422, text: refusal.message(ra!.name) });
                expect(await certificatesNamed(api, cn), 'nothing is created').toEqual([]);
            });
        }
    }

    for (const adapter of ADAPTERS) {
        for (const [label, value] of MALFORMED_TYPES) {
            test(`S11: certificateType ${label} is refused with 400 on ${nameOfAdapter(adapter)}`, { tag: ['@epic-259', '@regression'] }, async ({ api, own }) => {
                const ra = await ownRaProfileOn(api, own.spec, adapter);
                test.skip(!ra, `no connected ${connectorOf(adapter)} authority with an enabled RA profile`);
                const { cn, body } = await issueBody(value, 'pkcs10');
                const answer = await sendRaw(api, 'POST', `${opsBase(ra!)}/certificates`, body);
                expectRefused(answer, { status: 400, text: 'Unable to read HTTP message' });
                expect(await certificatesNamed(api, cn), 'nothing is created').toEqual([]);
            });
        }
    }
});
