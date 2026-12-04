/**
 * rule-conditions — Epic ilm#367: saving a rule condition does not break its values when the filter field has no value list for the caller.
 * WHY: a caller without the right to list certificates is offered typed input, not the stored values; an unchanged save must not turn a stored list into null.
 * HOW: the shared persona account edits a condition through the UI; the administrator opens single-value conditions whose value the catalogue does not offer.
 */

import { test, expect as baseExpect, request as playwrightRequest, APIRequestContext, Page } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, Json, adminApi, sendOk } from '../../../utils/epicOwnership';
import { Persona, createRaProfileOfSetup, uploadCertificate } from '../../../utils/epicVisibility';
import { newKeyMaterial } from '../../../utils/regression/pkiBuilders';
import { signInAsPersona, signInAsAdministrator } from '../../../pages/ui/signIn';
import { actAndWaitForApi } from '../../../pages/ui/waitForResponse';
import { propertyFilter } from '../../../utils/regression/inventory/searchApi';
import { ConditionDetailPage } from '../../../pages/ConditionDetailPage';
import { ComplianceProfileDetailPage } from '../../../pages/ComplianceProfileDetailPage';

// the shared environment answers slowly while two workers run: a page or request gets 30 s before an assertion fails
const expect = baseExpect.configure({ timeout: 30_000 });

test.describe.configure({ timeout: 420_000 });

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
let persona: Persona;
let cleanup = new Cleanup();
const run = uniqueName('e367r').toLowerCase();

test.beforeAll(async () => {
    test.setTimeout(90_000);
    env = loadEnv();
    grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    admin = adminApi(grant, env);
    persona = await Persona.open(admin, grant, env);
});

test.afterEach(async () => {
    test.setTimeout(test.info().timeout + 300_000);
    try {
        await persona.restore();
    } finally {
        await cleanup.run(admin);
        cleanup = new Cleanup();
    }
});

test.afterAll(async () => {
    try {
        await persona?.dispose();
    } finally {
        await admin?.dispose();
        await grant?.dispose();
    }
});

const keySizeItem = (value: unknown) => ({ fieldSource: 'property', fieldIdentifier: 'KEY_SIZE', operator: 'EQUALS', value });

/** A rule on certificates with one condition holding the items; the rule goes before the condition it uses. */
async function createRuleWithCondition(name: string, items: unknown[]): Promise<string> {
    const condition = (await sendOk(admin, 'POST', '/api/v1/workflows/conditions', {
        name: `${name}-c`, description: 'Epic test', type: 'checkField', resource: 'certificates', items,
    })).json as Json;
    cleanup.add('workflow condition', `${name}-c`, () => sendOk(admin, 'DELETE', `/api/v1/workflows/conditions/${condition.uuid}`));
    const rule = (await sendOk(admin, 'POST', '/api/v1/workflows/rules', {
        name, description: 'Epic test', resource: 'certificates', conditionsUuids: [condition.uuid],
    })).json as Json;
    cleanup.add('workflow rule', name, () => sendOk(admin, 'DELETE', `/api/v1/workflows/rules/${rule.uuid}`));
    return String(condition.uuid);
}

const storedItems = async (conditionUuid: string): Promise<Json[]> =>
    ((await sendOk(admin, 'GET', `/api/v1/workflows/conditions/${conditionUuid}`)).json as Json).items as Json[];

const sizes = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).map(String).sort();

