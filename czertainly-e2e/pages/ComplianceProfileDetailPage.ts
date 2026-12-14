/**
 * ComplianceProfileDetailPage — a compliance profile's detail page: the internal rules offered under "Available Rules & Groups" and their edit dialog.
 */

import { Locator, Page, expect } from '@playwright/test';
import { chooseOption } from './ui/select';
import { openHashRoute } from './ui/openHashRoute';
import { widgetTitled } from './ui/widget';
import { ConditionItemsEditor } from './ConditionItemsEditor';

export class ComplianceProfileDetailPage {
    // Available Rules & Groups
    private readonly available: Locator;
    private readonly availableKindFilter: Locator;
    private readonly availableRows: Locator;

    // Edit Internal Rule dialog
    readonly dialog: Locator;
    private readonly saveButton: Locator;
    readonly items: ConditionItemsEditor;

    constructor(private readonly page: Page) {
        this.available = widgetTitled(page, 'Available Rules & Groups');
        this.availableKindFilter = this.available.getByRole('button', { name: 'Select...' });
        this.availableRows = this.available.getByRole('row');

        this.dialog = page.getByRole('dialog', { name: 'Edit Internal Rule' });
        this.saveButton = this.dialog.getByTestId('progress-button');
        this.items = new ConditionItemsEditor(page, this.dialog);
    }

    async open(profileUuid: string): Promise<void> {
        await openHashRoute(this.page, `complianceprofiles/detail/${profileUuid}`);
        await expect(this.available, 'the available rules are shown').toBeVisible();
    }

    async editInternalRule(ruleName: string): Promise<void> {
        await chooseOption(this.page, this.availableKindFilter, 'Internal');
        await this.availableRows.filter({ hasText: ruleName }).getByRole('button', { name: 'Edit' }).click();
        await expect(this.dialog, 'the edit dialog opens').toBeVisible();
    }

    async save(): Promise<void> {
        await this.saveButton.click();
        await expect(this.dialog, 'the dialog closes after saving').toBeHidden();
    }
}
