/**
 * TrustedCertificatesPage — Settings > Trusted Certificates (fe-administrator, Epic ilm#363): the list and its filter, and the Add, Update and Remove
 * dialogs. Rows and their cells are found by the trust row uuid, as the page renders them.
 */
import { expect, Locator, Page } from '@playwright/test';
import { fillFilterText } from './ui/filter';
import { fillText } from './ui/form';
import { chooseOption, selectById } from './ui/select';
import { PlatformLabels } from '../utils/regression/inventory/fieldLabels';

export class TrustedCertificatesPage {
    // List: the heading, the toolbar, the table and its pager, the deployment footer
    readonly main: Locator;
    readonly heading: Locator;
    readonly addButton: Locator;
    readonly updateButton: Locator;
    readonly removeButton: Locator;
    readonly columnHeaders: Locator;
    readonly pagerSummary: Locator;
    /** The footer that says platform trust comes from the deployment configuration. */
    readonly deploymentNote: Locator;

    // Add dialog: the candidate picker, the confirm button and the result box
    readonly addDialog: Locator;
    readonly candidateSearch: Locator;
    readonly addConfirm: Locator;
    readonly addResults: Locator;

    // Update dialog: the hints next to the purposes and the confirm button
    readonly updateDialog: Locator;
    readonly platformDeploymentHint: Locator;
    readonly useRemoveHint: Locator;
    readonly updateConfirm: Locator;

    // Remove dialog
    readonly removeDialog: Locator;
    readonly removeConfirm: Locator;

    constructor(readonly page: Page) {
        this.main = page.locator('main');
        this.heading = this.main.getByText('Trusted Certificates', { exact: true }).first();
        this.addButton = this.main.getByTestId('trusted-certificates-add-button');
        this.updateButton = this.main.getByTestId('trusted-certificates-update-button');
        this.removeButton = this.main.getByTestId('trusted-certificates-remove-button');
        this.columnHeaders = this.main.locator('thead th');
        this.pagerSummary = this.main.getByText(/^Showing \d+ to \d+ items of \d+$/);
        this.deploymentNote = this.main.getByText(/^Platform trust comes from the deployment configuration and cannot be changed here\./);

        this.addDialog = page.getByTestId('trusted-certificates-add-dialog');
        this.candidateSearch = this.addDialog.getByTestId('trusted-certificates-candidate-search');
        this.addConfirm = this.addDialog.getByRole('button', { name: /^Add \d+ certificates?$/ });
        this.addResults = this.addDialog.getByTestId('trusted-certificates-add-results');

        this.updateDialog = page.getByTestId('trusted-certificates-update-dialog');
        this.platformDeploymentHint = this.updateDialog.getByTestId('trusted-certificates-purpose-platform-deployment-hint');
        this.useRemoveHint = this.updateDialog.getByTestId('trusted-certificates-update-use-remove');
        this.updateConfirm = this.updateDialog.getByRole('button', { name: /^Update \d+ certificates?$/ });

        this.removeDialog = page.getByTestId('trusted-certificates-remove-dialog');
        this.removeConfirm = this.removeDialog.getByRole('button', { name: 'Remove', exact: true });
    }

    /** Opens the section by its route; a sign-in redirect still running can take the page back to the dashboard, so it navigates again until the section shows. */
    async open(): Promise<void> {
        await expect(async () => {
            await this.page.goto('/administrator/#/trustedcertificates');
            await expect(this.heading).toBeVisible({ timeout: 10_000 });
        }, 'the section opens').toPass({ timeout: 60_000 });
    }

    cell(kind: 'subject' | 'serial' | 'expiry' | 'purpose-deployment', rowUuid: string): Locator {
        return this.main.getByTestId(`trusted-certificates-${kind}-${rowUuid}`);
    }

    /** The column titles in lower case: the table shows them upper-cased by CSS, and the rendered text is what Playwright reads. */
    async columnTitles(): Promise<string[]> {
        return (await this.columnHeaders.allInnerTexts()).map((title) => title.trim().toLowerCase());
    }

    /** One filter on a property of the trusted certificates (`Subject DN`, `Purpose`, ...) through the list's filter widget. */
    async addFilter(labels: PlatformLabels, field: string, condition: string, value: string): Promise<void> {
        await chooseOption(this.page, selectById(this.page, this.main, 'group'), labels.source('property'));
        await chooseOption(this.page, selectById(this.page, this.main, 'field'), field);
        await chooseOption(this.page, selectById(this.page, this.main, 'conditions'), labels.condition(condition));
        await fillFilterText(this.main.getByTestId('text-input-valueSelect'), value);
        const apply = this.main.locator('#addFilter');
        await expect(apply).toBeEnabled();
        await apply.click();
    }

    async filterBySubject(labels: PlatformLabels, prefix: string): Promise<void> {
        await this.addFilter(labels, 'Subject DN', 'CONTAINS', prefix);
    }

    /** The trust row uuids the table shows, in order. */
    async rowUuids(): Promise<string[]> {
        return this.main.locator('tbody tr[data-id]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-id') ?? ''));
    }

    async select(rowUuid: string): Promise<void> {
        const box = this.main.locator(`[id="${rowUuid}__checkbox__"]`);
        await box.check();
        await expect(box).toBeChecked();
    }

    async openAdd(): Promise<void> {
        await this.addButton.click();
        await expect(this.addDialog, 'the Add dialog').toBeVisible();
    }

    tab(name: 'From inventory' | 'Upload file'): Locator {
        return this.addDialog.getByRole('tab', { name, exact: true });
    }

    candidate(certificateUuid: string): Locator {
        return this.addDialog.getByTestId(`trusted-certificates-candidate-${certificateUuid}`);
    }

    /** The search box is readonly until it has focus (against browser autofill): `fillText` clicks it first. */
    async searchCandidates(text: string): Promise<void> {
        await fillText(this.candidateSearch, text);
        await expect(this.candidateSearch).toHaveValue(text);
    }

    /** The candidate checkboxes the picker shows, by certificate uuid. */
    async candidateUuids(): Promise<string[]> {
        const ids = await this.addDialog.locator('[data-testid^="trusted-certificates-candidate-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid') ?? ''));
        return ids.map((id) => id.replace('trusted-certificates-candidate-', '')).filter((id) => /^[0-9a-f-]{36}$/.test(id));
    }

    /** The result item of one refused certificate in the result box: `<subject>: <reason>`. */
    addResult(certificateUuid: string): Locator {
        return this.addResults.getByTestId(`trusted-certificates-add-result-${certificateUuid}`);
    }

    async uploadAndAdd(fileName: string, content: Buffer | string): Promise<void> {
        await this.tab('Upload file').click();
        await this.addDialog.locator('input[type="file"]').setInputFiles({ name: fileName, mimeType: 'application/x-pem-file', buffer: Buffer.from(content) });
        await this.addDialog.getByRole('button', { name: 'Upload and add', exact: true }).click();
    }

    async openUpdate(): Promise<void> {
        await this.updateButton.click();
        await expect(this.updateDialog, 'the Update dialog').toBeVisible();
    }

    /** A purpose checkbox of the Update dialog. */
    purpose(purpose: 'validation' | 'platform'): Locator {
        return this.updateDialog.getByTestId(`trusted-certificates-purpose-${purpose}`);
    }

    async openRemove(): Promise<void> {
        await this.removeButton.click();
        await expect(this.removeDialog, 'the Remove dialog').toBeVisible();
    }
}