test.describe('rule condition values', () => {
    test('S38: saving a rule condition does not break its values when the field has no value list', { tag: ['@epic-367', '@regression'] }, async ({ page }) => {
        const profileA = await createRaProfileOfSetup(admin, cleanup, env, `${run}-s38-a`);
        const conditionUuid = await createRuleWithCondition(`${run}-s38-rule`, [keySizeItem([2048, 4096])]);

        // P-cert-a with rules: list, detail, update
        await persona.become(cleanup, `${run}-s38-role`, {
            allowAllResources: false,
            resources: [
                { name: 'certificates', actions: ['list', 'detail'] },
                { name: 'raProfiles', actions: [], objects: [{ uuid: profileA.uuid, name: profileA.name, allow: ['list', 'members'], deny: [] }] },
                { name: 'authorities', actions: ['list'] },
                { name: 'rules', actions: ['list', 'detail', 'update'] },
            ],
        });
        await signInAsPersona(page, env);
        const condition = new ConditionDetailPage(page);
        await condition.open(conditionUuid);
        const savesCondition = { method: 'PUT', path: new RegExp(`/workflows/conditions/${conditionUuid}$`) };

        await condition.items.openItem('Key Size', 'equals');
        await expect(condition.items.typedInput, 'P-cert-a is offered typed input, not a value list, for Key Size').toBeVisible();
        const unchanged = await actAndWaitForApi(page, savesCondition, () => condition.items.commit());
        expect(unchanged.status(), 'the unchanged save is accepted').toBe(200);
        const afterUnchanged = await storedItems(conditionUuid);
        expect(afterUnchanged.length, 'one condition item').toBe(1);
        expect(afterUnchanged[0].value, 'the first condition is still [2048, 4096], not null').not.toBeNull();
        expect(sizes(afterUnchanged[0].value), 'the first condition keeps both values').toEqual(['2048', '4096']);

        // the widget refuses a second item with the same field and operator, so the new item is on the field next to it
        await condition.items.startItem('Alternative Key Size', 'equals');
        await condition.items.typeValues('Alternative Key Size', ['2048', '4096']);
        const added = await actAndWaitForApi(page, savesCondition, () => condition.items.commit());
        expect(added.status(), 'the added condition item is accepted').toBe(200);
        const afterAdded = await storedItems(conditionUuid);
        expect(afterAdded.length, 'the condition now holds two items').toBe(2);
        expect(afterAdded.map((i) => i.fieldIdentifier), 'the first item stays on Key Size').toContain('KEY_SIZE');
        expect(new Set(afterAdded.map((i) => i.fieldIdentifier)).size, 'the two items are on different fields').toBe(2);
        for (const item of afterAdded) expect(sizes(item.value), `${JSON.stringify(item.value)}: both values are stored`).toEqual(['2048', '4096']);

        // the administrator: a single value, not a list; a certificate with an RSA 2048 key is in the inventory
        await uploadCertificate(admin, cleanup, newKeyMaterial(), `${run}-s38.example.com`);
        const singleUuid = await createRuleWithCondition(`${run}-s38-single`, [keySizeItem(2048)]);
        await signInAsAdministrator(page, env);
        await condition.open(singleUuid);
        await condition.items.openItem('Key Size', 'equals');
        await expect(condition.items.selectedValue('2048'), 'the single-value condition opens with 2048 selected').toBeVisible();
    });

    async function openComplianceRule(page: Page): Promise<ComplianceProfileDetailPage> {
        await signInAsAdministrator(page, env);
        const sameSize = await sendOk(admin, 'POST', '/api/v1/certificates', {
            itemsPerPage: 1, pageNumber: 1, filters: [propertyFilter('KEY_SIZE', 'EQUALS', [7680])],
        });
        expect((sameSize.json as Json).totalItems, 'no certificate on the platform has a 7680-bit key').toBe(0);
        const ruleName = `${run}-s38-compliance`;
        const profile = (await sendOk(admin, 'POST', '/api/v2/complianceProfiles', { name: `${run}-s38-profile`, description: 'Epic test' })).json as Json;
        cleanup.add('compliance profile', String(profile.name), () => sendOk(admin, 'DELETE', `/api/v2/complianceProfiles/${profile.uuid}`));
        const rule = (await sendOk(admin, 'POST', '/api/v2/complianceProfiles/rules', {
            name: ruleName, description: 'Epic test', resource: 'certificates', conditionItems: [keySizeItem(7680)],
        })).json as Json;
        cleanup.add('compliance internal rule', ruleName, () => sendOk(admin, 'DELETE', `/api/v2/complianceProfiles/rules/${rule.uuid}`));

        const profilePage = new ComplianceProfileDetailPage(page);
        await profilePage.open(String(profile.uuid));
        await profilePage.editInternalRule(ruleName);
        await profilePage.items.openItem('Key Size', 'equals');
        await expect(profilePage.items.selectedValue('7680'), 'the compliance rule opens with 7680 selected').toBeVisible();
        return profilePage;
    }

    test('S38: a compliance rule on a value the field\'s catalogue does not offer opens with it selected', { tag: ['@epic-367', '@regression'] }, async ({ page }) => {
        await openComplianceRule(page);
    });

    test('S38: a rule value the field\'s catalogue does not offer is kept when its operator is changed', { tag: ['@epic-367', '@regression'] }, async ({ page }) => {
        // bug draft: Changing the operator of a compliance rule condition clears a value the field's catalogue does not offer
        test.fail();
        const ruleName = `${run}-s38-compliance`;
        const profilePage = await openComplianceRule(page);
        await profilePage.items.chooseOperator('not equals');
        await profilePage.items.commit();
        await profilePage.save();

        const stored = ((await sendOk(admin, 'GET', '/api/v2/complianceProfiles/rules?resource=certificates')).json as Json[]).find((r) => r.name === ruleName);
        expect(stored, 'the compliance rule is stored').toBeDefined();
        const items = stored!.conditionItems as Json[];
        expect(items.length, 'one condition item').toBe(1);
        expect(items[0].operator, 'the operator is Not Equals').toBe('NOT_EQUALS');
        expect(sizes(items[0].value), 'the value is still 7680 (a single value or a one-entry list)').toEqual(['7680']);
    });
});
