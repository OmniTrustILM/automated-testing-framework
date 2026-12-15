/**
 * TrustedCertificatesPage — Settings > Trusted Certificates (fe-administrator, Epic ilm#363): the list, its filter and pager, the Add, Update and
 * Remove dialogs, and the "Trusted for" row of a certificate's detail. Rows and their cells are found by the trust row uuid, as the page renders them.
 */
import { expect, Locator, Page } from '@playwright/test';
import { fillFilterText } from './ui/filter';
import { chooseOption, selectById } from './ui/select';
import { PlatformLabels } from '../utils/regression/inventory/fieldLabels';

const ADD_CONFIRM = /^Add \d+ certificates?$/;
const UPDATE_CONFIRM = /^Update \d+ certificates?$/;

export class TrustedCertificatesPage {
    readonly main: Locator;
    readonly addButton: Locator;
    readonly updateButton: Locator;
    readonly removeButton: Locator;
    readonly addDialog: Locator;
    readonly updateDialog: Locator;
    readonly removeDialog: Locator;
    readonly results: Locator;
    readonly pagerSummary: Locator;

    constructor(readonly page: Page) {
        this.main = page.locator('main');
        this.addButton = this.main.getByTestId('trusted-certificates-add-button');
        this.updateButton = this.main.getByTestId('trusted-certificates-update-button');
        this.removeButton = this.main.getByTestId('trusted-certificates-remove-button');
        this.addDialog = page.getByTestId('trusted-certificates-add-dialog');
        this.updateDialog = page.getByTestId('trusted-certificates-update-dialog');
        this.removeDialog = page.getByTestId('trusted-certificates-remove-dialog');
        this.results = this.main.getByTestId('trusted-certificates-results');
        this.pagerSummary = this.main.getByText(/^Showing \d+ to \d+ items of \d+$/);
    }

    /** Opens the section by its route (`?add=<certificateUuid>` opens the Add dialog for that certificate). */
    async open(query = ''): Promise<void> {
        await this.page.goto(`/administrator/#/trustedcertificates${query}`);
        await expect(this.main.getByText('Trusted Certificates', { exact: true }).first(), 'the section opens').toBeVisible();
    }

    row(rowUuid: string): Locator {
        return this.main.locator(`tr[data-id="${rowUuid}"]`);
    }

    rowCheckbox(rowUuid: string): Locator {
        return this.main.locator(`[id="${rowUuid}__checkbox__"]`);
    }

    cell(kind: 'subject' | 'issuer' | 'serial' | 'status' | 'archived' | 'expiry' | 'purpose-deployment', rowUuid: string): Locator {
        return this.main.getByTestId(`trusted-certificates-${kind}-${rowUuid}`);
    }

    /** The footer that says platform trust comes from the deployment configuration. */
    get deploymentNote(): Locator {
        return this.main.getByText(/^Platform trust comes from the deployment configuration and cannot be changed here\./);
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
        const box = this.rowCheckbox(rowUuid);
        await box.check();
        await expect(box).toBeChecked();
    }

    // ------------------------------------------------------------------------------------------------ Add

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

    async searchCandidates(text: string): Promise<void> {
        const search = this.addDialog.getByTestId('trusted-certificates-candidate-search');
        await search.fill(text);
        await expect(search).toHaveValue(text);
    }

    /** The candidate checkboxes the picker shows, by certificate uuid. */
    async candidateUuids(): Promise<string[]> {
        const ids = await this.addDialog.locator('[data-testid^="trusted-certificates-candidate-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid') ?? ''));
        return ids.map((id) => id.replace('trusted-certificates-candidate-', '')).filter((id) => /^[0-9a-f-]{36}$/.test(id));
    }

    async confirmAdd(): Promise<void> {
        await this.addDialog.getByRole('button', { name: ADD_CONFIRM }).click();
    }

    get addResults(): Locator {
        return this.addDialog.getByTestId('trusted-certificates-add-results');
    }

    async uploadAndAdd(fileName: string, content: Buffer | string): Promise<void> {
        await this.tab('Upload file').click();
        await this.addDialog.locator('input[type="file"]').setInputFiles({ name: fileName, mimeType: 'application/x-pem-file', buffer: Buffer.from(content) });
        await this.addDialog.getByRole('button', { name: 'Upload and add', exact: true }).click();
    }

    // ------------------------------------------------------------------------------------------------ Update and Remove

    async openUpdate(): Promise<void> {
        await this.updateButton.click();
        await expect(this.updateDialog, 'the Update dialog').toBeVisible();
    }

    purpose(dialog: Locator, purpose: 'validation' | 'platform'): Locator {
        return dialog.getByTestId(`trusted-certificates-purpose-${purpose}`);
    }

    get updateConfirm(): Locator {
        return this.updateDialog.getByRole('button', { name: UPDATE_CONFIRM });
    }

    async openRemove(): Promise<void> {
        await this.removeButton.click();
        await expect(this.removeDialog, 'the Remove dialog').toBeVisible();
    }

    get removeConfirm(): Locator {
        return this.removeDialog.getByRole('button', { name: 'Remove', exact: true });
    }
}

/** The "Trusted for" row of the certificate detail's properties. */
export function trustRow(page: Page): Locator {
    return page.locator('main').getByTestId('trusted-certificates-trust-row');
}
