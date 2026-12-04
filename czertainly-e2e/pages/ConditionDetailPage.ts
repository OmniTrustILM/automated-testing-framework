/**
 * ConditionDetailPage — the detail page of a rule condition; its items are edited in place through the filter widget.
 * WHY: saving an item sends the whole condition back, so what the widget shows decides what is stored.
 * HOW: open by uuid; `items` is the Condition Items widget.
 */

import { Page, expect } from '@playwright/test';
import { openHashRoute } from './ui/openHashRoute';
import { ConditionItemsEditor } from './ConditionItemsEditor';

export class ConditionDetailPage {
    readonly items: ConditionItemsEditor;

    constructor(private readonly page: Page) {
        this.items = new ConditionItemsEditor(page);
    }

    async open(conditionUuid: string): Promise<void> {
        await openHashRoute(this.page, `conditions/detail/${conditionUuid}`);
        await expect(this.page.getByRole('heading', { name: 'Condition Items' }), 'the condition items are shown').toBeVisible();
    }
}
