/**
 * SigningRecordDetailPage — the detail page of a signing record: its Delete control and the signing profile row.
 */
import { expect, Locator, Page } from '@playwright/test';
import { Logger } from '../utils/Logger';

const logger = new Logger('SigningRecordDetailPage');

export class SigningRecordDetailPage {
    readonly page: Page;
    readonly main: Locator;
    readonly deleteButton: Locator;
    readonly signingProfileRow: Locator;

    constructor(page: Page) {
        this.page = page;
        this.main = page.locator('main');
        this.deleteButton = this.main.getByTestId('delete-button').first();
        this.signingProfileRow = this.main.locator('tr[data-id="signingProfile"]');
    }

    async goToDetail(uuid: string): Promise<void> {
        logger.info(`Opening signing record ${uuid}`);
        await this.page.goto(`/administrator/#/signingrecords/detail/${uuid}`);
        await expect(this.main).toBeVisible();
    }
}
