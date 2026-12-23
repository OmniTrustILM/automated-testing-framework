/**
 * EventHistoryWidget — the Event History tab of an object's detail page: one row per trigger evaluated on the object (REG-WFL-05, 07, 17).
 */
import { expect, Locator, Page } from '@playwright/test';
import { CertificateDetailPage } from './CertificateDetailPage';
import { cellByHeader } from './ui/table';
import { widgetTitled } from './ui/widget';

export class EventHistoryWidget {
    readonly page: Page;

    // Event History widget
    readonly widget: Locator;
    readonly table: Locator;
    readonly rows: Locator;

    constructor(page: Page) {
        this.page = page;

        this.widget = widgetTitled(page.locator('main'), 'Event History');
        this.table = this.widget.getByTestId('paged-custom-table');
        this.rows = this.table.locator('tbody tr[data-id]');
    }

    private triggerRow(triggerName: string): Locator {
        return this.rows.filter({ hasText: triggerName }).first();
    }

    async goToCertificateHistory(uuid: string): Promise<void> {
        await new CertificateDetailPage(this.page).goToDetail(uuid, { tab: 'Event History' });
        await expect(this.widget).toBeVisible();
    }

    /**
     * `true` = met / performed (check icon), `false` = not (X icon). The cells hold an unnamed lucide icon only, so the icon's class
     * is the one hook there is; a cell with neither icon fails, so a missing icon never reads as `false`.
     */
    async readObjectRowFlags(triggerName: string): Promise<{ conditions: boolean; actions: boolean }> {
        const row = this.triggerRow(triggerName);
        await expect(row, `an object history row for ${triggerName}`).toBeVisible();
        const flag = async (headerId: string): Promise<boolean> => {
            const cell = await cellByHeader(this.table, row, headerId, 'the Event History table');
            const [yes, no] = [await cell.locator('svg.lucide-check').count(), await cell.locator('svg.lucide-x').count()];
            expect(yes + no, `the ${headerId} cell of ${triggerName} shows exactly one check or X icon`).toBe(1);
            return yes === 1;
        };
        return { conditions: await flag('conditions'), actions: await flag('actions') };
    }
}
