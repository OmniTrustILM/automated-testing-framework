/**
 * permissions — Epic ilm#363: only the trusted-certificate permission changes trust (v2 API, the trustedCa field, the section). The persona account P
 * (EPIC_USER_P_*) gets one role per test and its own roles back afterwards; all tests re-role that account, so they run in one worker.
 */
import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { send, sendOk } from '../../../utils/epicOwnership';
import { Persona } from '../../../utils/epicVisibility';
import { signInAsPersona } from '../../../pages/ui/signIn';
import { expectDisabledWithPermissionTooltip } from '../../../pages/ui/permissionTooltip';
import { CertificateDetailPage } from '../../../pages/CertificateDetailPage';
import { TrustedCertificatesPage } from '../../../pages/TrustedCertificatesPage';
import { PlatformLabels } from '../../../utils/regression/inventory/fieldLabels';
import type { PermissionDocument } from '../../../utils/regression/rbac/authApi';
import {
    EPIC_ONLY, TRUSTED, addByUuids, certificateDetail, expect, expectSucceeded, pki, platform, remove, requireTrustAudit, setTrustedCa, sortedPurposes, test as kitTest,
    trust, trustAuditEntries, trustOf,
} from '../../../utils/epic363Utils';

/** The refusal names the missing trusted-certificate permission, not an RA profile Core also checks for a certificate update. */
const TRUST_PERMISSION_REFUSAL = "permission for 'Trusted Certificate'";

const test = kitTest.extend<{ persona: Persona }>({
    persona: async ({ kit }, use) => {
        const grant: APIRequestContext = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
        const persona = await Persona.open(kit.admin, grant, kit.env);
        try {
            await use(persona);
        } finally {
            try {
                await persona.dispose();
            } finally {
                await grant.dispose();
            }
        }
    },
});

test.describe.configure({ timeout: 300_000 });

const CERTIFICATE_EDITOR = { name: 'certificates', actions: ['list', 'detail', 'update'] };
const role = (...resources: NonNullable<PermissionDocument['resources']>): PermissionDocument => ({ allowAllResources: false, resources });

