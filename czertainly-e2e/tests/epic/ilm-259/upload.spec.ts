/**
 * upload — Epic ilm#259: the plain upload of X.509 certificates after the move to certificate types.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { expectRefused } from '../../../utils/regression/errorContract';
import { fingerprintFilter, getCertificate, searchCertificates } from '../../../utils/regression/apiReads';
import { certificate, csrPem, garbageBytes, pkcs12, REFUSAL } from '../../../utils/regression/inventory/importFixtures';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { certificatesNamed, test } from '../../../utils/epic259Utils';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REGRESSION = ['@epic-259', '@regression'];

test.describe('Upload of X.509 certificates', () => {
    test('S17: a PEM and a DER upload are stored as X.509 with the SHA-256 fingerprint of the DER', { tag: REGRESSION }, async ({ api, made }) => {
        const pem = certificate(ownCommonName('s17-pem'));
        const der = certificate(ownCommonName('s17-der'));
        for (const [identity, file] of [[pem, Buffer.from(pem.pem)], [der, der.der]] as const) {
            const uuid = await made.uploadCreated(file, identity.cn);
            const detail = await getCertificate(api, uuid);
            expect(detail.certificateType, identity.cn).toBe('X.509');
            expect(detail.fingerprint, identity.cn).toBe(identity.fingerprint);
        }
    });

    test('S18: a leaf is linked to its uploaded intermediate; a leaf without its issuer is stored with no issuer link', { tag: REGRESSION }, async ({ api, made }) => {
        const intermediate = certificate(ownCommonName('s18-ca'), { ca: true });
        const leaf = certificate(ownCommonName('s18-leaf'), { issuer: intermediate });
        const unknownIssuer = certificate(ownCommonName('s18-hidden-ca'), { ca: true });
        const orphan = certificate(ownCommonName('s18-orphan'), { issuer: unknownIssuer });

        const intermediateUuid = await made.uploadCreated(Buffer.from(intermediate.pem), intermediate.cn);
        const leafUuid = await made.uploadCreated(Buffer.from(leaf.pem), leaf.cn);
        const orphanUuid = await made.uploadCreated(Buffer.from(orphan.pem), orphan.cn);

        expect((await getCertificate(api, leafUuid)).issuerCertificateUuid, 'the leaf points at the intermediate').toBe(intermediateUuid);
        const stored = await getCertificate(api, orphanUuid);
        expect(stored.issuerCertificateUuid ?? null, 'no issuer link').toBeNull();
        expect(stored.fingerprint, 'the orphan is stored').toBe(orphan.fingerprint);
    });

    const refusals = [
        { what: 'a PKCS#12', file: (cn: string) => pkcs12(cn, 'Secret-12345').bytes, text: REFUSAL.uploadKeystore },
        { what: 'a PEM CSR', file: (cn: string) => Buffer.from(csrPem(cn).pem), text: REFUSAL.uploadNotCertificate('CERTIFICATE REQUEST') },
        { what: 'random bytes', file: () => garbageBytes(), text: REFUSAL.uploadInvalid },
    ];
    for (const { what, file, text } of refusals) {
        test(`S19: ${what} is refused with 422 and nothing is created`, { tag: REGRESSION }, async ({ api, made }) => {
            const cn = ownCommonName('s19');
            const answer = await made.upload(file(cn), cn);
            expectRefused(answer, { status: 422, text });
            expect(await certificatesNamed(api, cn), 'nothing is created').toEqual([]);
        });
    }

    test('S20: an OpenSSH user certificate is refused as an unsupported format', { tag: ['@epic-259'] }, async ({ api, made }) => {
        const dir = mkdtempSync(join(tmpdir(), 'ssh259-'));
        const run = (args: string[]) => spawnSync('ssh-keygen', args, { encoding: 'utf8' });
        test.skip(run(['-?']).error !== undefined, 'ssh-keygen is not on the runner');
        expect(run(['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'ca')]).status, 'CA key').toBe(0);
        expect(run(['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'user')]).status, 'user key').toBe(0);
        expect(run(['-q', '-s', join(dir, 'ca'), '-I', 'epic259', '-n', 'qa', join(dir, 'user.pub')]).status, 'signing').toBe(0);
        const file = readFileSync(join(dir, 'user-cert.pub'));
        const answer = await made.upload(file, 'openssh-user-certificate');
        expectRefused(answer, { status: 400, text: REFUSAL.uploadInvalid });
        expect(answer.text, 'the refusal names no created certificate').not.toMatch(/"uuid"/);
        const blob = Buffer.from(file.toString('utf8').split(/\s+/)[1] ?? '', 'base64');
        for (const stored of [file, blob]) {
            const fingerprint = createHash('sha256').update(stored).digest('hex');
            expect(await searchCertificates(api, fingerprintFilter(fingerprint)), `no certificate is stored under the SHA-256 ${fingerprint}`).toEqual([]);
        }
    });
});
