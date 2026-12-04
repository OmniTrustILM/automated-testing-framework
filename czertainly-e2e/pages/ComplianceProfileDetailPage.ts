/**
 * ComplianceProfileDetailPage — a compliance profile's detail page: the internal rules offered under "Available Rules & Groups" and their edit dialog.
 * WHY: an internal rule has no page of its own; it is edited in a dialog from the profile it can be assigned to.
 * HOW: filter the available rules to internal ones, open the rule's Edit; the dialog's items are a ConditionItemsEditor.
 */

import { Locator, Page, expect } from '@playwright/test';
import { chooseOption } from './ui/select';
import { openHashRoute } from './ui/openHashRoute';
import { widgetTitled } from './ui/widget';
import { ConditionItemsEditor } from './ConditionItemsEditor';

export class ComplianceProfileDetailPage {
    readonly dialog: Locator;
    readonly items: ConditionItemsEditor;
    private readonly available: Locator;

    constructor(private readonly page: Page) {
        this.dialog = page.getByRole('dialog', { name: 'Edit Internal Rule' });
        this.items = new ConditionItemsEditor(page, this.dialog);
        this.available = widgetTitled(page, 'Available Rules & Groups');
    }

    async open(profileUuid: string): Promise<void> {
        await openHashRoute(this.page, `complianceprofiles/detail/${profileUuid}`);
        await expect(this.available, 'the available rules are shown').toBeVisible();
    }

    async editInternalRule(ruleName: string): Promise<void> {
        await chooseOption(this.page, this.available.getByRole('button', { name: 'Select...' }), 'Internal');
        const row = this.available.getByRole('row').filter({ hasText: ruleName });
        await row.getByRole('button', { name: 'Edit' }).click();
        await expect(this.dialog, 'the edit dialog opens').toBeVisible();
    }

    async save(): Promise<void> {
        await this.dialog.getByTestId('progress-button').click();
        await expect(this.dialog, 'the dialog closes after saving').toBeHidden();
    }
}
