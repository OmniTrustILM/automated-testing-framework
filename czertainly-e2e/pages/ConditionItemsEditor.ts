/**
 * ConditionItemsEditor — the "Condition Items" widget of a rule condition and of an internal compliance rule: open an applied item, change it, add one.
 */

import { Locator, Page, expect } from '@playwright/test';
import { chooseOption } from './ui/select';
import { widgetTitled } from './ui/widget';
import { escapeRegExp } from '../utils/regression/text';

export class ConditionItemsEditor {
    private readonly widget: Locator;

    // Item form
    private readonly groupTrigger: Locator;
    private readonly fieldTrigger: Locator;
    private readonly operatorTrigger: Locator;
    readonly typedInput: Locator;
    private readonly addValueButton: Locator;
    private readonly commitButton: Locator;

    constructor(private readonly page: Page, scope: Locator | Page = page) {
        this.widget = widgetTitled(scope, 'Condition Items');

        this.groupTrigger = this.widget.getByTestId('select-group-trigger');
        this.fieldTrigger = this.widget.getByTestId('select-field-trigger');
        this.operatorTrigger = this.widget.getByTestId('select-conditions-trigger');
        this.typedInput = this.widget.getByRole('textbox', { name: 'Filter Value' });
        this.addValueButton = this.widget.getByRole('button', { name: 'Add', exact: true });
        this.commitButton = this.widget.getByRole('button', { name: /^(Apply|Update)$/ });
    }

    private badge(field: string, operator: string): Locator {
        return this.widget.getByRole('button', { name: new RegExp(`^Property '${escapeRegExp(field)}' ${escapeRegExp(operator)}`) });
    }

    selectedValue(value: string): Locator {
        return this.widget.getByRole('button', { name: `Remove ${value}`, exact: true });
    }

    private addedValue(field: string, value: string): Locator {
        return this.widget.getByRole('button', { name: `Remove ${value} from ${field}`, exact: true });
    }

    async openItem(field: string, operator: string): Promise<void> {
        await this.badge(field, operator).click();
        await expect(this.fieldTrigger, `the item ${field} ${operator} is open in the form`).toContainText(field);
    }

    async chooseOperator(label: string): Promise<void> {
        await chooseOption(this.page, this.operatorTrigger, label);
    }

    async startItem(field: string, operator: string): Promise<void> {
        await chooseOption(this.page, this.groupTrigger, 'Property');
        await chooseOption(this.page, this.fieldTrigger, field);
        await chooseOption(this.page, this.operatorTrigger, operator);
    }

    async typeValues(field: string, values: readonly string[]): Promise<void> {
        for (const value of values) {
            await this.typedInput.click();
            await this.typedInput.fill(value);
            await this.addValueButton.click();
            await expect(this.addedValue(field, value), `${value} is added to the item`).toBeVisible();
        }
    }

    async commit(): Promise<void> {
        await expect(this.commitButton, 'the item can be applied').toBeEnabled();
        await this.commitButton.click();
    }
}
