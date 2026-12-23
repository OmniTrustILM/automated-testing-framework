/**
 * protocol-pop — Epic ilm#259: SCEP still refuses a request whose proof of possession does not verify.
 */
import * as forge from 'node-forge';
import { expect, test } from '../../../fixtures/areas/protocolTarget';
import { csrWithChallengePassword } from '../../../utils/regression/pkiBuilders';
import { ownName } from '../../../utils/regression/ledger/runState';
import { describeSscep, sscepEnroll, sscepGetCa, certificatesOfFile } from '../../../utils/regression/protocols/sscepClient';
import { prepareWorkDir, writeWorkFile } from '../../../utils/regression/protocols/externalToolRunner';
import { EXTERNAL_TOOL_MS, ISSUE_MS } from '../../../utils/regression/timeouts';
import { certificatesNamed } from '../../../utils/epic259Utils';

/** The PEM of the request with its last signature byte flipped. */
function withBrokenSignature(csrPem: string): string {
    const der = Buffer.from(forge.asn1.toDer(forge.pki.certificationRequestToAsn1(forge.pki.certificationRequestFromPem(csrPem))).getBytes(), 'binary');
    der[der.length - 1] ^= 0x01;
    return forge.pki.certificationRequestToPem(forge.pki.certificationRequestFromAsn1(forge.asn1.fromDer(der.toString('binary'))));
}

test.describe('Proof of possession in SCEP', () => {
    // The reason is the `fixme` annotation: it reaches the report (a fixme body never runs).
    test.fixme('S14: SCEP refuses a PKCSReq whose PKCS#10 signature does not verify with failInfo badRequest and issues nothing', { tag: ['@epic-259', '@regression'], annotation: [{ type: 'fixme', description: 'automated-testing-framework#212 and automated-testing-framework#221: the test creates the shared run RA profile qa-reg-adhoc-ra in its own worker and Epic runs never remove run-ledger objects (so a second night fails on the duplicate); the SCEP rig also needs plain-HTTP SCEP (#221)' }] }, async ({ api, own, scepRig: run }, testInfo) => {
        test.setTimeout(ISSUE_MS);
        const cwd = prepareWorkDir(testInfo.outputPath('sscep-pop'));
        const got = sscepGetCa({ url: run.url, caFile: 'ca.crt', cwd });
        expect(got.exitCode, describeSscep(got)).toBe(0);
        const caFile = got.files.find((f) => certificatesOfFile(f).some((c) => c.fingerprint === run.ca.certificate.fingerprint));
        expect(caFile, 'sscep wrote the protocol CA').toBeTruthy();

        const enroll = (name: string, csrPem: string, privateKeyPem: string) => {
            writeWorkFile(cwd, `${name}.key`, privateKeyPem);
            writeWorkFile(cwd, `${name}.csr`, csrPem);
            return sscepEnroll({ url: run.url, caCertFile: caFile!, keyFile: `${name}.key`, csrFile: `${name}.csr`, certOutFile: `${name}.crt`, cipher: 'aes', digest: 'sha256', cwd, timeoutMs: EXTERNAL_TOOL_MS, verbose: true });
        };

        const controlCn = ownName('scep-pop-ok');
        const control = csrWithChallengePassword(controlCn, run.password);
        const controlResult = enroll('control', control.pem, control.privateKeyPem);
        await own.recordNamed(controlCn, 'SCEP request with an intact proof of possession (positive control)');
        expect(controlResult.pkiStatus, `the intact request is accepted: ${describeSscep(controlResult)}`).toBe('SUCCESS');
        expect(controlResult.certificatePem, 'the control request returned a certificate').toBeTruthy();

        const cn = ownName('scep-pop');
        const csr = csrWithChallengePassword(cn, run.password);
        const result = enroll('client', withBrokenSignature(csr.pem), csr.privateKeyPem);
        await own.recordNamed(cn, 'SCEP request with a broken proof of possession (must not be issued)');

        expect(result.pkiStatus, describeSscep(result)).toBe('FAILURE');
        expect(result.failInfo, describeSscep(result)).toBe('badRequest');
        expect(result.certificatePem, 'no certificate was written').toBeFalsy();
        expect(await certificatesNamed(api, cn), 'no certificate was issued').toEqual([]);
    });
});
