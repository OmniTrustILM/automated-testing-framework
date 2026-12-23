/**
 * add — Epic ilm#363: adding trust from the inventory and by file, what can be trusted, and the bulk semantics of Add (each certificate is judged on
 * its own). Scenario ids are the rows of ilm#515 (QA-S<n>: ilm#557).
 */
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectRefused } from '../../../utils/regression/errorContract';
import { requiredCustomAttributes } from '../../../utils/regression/customAttributes';
import { CVCA_DER } from '../../../utils/cvcFixtures';
import { send, sendOk } from '../../../utils/epicOwnership';
import { deleteKeyIfOrphaned, getCertificateKeyUuid } from '../../../utils/keyUtils';
import {
    DAY, MINUTE, REFUSAL, REGRESSION, add, archive, addByFile, addByUuids, base64, bulkItems, expect, expectRefusedItem, expectSucceeded, inventoryByFingerprint,
    pki, sortedPurposes, test, trust, trustOf,
} from '../../../utils/epic363Utils';

test.describe.configure({ timeout: 180_000 });

test.describe('Add from the inventory', () => {
    test('#3: a bulk add of two CAs and an end-entity certificate adds the CAs and refuses the end-entity certificate with its reason', { tag: REGRESSION }, async ({ kit }) => {
        const root = pki(kit.name('root'), { ca: true });
        const intermediate = pki(kit.name('int'), { ca: true, issuer: root });
        const leaf = pki(kit.name('leaf'), { issuer: intermediate });
        const [rootUuid, intUuid, leafUuid] = [await kit.upload(root), await kit.upload(intermediate), await kit.upload(leaf)];

        const answer = await addByUuids(kit.admin, [rootUuid, intUuid, leafUuid]);
        expect(bulkItems(answer), 'one result item per certificate').toHaveLength(3);
        for (const [label, uuid] of [['root CA', rootUuid], ['intermediate CA', intUuid]] as const) {
            const item = expectSucceeded(answer, uuid, label);
            const trusted = await trustOf(kit.admin, uuid);
            expect(trusted?.trustedCertificateUuid, `${label}: the certificate detail names the trust row of the answer`).toBe(item.uuid);
            expect(sortedPurposes(trusted?.purposes), `${label}: trusted for validation`).toEqual(['validation']);
        }
        expectRefusedItem(answer, leafUuid, REFUSAL.notCa, 'end-entity certificate');
        expect(await trustOf(kit.admin, leafUuid), 'the end-entity certificate is not trusted').toBeUndefined();
    });

    test('#16: a certificate sent twice is processed once, and an unknown certificate fails only its own item while the call answers 200', { tag: REGRESSION }, async ({ kit }) => {
        const first = await kit.upload(pki(kit.name('a'), { ca: true }));
        const second = await kit.upload(pki(kit.name('b'), { ca: true }));
        const unknown = randomUUID();

        const answer = await addByUuids(kit.admin, [first, first.toUpperCase(), second, unknown]);
        expect(bulkItems(answer), 'the duplicate gives one item').toHaveLength(3);
        expectSucceeded(answer, first, 'the certificate sent twice');
        expectSucceeded(answer, second, 'the other certificate');
        expectRefusedItem(answer, unknown, REFUSAL.certificateNotFound, 'the unknown certificate');
        expect(sortedPurposes((await trustOf(kit.admin, first))?.purposes), 'the duplicate is trusted once, for validation').toEqual(['validation']);
    });

    test('#16: an empty list, no purpose, or neither or both of a list and a file are refused with 422 and change nothing', { tag: REGRESSION }, async ({ kit }) => {
        const ca = pki(kit.name('ca'), { ca: true });
        const uuid = await kit.upload(ca);
        const malformed: Array<[string, unknown, string]> = [
            ['an empty list', { certificateUuids: [], purposes: ['validation'] }, REFUSAL.exactlyOne],
            ['neither a list nor a file', { purposes: ['validation'] }, REFUSAL.exactlyOne],
            ['both a list and a file', { certificateUuids: [uuid], certificateContent: base64(ca.pem), purposes: ['validation'] }, REFUSAL.exactlyOne],
            ['an empty purpose list', { certificateUuids: [uuid], purposes: [] }, REFUSAL.noPurpose],
            ['no purpose field', { certificateUuids: [uuid] }, REFUSAL.noPurpose],
        ];
        for (const [label, body, message] of malformed) {
            expectRefused(await add(kit.admin, body), { status: 422, text: message, what: label });
        }
        expect(await trustOf(kit.admin, uuid), 'the certificate is still not trusted').toBeUndefined();
    });

    test('N1: an expired, an archived and a CA valid for 55 more minutes are refused, one valid for 65 more minutes is added', { tag: REGRESSION }, async ({ kit }) => {
        const now = Date.now();
        const expired = pki(kit.name('expired'), { ca: true, notBefore: new Date(now - 30 * DAY), notAfter: new Date(now - DAY) });
        const in55 = pki(kit.name('c55'), { ca: true, notAfter: new Date(now + 55 * MINUTE) });
        const in65 = pki(kit.name('c65'), { ca: true, notAfter: new Date(now + 65 * MINUTE) });
        const archived = pki(kit.name('archived'), { ca: true });
        const uuids = { expired: await kit.upload(expired), in55: await kit.upload(in55), in65: await kit.upload(in65), archived: await kit.upload(archived) };
        await archive(kit.admin, uuids.archived);

        const answer = await addByUuids(kit.admin, Object.values(uuids));
        expectRefusedItem(answer, uuids.expired, REFUSAL.expired, 'the expired CA');
        expectRefusedItem(answer, uuids.in55, REFUSAL.underAnHour, 'the CA valid for 55 more minutes');
        expectRefusedItem(answer, uuids.archived, REFUSAL.archived, 'the archived CA');
        expectSucceeded(answer, uuids.in65, 'the CA valid for 65 more minutes');

        const again = await addByUuids(kit.admin, [uuids.in65]);
        expectRefusedItem(again, uuids.in65, REFUSAL.alreadyTrusted, 'the CA added a second time');
    });

    test('#3: a self-signed end-entity certificate can be trusted', { tag: REGRESSION }, async ({ kit }) => {
        const uuid = await kit.upload(pki(kit.name('selfsigned')));
        const rows = await trust(kit.admin, [uuid]);
        expect((await trustOf(kit.admin, uuid))?.trustedCertificateUuid, 'trusted as a self-signed certificate').toBe(rows[uuid]);
    });
});

