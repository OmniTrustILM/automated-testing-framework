/**
 * InventoryViewTabs — the saved views strip above a list (Standard, own views) and its summary bar.
 */
import { expect, Locator, Page } from '@playwright/test';
import { escapeRegExp } from '../utils/regression/text';
import { fillText } from './ui/form';

export class InventoryViewTabs {
    readonly page: Page;
    // View tabs and creating a view
    readonly newViewButton: Locator;
    readonly nameInput: Locator;
    readonly createButton: Locator;
    // Summary bar
    readonly unsavedNote: Locator;
    readonly saveButton: Locator;

    constructor(page: Page) {
        this.page = page;
        this.newViewButton = page.getByTestId('view-tabs-new');
        this.nameInput = page.getByTestId('view-tabs-create-input');
        this.createButton = page.getByRole('button', { name: 'Create view' });
        this.unsavedNote = page.getByTestId('view-tabs-summary-unsaved');
        this.saveButton = page.getByTestId('view-tabs-summary-save');
    }

    /** The tab of a view, also while it shows " (unsaved changes)". */
    tab(name: string): Locator {
        return this.page.getByRole('tab', { name: new RegExp(`^${escapeRegExp(name)}( \\(unsaved changes\\))?$`) });
    }

    // Actions

    async createView(name: string): Promise<void> {
        await this.newViewButton.click();
        await fillText(this.nameInput, name);
        await this.createButton.click();
        await expect(this.tab(name), 'the new view is open').toHaveAttribute('aria-selected', 'true');
    }

    async openView(name: string): Promise<void> {
        await this.tab(name).click();
        await expect(this.tab(name)).toHaveAttribute('aria-selected', 'true');
    }

    async saveChanges(name: string): Promise<void> {
        await expect(this.unsavedNote, 'the view has unsaved changes').toBeVisible();
        await this.saveButton.click();
        await expect(this.unsavedNote, `${name} is saved`).toHaveCount(0);
    }
}
