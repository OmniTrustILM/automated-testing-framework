/**
 * EstProfileDetailPage — the detail page of an EST profile: Edit, Delete, Enable and Disable, and the row of a custom attribute.
 */
import { expect, Locator, Page } from '@playwright/test';
import { Logger } from '../utils/Logger';

const logger = new Logger('EstProfileDetailPage');

export class EstProfileDetailPage {
    readonly page: Page;
    readonly main: Locator;
    readonly editButton: Locator;
    readonly deleteButton: Locator;
    readonly enableButton: Locator;
    readonly disableButton: Locator;
    readonly changingControls: Locator;
    readonly updatePermissionHint: Locator;

    constructor(page: Page) {
        this.page = page;
        this.main = page.locator('main');
        this.editButton = this.main.getByTestId('pencil-button').first();
        this.deleteButton = this.main.getByTestId('trash-button').first();
        this.enableButton = this.main.getByTestId('check-button').first();
        this.disableButton = this.main.getByTestId('times-button').first();
        this.changingControls = this.main.getByTestId(/^(edit|pencil|trash|delete|check|times)-button$/);
        this.updatePermissionHint = this.main.getByText(/You need the Update permission/);
    }

    attributeRow(name: string): Locator {
        return this.main.locator('tr').filter({ hasText: name });
    }

    async goToDetail(uuid: string): Promise<void> {
        logger.info(`Opening EST profile ${uuid}`);
        await this.page.goto(`/administrator/#/estprofiles/detail/${uuid}`);
        await expect(this.main).toBeVisible();
    }
}
