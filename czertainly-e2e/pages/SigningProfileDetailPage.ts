/**
 * SigningProfileDetailPage — the detail page of a signing profile and its Edit and Delete controls.
 */
import { expect, Locator, Page } from '@playwright/test';
import { Logger } from '../utils/Logger';

const logger = new Logger('SigningProfileDetailPage');

export class SigningProfileDetailPage {
    readonly page: Page;
    readonly main: Locator;
    readonly editButton: Locator;
    readonly deleteButton: Locator;
    readonly dialog: Locator;

    constructor(page: Page) {
        this.page = page;
        this.main = page.locator('main');
        this.editButton = this.main.getByTestId('edit-button').first();
        this.deleteButton = this.main.getByTestId('delete-button').first();
        this.dialog = page.getByRole('dialog');
    }

    async goToDetail(uuid: string): Promise<void> {
        logger.info(`Opening signing profile ${uuid}`);
        await this.page.goto(`/administrator/#/signingprofiles/detail/${uuid}`);
        await expect(this.main).toBeVisible();
    }
}
