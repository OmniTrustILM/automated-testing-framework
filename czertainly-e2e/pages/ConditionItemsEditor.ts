/**
 * ConditionItemsEditor — the "Condition Items" widget of a rule condition and of an internal compliance rule: open an applied item, change it, add one.
 * WHY: both places use the same filter widget, and what it offers depends on the caller's grants (a value list, or typed input).
 * HOW: give it the widget (the page's or the dialog's); an item is named by its field and operator as the badge reads.
 */

import { Locator, Page, expect } from '@playwright/test';
import { chooseOption } from './ui/select';
import { widgetTitled } from './ui/widget';
import { escapeRegExp } from '../utils/regression/text';

export class ConditionItemsEditor {
    private readonly widget: Locator;

    constructor(private readonly page: Page, scope: Locator | Page = page) {
        this.widget = widgetTitled(scope, 'Condition Items');
    }

    private badge(field: string, operator: string): Locator {
        return this.widget.getByRole('button', { name: new RegExp(`^Property '${escapeRegExp(field)}' ${escapeRegExp(operator)}`) });
    }

    private get commitButton(): Locator {
        return this.widget.getByRole('button', { name: /^(Apply|Update)$/ });
    }

    get typedInput(): Locator {
        return this.widget.getByRole('textbox', { name: 'Filter Value' });
    }

    selectedValue(value: string): Locator {
        return this.widget.getByRole('button', { name: `Remove ${value}`, exact: true });
    }

    async openItem(field: string, operator: string): Promise<void> {
        await this.badge(field, operator).click();
        await expect(this.widget.getByTestId('select-field-trigger'), `the item ${field} ${operator} is open in the form`).toContainText(field);
    }

    async chooseOperator(label: string): Promise<void> {
        await chooseOption(this.page, this.widget.getByTestId('select-conditions-trigger'), label);
    }

    async startItem(field: string, operator: string): Promise<void> {
        await chooseOption(this.page, this.widget.getByTestId('select-group-trigger'), 'Property');
        await chooseOption(this.page, this.widget.getByTestId('select-field-trigger'), field);
        await chooseOption(this.page, this.widget.getByTestId('select-conditions-trigger'), operator);
    }

    async typeValues(field: string, values: readonly string[]): Promise<void> {
        const input = this.typedInput;
        for (const value of values) {
            await input.click();
            await input.fill(value);
            await this.widget.getByRole('button', { name: 'Add', exact: true }).click();
            await expect(this.widget.getByRole('button', { name: `Remove ${value} from ${field}`, exact: true }), `${value} is added to the item`).toBeVisible();
        }
    }

    async commit(): Promise<void> {
        await expect(this.commitButton, 'the item can be applied').toBeEnabled();
        await this.commitButton.click();
    }
}
