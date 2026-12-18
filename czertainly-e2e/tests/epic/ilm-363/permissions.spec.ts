/**
 * permissions — Epic ilm#363: only the trusted-certificate permission changes trust, through the v2 API, the old trustedCa field and the section.
 * WHY: trust decides what the platform accepts; an owner or a certificate editor must not be able to change it, and each trust action needs its own grant.
 * HOW: the persona account P (EPIC_USER_P_*) is given one role per scenario (utils/epicVisibility Persona; its own roles are put back after each
 * test), acts through the API and the administrator UI on CAs the administrator uploaded for the test, and the trust is read back as the administrator.
 * All tests of this file re-role the same account, so they run in one worker.
 */
import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { send, sendOk } from '../../../utils/epicOwnership';
import { Persona } from '../../../utils/epicVisibility';
import { signInAsPersona } from '../../../pages/ui/signIn';
import { expectDisabledWithPermissionTooltip } from '../../../pages/ui/permissionTooltip';
import { CertificateDetailPage } from '../../../pages/CertificateDetailPage';
import { TrustedCertificatesPage, trustRow } from '../../../pages/TrustedCertificatesPage';
import { PlatformLabels } from '../../../utils/regression/inventory/fieldLabels';
import type { PermissionDocument } from '../../../utils/regression/rbac/authApi';
import {
    EPIC_ONLY, TRUSTED, addByUuids, expect, expectSucceeded, pki, platform, remove, sortedPurposes, test as kitTest, trust, trustAuditEntries, trustOf,
} from '../../../utils/epic363Utils';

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

        const seen = ((await sendOk(persona.api, 'GET', `/api/v1/certificates/${uuid}`)).json as { trust?: { purposes: string[] } }).trust;
        expect(sortedPurposes(seen?.purposes), 'the owner reads the trust on the detail').toEqual(['validation']);
        for (const value of [false, true]) {
            const answer = await send(persona.api, 'PATCH', `/api/v1/certificates/${uuid}`, { trustedCa: value });
            expect(answer.status, `trustedCa ${value} as the owner: ${answer.text.slice(0, 300)}`).toBe(403);
        }
        expect((await trustOf(kit.admin, uuid))?.trustedCertificateUuid, 'the trust is unchanged').toBe(rows[uuid]);
    });

    test('#2: a certificate editor with read access to trusted certificates cannot add trust, and the refused call is audited as a failure', { tag: EPIC_ONLY }, async ({ kit, persona }) => {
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
        const field = await send(persona.api, 'PATCH', `/api/v1/certificates/${uuid}`, { trustedCa: true });
        expect(field.status, `trustedCa without update: ${field.text.slice(0, 300)}`).toBe(403);
        expect(await trustOf(kit.admin, uuid), 'not trusted').toBeUndefined();
    });

    test('QA-S36: update on trusted certificates, without create, cannot Add but trusts and untrusts through the trustedCa field', { tag: EPIC_ONLY }, async ({ kit, persona }) => {
        const uuid = await kit.upload(pki(kit.name('ca'), { ca: true }));
        await persona.become(kit.cleanup, `${kit.prefix}-u`, role(CERTIFICATE_EDITOR, { name: 'trustedCertificates', actions: ['list', 'detail', 'update'] }));

        expect((await addByUuids(persona.api, [uuid])).status, 'Add without create').toBe(403);
        expect(await trustOf(kit.admin, uuid), 'the refused Add trusts nothing').toBeUndefined();
        expect((await send(persona.api, 'PATCH', `/api/v1/certificates/${uuid}`, { trustedCa: true })).status, 'trustedCa true with update').toBe(204);
        expect(sortedPurposes((await trustOf(kit.admin, uuid))?.purposes), 'trusted for validation').toEqual(['validation']);
        expect((await send(persona.api, 'PATCH', `/api/v1/certificates/${uuid}`, { trustedCa: false })).status, 'trustedCa false with update').toBe(204);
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
        await expect(trustRow(page), 'the trusted CA shows its purpose').toContainText('Validation');
        await expect(trustRow(page).getByRole('link', { name: 'Manage' }), 'no Manage link without the trusted-certificate list').toHaveCount(0);
        await expect(trustRow(page).getByRole('checkbox').or(trustRow(page).getByRole('switch')), 'no switch').toHaveCount(0);

        await detail.goToDetail(untrusted);
        await expect(trustRow(page), 'the untrusted CA').toContainText('Not trusted');
        await expect(trustRow(page).getByRole('link', { name: /^Trust/ }), 'no Trust link without the trusted-certificate create').toHaveCount(0);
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
