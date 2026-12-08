/**
 * downloads-and-validation — Epic ilm#259: certificate and chain downloads, validation and compliance of X.509 certificates on the common model.
 * WHY: these features moved to the certificate type handler; the files, the chain and the results must be as before.
 * HOW: upload a leaf with its intermediate and download every format; issue a certificate and read its validation and compliance.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { apiJson, getCertificate } from '../../../utils/regression/apiReads';
import { expectRefused } from '../../../utils/regression/errorContract';
import { certificate } from '../../../utils/regression/inventory/importFixtures';
import { sendRaw } from '../../../utils/regression/lifecycle/rawAnswers';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { parseCertificate, sha256Fingerprint } from '../../../utils/regression/pkiBuilders';
import { pollUntil } from '../../../utils/regression/wait';
import { send } from '../../../utils/epicOwnership';
import { test } from '../../../utils/epic259Utils';
import { associateOwnComplianceProfile, checkOwnCertificateCompliance, createOwnComplianceProfile, overallComplianceStatus, patchOwnComplianceRule } from '../../../utils/regression/platform/complianceProfiles';
import { keyLengthRule } from '../../../utils/epic259Utils';
import { associateOwnComplianceProfile, checkOwnCertificateCompliance, createOwnComplianceProfile, overallComplianceStatus, patchOwnComplianceRule } from '../../../utils/regression/platform/complianceProfiles';
import { keyLengthRule } from '../../../utils/epic259Utils';
import * as forge from 'node-forge';

const REGRESSION = ['@epic-259', '@regression'];

interface Download { format: string; encoding: string; content: string }

/** The fingerprints of the certificates inside a downloaded file: PEM or DER, raw or PKCS#7. */
function fingerprintsIn(download: Download): string[] {
    const bytes = Buffer.from(download.content, 'base64');
    const text = bytes.toString('latin1');
    expect(text.includes('-----BEGIN'), `${download.format} ${download.encoding} is delivered as ${download.encoding}`).toBe(download.encoding.toLowerCase() === 'pem');
    if (download.format === 'pkcs7') {
        const message = text.includes('BEGIN PKCS7') ? forge.pkcs7.messageFromPem(text) : forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(bytes.toString('binary')));
        return (message as unknown as { certificates: forge.pki.Certificate[] }).certificates.map((c) => sha256Fingerprint(c));
    }
    if (text.includes('BEGIN CERTIFICATE')) return text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)!.map((pem) => sha256Fingerprint(parseCertificate(pem)));
    return [sha256Fingerprint(parseCertificate(bytes.toString('base64')))];
}