test.describe('Trust changes need the trusted-certificate permission (API)', () => {
    test('#1: the owner of a trusted CA without the trusted-certificate permission sees its trust and cannot change it through the trustedCa field', { tag: EPIC_ONLY }, async ({ kit, persona }) => {
        const uuid = await kit.upload(pki(kit.name('owned'), { ca: true }));
        const rows = await trust(kit.admin, [uuid]);
        await sendOk(kit.admin, 'PATCH', `/api/v1/certificates/${uuid}`, { ownerUuid: persona.userUuid });
        await persona.become(kit.cleanup, `${kit.prefix}-owner`, role(CERTIFICATE_EDITOR));

        const seen = (await certificateDetail(persona.api, uuid)).trust as { purposes: string[] } | undefined;
        expect(sortedPurposes(seen?.purposes), 'the owner reads the trust on the detail').toEqual(['validation']);
        for (const value of [false, true]) {
            const answer = await setTrustedCa(persona.api, uuid, value);
            expect(answer.status, `trustedCa ${value} as the owner: ${answer.text.slice(0, 300)}`).toBe(403);
            expect(answer.text, `trustedCa ${value}: refused for the trusted-certificate permission`).toContain(TRUST_PERMISSION_REFUSAL);
        }
        expect((await trustOf(kit.admin, uuid))?.trustedCertificateUuid, 'the trust is unchanged').toBe(rows[uuid]);
    });

    test('#2: a certificate editor with read access to trusted certificates cannot add trust, and the refused call is audited as a failure', { tag: EPIC_ONLY }, async ({ kit, persona }) => {
        await requireTrustAudit(kit.admin);
        const uuid = await kit.upload(pki(kit.name('ca'), { ca: true }));
        await persona.become(kit.cleanup, `${kit.prefix}-editor`, role(
            { name: 'certificates', actions: ['list', 'detail', 'update', 'create', 'delete'] }, { name: 'trustedCertificates', actions: ['list', 'detail'] },
        ));

        const answer = await addByUuids(persona.api, [uuid]);
        expect(answer.status, `Add as the editor: ${answer.text.slice(0, 300)}`).toBe(403);
        expect(await trustOf(kit.admin, uuid), 'not trusted').toBeUndefined();
        expect((await send(persona.api, 'POST', `${TRUSTED}/list`, { itemsPerPage: 1, pageNumber: 1, filters: [] })).status, 'the list may be read').toBe(200);

        const ownRefusal = (e: Record<string, unknown>) => (e.actor as { uuid?: string } | undefined)?.uuid === persona.userUuid && e.operation === 'create' && e.operationResult === 'failure';
        await expect.poll(async () => (await trustAuditEntries(kit.admin, [uuid])).filter(ownRefusal).length, {
            message: 'this Add of the test\'s certificate is in the audit log as a failure of the persona', timeout: 60_000, intervals: [3_000],
        }).toBeGreaterThan(0);
    });

    test('QA-S3: create and delete on trusted certificates, without update, add and remove trust but cannot use the trustedCa field', { tag: EPIC_ONLY }, async ({ kit, persona }) => {
        const uuid = await kit.upload(pki(kit.name('ca'), { ca: true }));
        await persona.become(kit.cleanup, `${kit.prefix}-cd`, role(CERTIFICATE_EDITOR, { name: 'trustedCertificates', actions: ['list', 'detail', 'create', 'delete'] }));

        const added = expectSucceeded(await addByUuids(persona.api, [uuid]), uuid, 'Add with create');
        expectSucceeded(await remove(persona.api, [String(added.uuid)]), String(added.uuid), 'Remove with delete');
        const field = await setTrustedCa(persona.api, uuid, true);
        expect(field.status, `trustedCa without update: ${field.text.slice(0, 300)}`).toBe(403);
        expect(field.text, 'refused for the trusted-certificate permission').toContain(TRUST_PERMISSION_REFUSAL);
        expect(await trustOf(kit.admin, uuid), 'not trusted').toBeUndefined();
    });

    test('QA-S36: update on trusted certificates, without create, cannot Add but trusts and untrusts through the trustedCa field', { tag: EPIC_ONLY }, async ({ kit, persona }) => {
        const uuid = await kit.upload(pki(kit.name('ca'), { ca: true }));
        // a certificate update also needs the members permission of the certificate's RA profile, or of none
        await persona.become(kit.cleanup, `${kit.prefix}-u`, role(
            CERTIFICATE_EDITOR, { name: 'raProfiles', actions: ['members'] }, { name: 'trustedCertificates', actions: ['list', 'detail', 'update'] },
        ));

        expect((await addByUuids(persona.api, [uuid])).status, 'Add without create').toBe(403);
        expect(await trustOf(kit.admin, uuid), 'the refused Add trusts nothing').toBeUndefined();
        const trusted = await setTrustedCa(persona.api, uuid, true);
        expect(trusted.status, `trustedCa true with update: ${trusted.text.slice(0, 300)}`).toBe(204);
        expect(sortedPurposes((await trustOf(kit.admin, uuid))?.purposes), 'trusted for validation').toEqual(['validation']);
        const untrusted = await setTrustedCa(persona.api, uuid, false);
        expect(untrusted.status, `trustedCa false with update: ${untrusted.text.slice(0, 300)}`).toBe(204);
        expect(await trustOf(kit.admin, uuid), 'no longer trusted').toBeUndefined();
        expect((await send(persona.api, 'GET', `/api/v1/certificates/${uuid}`)).status, 'still in the inventory').toBe(200);
    });
});

