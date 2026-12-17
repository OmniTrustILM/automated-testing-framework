/**
 * token-keys — Epic ilm#259: issue, renew and rekey with a request that ILM builds from a key on a token.
 */
import { expect } from '../../../fixtures/regressionFixtures';
import { getCertificate } from '../../../utils/regression/apiReads';
import { opsBase } from '../../../utils/regression/lifecycle/certificateLabels';
import { ownCommonName } from '../../../utils/regression/ledger/runState';
import { waitIssued } from '../../../utils/regression/ownCertificates';
import { signingOperationAttributes } from '../../../utils/timestamping/provision/attributes';
import { Cleanup, send, sendOk } from '../../../utils/epicOwnership';
import type { ApiAnswer } from '../../../utils/regression/apiReads';
import { createKey } from '../../../utils/epicVisibility';
import { deleteCertificates, test } from '../../../utils/epic259Utils';
import { parseCertificate, publicKeyPemOf } from '../../../utils/regression/pkiBuilders';

interface Json { [key: string]: any }

test.describe('Requests built from a token key', () => {
    test.describe.configure({ timeout: 360_000 });

    test('S37: issue with the first key, renew without a key and rekey with the second are X.509 and carry the expected keys', { tag: ['@epic-259', '@regression'] }, async ({ made }) => {
        const ra = await made.raProfile('ejbca');
        const admin = made.admin;
        const cleanup = new Cleanup();
        const issued: string[] = [];
        try {
            const name = ownCommonName('s37').split('.')[0];
            const first = await createKey(admin, cleanup, `${name}-k1`);
            const second = await createKey(admin, cleanup, `${name}-k2`, { tokenProfileUuid: first.tokenProfileUuid });
            const signing = async (keyUuid: string): Promise<Json[]> => {
                const key = (await sendOk(admin, 'GET', `/api/v1/keys/${keyUuid}`)).json as Json;
                const privateItem = (key.items as Json[]).find((item) => String(item.type).toLowerCase().includes('private'));
                const definitions = (await sendOk(admin, 'GET', `/api/v1/operations/tokens/${key.tokenInstanceUuid}/tokenProfiles/${first.tokenProfileUuid}/keys/${keyUuid}/items/${privateItem!.uuid}/sign/attributes`)).json as Json[];
                return signingOperationAttributes(definitions as any, 'PKCS1-v1_5', 'SHA-256');
            };
            const csrDefinitions = (await sendOk(admin, 'GET', '/api/v1/certificates/csr/attributes')).json as Json[];
            const commonName = csrDefinitions.find((d) => d.name === 'commonName' && d.contentType === 'string');
            const cn = ownCommonName('s37');
            const track = (answer: ApiAnswer, note: string): string => {
                const uuid = made.track(answer, cn, note);
                if (uuid) issued.push(uuid);
                return uuid as string;
            };

            const issue = await send(admin, 'POST', `${opsBase(ra)}/certificates`, {
                format: 'pkcs10',
                attributes: [],
                csrAttributes: [{ name: 'commonName', uuid: commonName?.uuid, version: 'v3', contentType: 'string', content: [{ data: cn, contentType: 'string' }] }],
                signatureAttributes: await signing(first.uuid),
                keyUuid: first.uuid,
                tokenProfileUuid: first.tokenProfileUuid,
                customAttributes: [],
            });
            const issuedUuid = track(issue, 'S37 issue from the first key');
            expect(issue.status, issue.text.slice(0, 300)).toBe(200);
            await waitIssued(admin, issuedUuid);

            const renew = await send(admin, 'POST', `${opsBase(ra)}/certificates/${issuedUuid}/renew`, { attributes: [] });
            const renewedUuid = track(renew, 'S37 renew without a key');
            expect(renew.status, renew.text.slice(0, 300)).toBe(200);
            await waitIssued(admin, renewedUuid);

            const rekey = await send(admin, 'POST', `${opsBase(ra)}/certificates/${issuedUuid}/rekey`, {
                attributes: [],
                signatureAttributes: await signing(second.uuid),
                keyUuid: second.uuid,
                tokenProfileUuid: first.tokenProfileUuid,
            });
            const rekeyedUuid = track(rekey, 'S37 rekey with the second key');
            expect(rekey.status, rekey.text.slice(0, 300)).toBe(200);
            await waitIssued(admin, rekeyedUuid);

            for (const [what, uuid, key] of [['issued', issuedUuid, first.uuid], ['renewed', renewedUuid, first.uuid], ['rekeyed', rekeyedUuid, second.uuid]] as const) {
                const detail = await getCertificate(admin, uuid);
                expect(detail.certificateType, `${what} certificate type`).toBe('X.509');
                expect((detail.key as Json | undefined)?.uuid, `${what} certificate is linked to the expected key`).toBe(key);
            }

            const publicKeyOf = async (uuid: string): Promise<string> => {
                const file = (await sendOk(admin, 'GET', `/api/v1/certificates/${uuid}/raw?encoding=pem`)).json as Json;
                return publicKeyPemOf(parseCertificate(Buffer.from(file.content, 'base64').toString('latin1')));
            };
            const [issuedKey, renewedKey, rekeyedKey] = [await publicKeyOf(issuedUuid), await publicKeyOf(renewedUuid), await publicKeyOf(rekeyedUuid)];
            expect(renewedKey, 'the renewed certificate carries the public key of the first key').toBe(issuedKey);
            expect(rekeyedKey, 'the rekeyed certificate carries another public key than the first').not.toBe(issuedKey);

            const spki = (pem: string): string => pem.replace(/-----[A-Z ]+-----|\s/g, '');
            const storedPublicKey = async (keyUuid: string): Promise<string> => {
                const key = (await sendOk(admin, 'GET', `/api/v1/keys/${keyUuid}`)).json as Json;
                const publicItem = (key.items as Json[]).find((item) => String(item.type).toLowerCase().includes('public'));
                return String(publicItem!.keyData).replace(/\s/g, '');
            };
            expect(spki(rekeyedKey), 'the rekeyed certificate carries the public key of the second key').toBe(await storedPublicKey(second.uuid));
            expect(spki(issuedKey), 'the issued certificate carries the public key of the first key').toBe(await storedPublicKey(second.uuid));
        } finally {
            await deleteCertificates(admin, issued);
            await cleanup.run(admin);
        }
    });
});