test.describe('Downloads, validation and compliance', () => {
    test.describe.configure({ timeout: 240_000 });

    test('S30: certificate and chain downloads hold the certificates of the chain API; RAW DER of a chain is refused', { tag: REGRESSION }, async ({ api, made }) => {
        const root = certificate(ownCommonName('s30-root'), { ca: true });
        const intermediate = certificate(ownCommonName('s30-ca'), { ca: true, issuer: root });
        const leaf = certificate(ownCommonName('s30-leaf'), { issuer: intermediate });
        const uuids: string[] = [];
        for (const identity of [root, intermediate, leaf]) {
            const answer = await made.upload(Buffer.from(identity.pem), identity.cn);
            expect(answer.status, answer.text.slice(0, 300)).toBe(201);
            uuids.push(String((answer.json as { uuid: string }).uuid));
        }
        const leafUuid = uuids[2];

        for (const [format, encoding] of [['raw', 'pem'], ['raw', 'der'], ['pkcs7', 'pem'], ['pkcs7', 'der']]) {
            const file = await apiJson<Download>(api, 'GET', `/api/v1/certificates/${leafUuid}/${format}?encoding=${encoding}`);
            expect(fingerprintsIn(file), `${format} ${encoding} holds the certificate`).toEqual([leaf.fingerprint]);
        }

        const chain = await apiJson<{ certificates: Array<{ fingerprint: string }> }>(api, 'GET', `/api/v1/certificates/${leafUuid}/chain?withEndCertificate=true`);
        const chainFingerprints = chain.certificates.map((c) => c.fingerprint);
        expect(chainFingerprints, 'the chain API lists the leaf, the intermediate and the root').toEqual([leaf.fingerprint, intermediate.fingerprint, root.fingerprint]);
        for (const [format, encoding] of [['raw', 'pem'], ['pkcs7', 'pem'], ['pkcs7', 'der']]) {
            const file = await apiJson<Download>(api, 'GET', `/api/v1/certificates/${leafUuid}/chain/${format}?encoding=${encoding}&withEndCertificate=true`);
            expect(fingerprintsIn(file).sort(), `chain ${format} ${encoding}`).toEqual([...chainFingerprints].sort());
        }
        const rawDer = await sendRaw(api, 'GET', `/api/v1/certificates/${leafUuid}/chain/raw?encoding=der&withEndCertificate=true`);
        expectRefused(rawDer, { status: 422, text: 'DER encoding of raw format is unsupported for certificate chain.' });
    });

    test('S31: validation runs after issue and explicitly, and a compliance check is accepted', { tag: REGRESSION }, async ({ api, own, made }) => {
        const ra = await made.raProfile('ejbca');
        const issued = await made.issue(ra, { suffix: 's31', sans: { ip: [] } });
        const validated = await pollUntil(() => getCertificate(api, issued.uuid), (detail) => !!detail.validationStatus && detail.validationStatus !== 'not_checked', { timeoutMs: 90_000, intervalMs: 3000, tolerateErrors: 0, onTimeout: 'return' });
        expect(validated?.validationStatus, 'automatic validation after issue sets a status').not.toBe('not_checked');

        const result = await apiJson<{ resultStatus: string }>(api, 'GET', `/api/v1/certificates/${issued.uuid}/validate`);
        expect(result.resultStatus, 'explicit validation gives a result').toBeTruthy();

        const compliance = await send(made.admin, 'POST', '/api/v2/compliance/certificates', [issued.uuid]);
        expect(compliance.status, compliance.text.slice(0, 300)).toBe(204);

        const rule = await keyLengthRule(api, 2048);
        test.skip(!rule, 'no connected x509 compliance provider with the key length rule');
        const profile = await createOwnComplianceProfile(api, own.spec, 's31');
        expect((await associateOwnComplianceProfile(api, profile, 'raProfiles', ra)).status(), 'the compliance profile is associated with the RA profile').toBeLessThan(300);
        expect((await patchOwnComplianceRule(api, profile, rule!.ref, rule!.attributes)).status(), 'the rule key length equals 2048 is added').toBeLessThan(300);
        const checked = await checkOwnCertificateCompliance(api, issued);
        expect(overallComplianceStatus(checked), JSON.stringify(checked).slice(0, 300)).toBe('ok');
        expect(String((await getCertificate(api, issued.uuid)).complianceStatus).toLowerCase(), 'the certificate shows the result').toBe('ok');
    });

    test('S31: the compliance result of an X.509 certificate under a rule is shown on the certificate', { tag: REGRESSION }, async ({ api, own, made }) => {
        const rule = await keyLengthRule(api, 2048);
        test.skip(!rule, 'no connected x509 compliance provider with the key length rule');
        const ra = await made.raProfile('ejbca');
        const issued = await made.issue(ra, { suffix: 's31-comp', sans: { ip: [] } });
        const profile = await createOwnComplianceProfile(api, own.spec, 's31');
        expect((await associateOwnComplianceProfile(api, profile, 'raProfiles', ra)).status(), 'the compliance profile is associated with the RA profile').toBeLessThan(300);
        expect((await patchOwnComplianceRule(api, profile, rule!.ref, rule!.attributes)).status(), 'the rule key length equals 2048 is added').toBeLessThan(300);
        const checked = await checkOwnCertificateCompliance(api, issued);
        expect(overallComplianceStatus(checked), JSON.stringify(checked).slice(0, 300)).toBe('ok');
        expect(String((await getCertificate(api, issued.uuid)).complianceStatus).toLowerCase(), 'the certificate shows the result').toBe('ok');
    });
});
