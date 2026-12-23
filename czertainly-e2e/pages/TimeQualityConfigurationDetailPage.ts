/**
 * TimeQualityConfigurationDetailPage — the detail page of a time quality configuration: Edit, Delete, and the row of a custom attribute.
 */
import { expect, Locator, Page } from '@playwright/test';
import { Logger } from '../utils/Logger';

const logger = new Logger('TimeQualityConfigurationDetailPage');

export class TimeQualityConfigurationDetailPage {
    readonly page: Page;
    readonly main: Locator;
    readonly editButton: Locator;
    readonly deleteButton: Locator;
    readonly changingControls: Locator;
    readonly updatePermissionHint: Locator;

    constructor(page: Page) {
        this.page = page;
        this.main = page.locator('main');
        this.editButton = this.main.getByTestId('edit-button').first();
        this.deleteButton = this.main.getByTestId('delete-button').first();
        this.changingControls = this.main.getByTestId(/^(edit|pencil|trash|delete|check|times)-button$/);
        this.updatePermissionHint = this.main.getByText(/You need the Update permission/);
    }

    attributeRow(name: string): Locator {
        return this.main.locator('tr').filter({ hasText: name });
    }

    async goToDetail(uuid: string): Promise<void> {
        logger.info(`Opening time quality configuration ${uuid}`);
        await this.page.goto(`/administrator/#/timequalityconfigurations/detail/${uuid}`);
        await expect(this.main).toBeVisible();
    }
}
