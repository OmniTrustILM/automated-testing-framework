/**
 * validation — Epic ilm#363: the validation purpose decides the validation status of the certificates under a CA, and rotation by overlap changes no other trust.
 * WHY: trust for validation is what makes a chain valid; adding or ending it must revalidate the certificates under the CA, and adding a new CA must not touch the old one.
 * HOW: a hierarchy generated for the test is uploaded; trust is added and removed through the v2 API and the stored validation status of each
 * certificate is polled (revalidation is queued after the change, so it is not read at once). Needs certificate validation on in Platform Settings.
 */
import { sendOk } from '../../../utils/epicOwnership';
import {
    DAY, REGRESSION, expect, expectValidationStatus, hierarchy, pki, remove, test, trust, trustOf, validationSettings, type Kit,
} from '../../../utils/epic363Utils';

test.describe.configure({ timeout: 600_000 });

/** Validation must be on for the platform; the tests read the setting and never change it. */
async function requireValidation(kit: Kit): Promise<void> {
    const settings = await validationSettings(kit.admin);
    test.skip(settings.enabled === false, 'certificate validation is off in Platform Settings');
}

/** Validates once, so the certificate has a stored status before the trust changes. */
async function validateNow(kit: Kit, uuid: string): Promise<void> {
    await sendOk(kit.admin, 'GET', `/api/v1/certificates/${uuid}/validate`);
}

test.describe('Validation purpose', () => {
    test('#5: a leaf is valid while the root of its chain is trusted for validation and invalid again after Remove; a self-signed CA follows its own trust', { tag: REGRESSION }, async ({ kit }) => {
        await requireValidation(kit);
        const { root, intermediate, leaf } = hierarchy(kit.name);
        const rootUuid = await kit.upload(root);
        await kit.upload(intermediate);
        const leafUuid = await kit.upload(leaf);
        await validateNow(kit, leafUuid);
        await expectValidationStatus(kit.admin, leafUuid, 'invalid', 'the leaf while its root is not trusted');

        const rows = await trust(kit.admin, [rootUuid]);
        await expectValidationStatus(kit.admin, leafUuid, 'valid', 'the leaf once the root is trusted for validation');

        const removed = await remove(kit.admin, [rows[rootUuid]]);
        expect(removed.status, removed.text.slice(0, 300)).toBe(200);
        await expectValidationStatus(kit.admin, leafUuid, 'invalid', 'the leaf after the root\'s trust is removed');

        const selfSigned = pki(kit.name('selfca'), { ca: true });
        const selfUuid = await kit.upload(selfSigned);
        await validateNow(kit, selfUuid);
        await expectValidationStatus(kit.admin, selfUuid, 'invalid', 'the self-signed CA while untrusted');
        const selfRows = await trust(kit.admin, [selfUuid]);
        await expectValidationStatus(kit.admin, selfUuid, 'valid', 'the self-signed CA while trusted');
        expect((await remove(kit.admin, [selfRows[selfUuid]])).status).toBe(200);
        await expectValidationStatus(kit.admin, selfUuid, 'invalid', 'the self-signed CA after Remove');
    });
});

test.describe('Rotation by overlap', () => {
    test('#8: adding the renewed CA keeps the old one trusted and both leaves valid; removing the old CA later leaves only its own leaf invalid', { tag: REGRESSION }, async ({ kit }) => {
        await requireValidation(kit);
        const rootName = kit.name('root');
        const oldRoot = pki(rootName, { ca: true });
        const oldLeaf = pki(kit.name('leaf-old'), { issuer: oldRoot, validFor: 90 * DAY });
        const newRoot = pki(rootName, { ca: true, validFor: 2 * 365 * DAY });
        const newLeaf = pki(kit.name('leaf-new'), { issuer: newRoot, validFor: 90 * DAY });

        const oldRootUuid = await kit.upload(oldRoot);
        const oldLeafUuid = await kit.upload(oldLeaf);
        const oldRows = await trust(kit.admin, [oldRootUuid]);
        await validateNow(kit, oldLeafUuid);
        await expectValidationStatus(kit.admin, oldLeafUuid, 'valid', 'the leaf of the old CA');

        const newRootUuid = await kit.upload(newRoot);
        const newLeafUuid = await kit.upload(newLeaf);
        await trust(kit.admin, [newRootUuid]);
        expect((await trustOf(kit.admin, oldRootUuid))?.trustedCertificateUuid, 'the old CA keeps its trust row').toBe(oldRows[oldRootUuid]);
        await validateNow(kit, newLeafUuid);
        await expectValidationStatus(kit.admin, newLeafUuid, 'valid', 'the leaf of the renewed CA');
        await expectValidationStatus(kit.admin, oldLeafUuid, 'valid', 'the leaf of the old CA during the overlap');

        expect((await remove(kit.admin, [oldRows[oldRootUuid]])).status).toBe(200);
        await expectValidationStatus(kit.admin, oldLeafUuid, 'invalid', 'the leaf of the old CA after the old CA is removed');
        await expectValidationStatus(kit.admin, newLeafUuid, 'valid', 'the leaf of the renewed CA after the old CA is removed', 30_000);
        expect(await trustOf(kit.admin, newRootUuid), 'the renewed CA is still trusted').toBeDefined();
    });
});