test.describe('Trust changes need the trusted-certificate permission (UI)', () => {
    test('#1: the owner without the trusted-certificate permission sees the "Trusted for" row with no Manage or Trust link', { tag: EPIC_ONLY }, async ({ kit, persona, page }) => {
        const trusted = await kit.upload(pki(kit.name('trusted'), { ca: true }));
        const untrusted = await kit.upload(pki(kit.name('untrusted'), { ca: true }));
        await trust(kit.admin, [trusted]);
        for (const uuid of [trusted, untrusted]) await sendOk(kit.admin, 'PATCH', `/api/v1/certificates/${uuid}`, { ownerUuid: persona.userUuid });
        await persona.become(kit.cleanup, `${kit.prefix}-owner-ui`, role(CERTIFICATE_EDITOR));

        await signInAsPersona(page, kit.env);
        const detail = new CertificateDetailPage(page);
        await detail.goToDetail(trusted);
        await expect(detail.trustRow, 'the trusted CA shows its purpose').toContainText('Validation');
        await expect(detail.trustRow.getByRole('link', { name: 'Manage' }), 'no Manage link without the trusted-certificate list').toHaveCount(0);
        await expect(detail.trustRow.getByRole('checkbox').or(detail.trustRow.getByRole('switch')), 'no switch').toHaveCount(0);

        await detail.goToDetail(untrusted);
        await expect(detail.trustRow, 'the untrusted CA').toContainText('Not trusted');
        await expect(detail.trustRow.getByRole('link', { name: /^Trust/ }), 'no Trust link without the trusted-certificate create').toHaveCount(0);
    });

    test('#2: a user who may only read trusted certificates sees the section with Add, Update and Remove disabled for the missing permission', { tag: EPIC_ONLY }, async ({ kit, persona, page }) => {
        const uuid = await kit.upload(pki(kit.name('ca'), { ca: true }));
        const rows = await trust(kit.admin, [uuid]);
        const deploymentSource = (await platform(kit.admin)).source === 'deployment';
        await persona.become(kit.cleanup, `${kit.prefix}-reader`, role(
            { name: 'certificates', actions: ['list', 'detail', 'update'] }, { name: 'trustedCertificates', actions: ['list', 'detail'] },
        ));
        const labels = await PlatformLabels.read(kit.admin);

        await signInAsPersona(page, kit.env);
        const section = new TrustedCertificatesPage(page);
        await section.open();
        await section.filterBySubject(labels, kit.prefix);
        await expect.poll(() => section.rowUuids(), { message: 'the reader sees the test\'s row' }).toEqual([rows[uuid]]);
        await expectDisabledWithPermissionTooltip(section.addButton, 'Add');
        await section.select(rows[uuid]);
        await expectDisabledWithPermissionTooltip(section.removeButton, 'Remove');
        if (deploymentSource) await expectDisabledWithPermissionTooltip(section.updateButton, 'Update');
    });

    test('#4: without the certificate create permission the Add dialog offers no file upload; with it, it does', { tag: EPIC_ONLY }, async ({ kit, persona, page }) => {
        const section = new TrustedCertificatesPage(page);
        await persona.become(kit.cleanup, `${kit.prefix}-nofile`, role(
            { name: 'certificates', actions: ['list', 'detail'] }, { name: 'trustedCertificates', actions: ['list', 'detail', 'create'] },
        ));
        await signInAsPersona(page, kit.env);
        await section.open();
        await section.openAdd();
        await expect(section.tab('From inventory'), 'the inventory picker is offered').toBeVisible();
        await expect(section.tab('Upload file'), 'no file upload without certificate create').toHaveCount(0);

        await persona.become(kit.cleanup, `${kit.prefix}-file`, role(
            { name: 'certificates', actions: ['list', 'detail', 'create'] }, { name: 'trustedCertificates', actions: ['list', 'detail', 'create'] },
        ));
        await signInAsPersona(page, kit.env);
        await section.open();
        await section.openAdd();
        await expect(section.tab('Upload file'), 'the file upload with certificate create').toBeVisible();
    });
});
