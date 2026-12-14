/**
 * cmp-pop — Epic ilm#259: CMP still refuses an initial request whose proof of possession does not verify.
 * WHY: the enrollment flows moved to the certificate type handlers; the proof-of-possession check of CMP must stay with the protocol.
 * HOW: `openssl cmp` writes an ir (shared secret) to a file; the proof signature is broken and the protection recomputed, then the message is
 *      posted to the CMP endpoint of an own RA profile. The same message with an intact proof is the positive control.
 */
import * as fs from 'fs';
import { expect, test } from '../../../fixtures/areas/protocolTarget';
import { opensslCmp, describeCmp } from '../../../utils/regression/protocols/cmpClient';
import { csrWithSan } from '../../../utils/regression/pkiBuilders';
import { protocolPost } from '../../../utils/regression/protocols/protocolHttp';
import { prepareWorkDir, writeWorkFile } from '../../../utils/regression/protocols/externalToolRunner';
import { ownName, runId } from '../../../utils/regression/ledger/runState';
import { serverCreatedAfter } from '../../../utils/regression/apiReads';
import { ISSUE_MS } from '../../../utils/regression/timeouts';
import { cmpAnswerStatus, reprotectedRequest } from '../../../utils/cmpPopTamper';
import { certificatesNamed } from '../../../utils/epic259Utils';

test.describe('Proof of possession in CMP', () => {
    test('S15: CMP rejects an ir whose proof-of-possession signature does not verify with failInfo badPOP and issues nothing', { tag: ['@epic-259', '@regression'] }, async ({ api, own, cmpRig: run }, testInfo) => {
        test.setTimeout(ISSUE_MS);
        const cwd = prepareWorkDir(testInfo.outputPath('cmp-pop'));
        const cn = ownName('cmp-pop');
        const key = writeWorkFile(cwd, 'key.pem', csrWithSan('key-holder').privateKeyPem);
        // The server is unreachable on purpose: openssl writes the request before it tries to send it. Each message is its own transaction.
        const requestFile = (name: string): Buffer => {
            const written = opensslCmp({ command: 'ir', server: '127.0.0.1:9', path: '/', secret: run.secret, ref: runId(), newKey: key, subject: `/CN=${cn}`, certOut: `${name}.pem`, cwd, timeoutMs: 30_000, extraArgs: ['-reqout', `${name}.der`] });
            const der = fs.readFileSync(`${cwd}/${name}.der`);
            expect(der.length, describeCmp(written)).toBeGreaterThan(0);
            return der;
        };
        const controlDer = requestFile('control');
        const brokenDer = requestFile('broken');
        const url = `${run.server}${run.path}`;
        const post = (der: Buffer) => protocolPost(url, { contentType: 'application/pkixcmp', body: der });

        const createdAfter = await serverCreatedAfter(api);
        const control = await post(reprotectedRequest(controlDer, run.secret, false));
        await own.issuedNamed(cn, createdAfter, 'CMP ir with an intact proof of possession (positive control)');
        const controlAnswer = cmpAnswerStatus(control.body);
        expect(controlAnswer, `the intact request is accepted: the control proves the re-protection is valid (HTTP ${control.status}, ${JSON.stringify(controlAnswer.status)})`).toMatchObject({ body: 'ip', status: { statusLabel: 'accepted' } });
        const issuedBefore = (await certificatesNamed(api, cn)).length;
        expect(issuedBefore, 'the control request was issued').toBe(1);

        const refused = await post(reprotectedRequest(brokenDer, run.secret, true));
        await own.issuedNamed(cn, createdAfter, 'CMP ir with a broken proof of possession (must not be issued)');
        const answer = cmpAnswerStatus(refused.body);
        expect(answer.status?.statusLabel, `body ${answer.body}`).toBe('rejection');
        expect(answer.status?.failInfo, 'failInfo').toContain('badPOP');
        expect((await certificatesNamed(api, cn)).length, 'the broken request issued nothing more').toBe(issuedBefore);
    });
});
