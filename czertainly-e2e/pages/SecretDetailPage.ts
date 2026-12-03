/**
 * SecretDetailPage — the detail page of a secret and its Edit, Delete and Disable controls.
 */
import { expect, Locator, Page } from '@playwright/test';
import { Logger } from '../utils/Logger';

const logger = new Logger('SecretDetailPage');

export class SecretDetailPage {
    readonly page: Page;
    readonly main: Locator;
    readonly editButton: Locator;
    readonly deleteButton: Locator;
    readonly disableButton: Locator;

    constructor(page: Page) {
        this.page = page;
        this.main = page.locator('main');
        this.editButton = this.main.getByTestId('pencil-button').first();
        this.deleteButton = this.main.getByTestId('trash-button').first();
        this.disableButton = this.main.getByTestId('times-button').first();
    }

    async goToDetail(uuid: string): Promise<void> {
        logger.info(`Opening secret ${uuid}`);
        await this.page.goto(`/administrator/#/secrets/detail/${uuid}`);
        await expect(this.main).toBeVisible();
    }
}