test.describe('Add by file', () => {
    test('#4: a CA that is not in the inventory is stored and trusted; the same file again is refused as already trusted', { tag: REGRESSION }, async ({ kit }) => {
        const ca = pki(kit.name('file'), { ca: true });
        kit.cleanUpIfStored(ca);

        const answer = await addByFile(kit.admin, ca.pem);
        const item = expectSucceeded(answer, ca.fingerprint, 'the uploaded CA (referenced by its SHA-256 fingerprint)');
        const stored = await inventoryByFingerprint(kit.admin, ca.fingerprint);
        expect(stored, 'the CA is in the inventory once').toHaveLength(1);
        const trusted = await trustOf(kit.admin, String(stored[0].uuid));
        expect(trusted?.trustedCertificateUuid, 'the inventory certificate carries the trust row of the answer').toBe(item.uuid);
        expect(sortedPurposes(trusted?.purposes)).toEqual(['validation']);

        const again = await addByFile(kit.admin, ca.pem);
        expectRefusedItem(again, ca.fingerprint, REFUSAL.alreadyTrusted, 'the same file again');
        expect(await inventoryByFingerprint(kit.admin, ca.fingerprint), 'still one certificate in the inventory').toHaveLength(1);
    });

    test('#4: an expired CA file is refused and not stored', { tag: REGRESSION }, async ({ kit }) => {
        const now = Date.now();
        const expired = pki(kit.name('expiredfile'), { ca: true, notBefore: new Date(now - 30 * DAY), notAfter: new Date(now - DAY) });
        kit.cleanUpIfStored(expired);

        expectRefusedItem(await addByFile(kit.admin, expired.der), expired.fingerprint, REFUSAL.expired, 'the expired CA file');
        await expect.poll(async () => (await inventoryByFingerprint(kit.admin, expired.fingerprint)).length, {
            message: 'the refused file is not in the inventory', timeout: 10_000, intervals: [2_000, 4_000, 4_000],
        }).toBe(0);
    });

    test('QA-S8: a file of a CA already in the inventory links it; a file of an archived inventory CA is refused and the inventory keeps one archived certificate', { tag: REGRESSION }, async ({ kit }) => {
        const present = pki(kit.name('present'), { ca: true });
        const presentUuid = await kit.upload(present);
        const linked = await addByFile(kit.admin, present.pem);
        const item = expectSucceeded(linked, present.fingerprint, 'the file of an inventory CA');
        expect((await trustOf(kit.admin, presentUuid))?.trustedCertificateUuid, 'the existing inventory certificate is the one trusted').toBe(item.uuid);
        expect(await inventoryByFingerprint(kit.admin, present.fingerprint), 'no second certificate').toHaveLength(1);

        const archived = pki(kit.name('archivedfile'), { ca: true });
        const archivedUuid = await kit.upload(archived);
        await archive(kit.admin, archivedUuid);
        expectRefusedItem(await addByFile(kit.admin, archived.pem), archived.fingerprint, REFUSAL.archived, 'the file of an archived inventory CA');
        const rows = await inventoryByFingerprint(kit.admin, archived.fingerprint);
        expect(rows.map((r) => r.uuid), 'the inventory still holds the one archived certificate').toEqual([archivedUuid]);
        expect(await trustOf(kit.admin, archivedUuid), 'not trusted').toBeUndefined();
    });
});

