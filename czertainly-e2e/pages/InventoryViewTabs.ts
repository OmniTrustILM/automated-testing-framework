/**
 * InventoryViewTabs — the saved views strip above a list (Standard, own views) and its summary bar.
 * WHY: a view keeps columns, filters and sort of a list; the Type scenarios of ilm#259 check that a saved view comes back as saved.
 * HOW: views are found by their tab name; the bar's "unsaved" text and Save button by their test ids. Creating a view takes the list's state at that moment.
 */
import { expect, Locator, Page } from '@playwright/test';

export class InventoryViewTabs {
    readonly page: Page;
    readonly newViewButton: Locator;
    readonly nameInput: Locator;
    readonly createButton: Locator;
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

    tab(name: string): Locator {
        return this.page.getByRole('tab', { name: new RegExp(`^${name}`) });
    }

    async createView(name: string): Promise<void> {
        await this.newViewButton.click();
        await this.nameInput.click();
        await this.nameInput.fill(name);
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
