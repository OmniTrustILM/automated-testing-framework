/**
 * ConditionDetailPage — the detail page of a rule condition; its items are edited in place through the filter widget.
 */

import { Locator, Page, expect } from '@playwright/test';
import { openHashRoute } from './ui/openHashRoute';
import { ConditionItemsEditor } from './ConditionItemsEditor';

export class ConditionDetailPage {
    readonly itemsHeading: Locator;
    readonly items: ConditionItemsEditor;

    constructor(private readonly page: Page) {
        this.itemsHeading = page.getByRole('heading', { name: 'Condition Items' });
        this.items = new ConditionItemsEditor(page);
    }

    async open(conditionUuid: string): Promise<void> {
        await openHashRoute(this.page, `conditions/detail/${conditionUuid}`);
        await expect(this.itemsHeading, 'the condition items are shown').toBeVisible();
    }
}