test.describe('Certificates that are not X.509', () => {
    test('N2: an OpenSSH certificate file is refused as not a single X.509 certificate', { tag: REGRESSION }, async ({ kit }) => {
        const dir = mkdtempSync(join(tmpdir(), 'ssh363-'));
        const run = (args: string[]) => spawnSync('ssh-keygen', args, { encoding: 'utf8' });
        test.skip(run(['-?']).error !== undefined, 'ssh-keygen is not on the runner');
        expect(run(['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'ca')]).status, 'SSH CA key').toBe(0);
        expect(run(['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'host')]).status, 'host key').toBe(0);
        expect(run(['-q', '-s', join(dir, 'ca'), '-I', kit.prefix, '-h', '-n', kit.name('ssh'), join(dir, 'host.pub')]).status, 'signing').toBe(0);

        const answer = await addByFile(kit.admin, readFileSync(join(dir, 'host-cert.pub')));
        expectRefused(answer, { status: 422, text: REFUSAL.notSingleX509, what: 'the OpenSSH certificate' });
    });

    // The CVC file is the one the ilm#259 tests upload, and the inventory keeps one certificate per fingerprint: @exclusive runs it alone.
    test('N2: a CVC certificate in the inventory is refused as not X.509', { tag: [...REGRESSION, '@exclusive'] }, async ({ kit }) => {
        const uploaded = await send(kit.admin, 'POST', '/api/v1/certificates/upload', {
            certificate: base64(CVCA_DER), customAttributes: await requiredCustomAttributes(kit.admin, 'certificates', kit.name('cvc')),
        });
        expect(uploaded.status, `the CVC upload: ${uploaded.text.slice(0, 300)}`).toBe(201);
        const uuid = String((uploaded.json as { uuid: string }).uuid);
        // Both steps are registered before any other request: the file's certificate left behind would make every CVC test refuse its upload.
        // The key step runs after the certificate step (the cleanup runs backwards), with the key uuid the certificate step read before its delete.
        let keyUuid: string | undefined;
        kit.cleanup.add('key', `key of CVC ${uuid}`, async () => {
            if (keyUuid) await deleteKeyIfOrphaned(kit.admin, keyUuid, kit.startedAt);
        });
        kit.cleanup.add('certificate', `CVC ${uuid}`, async () => {
            keyUuid ??= await getCertificateKeyUuid(kit.admin, uuid);
            await sendOk(kit.admin, 'DELETE', `/api/v1/certificates/${uuid}`);
        });
        kit.trustWatch.certificate(uuid);

        expectRefusedItem(await addByUuids(kit.admin, [uuid]), uuid, REFUSAL.notX509, 'the CVC certificate');
        expectRefused(await addByFile(kit.admin, CVCA_DER), { status: 422, text: REFUSAL.notSingleX509, what: 'the CVC file' });
        expect(await trustOf(kit.admin, uuid), 'not trusted').toBeUndefined();
    });
});
