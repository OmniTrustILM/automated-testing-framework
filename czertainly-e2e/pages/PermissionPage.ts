/**
 * PermissionPage — the parts every page has in common (main area, controls by test id, tabs, dialog, alerts), for tests that check what a user may see and press (ilm#367).
 * WHY: those tests visit many pages and look at the same kinds of controls on each; one object keeps the locators out of the specs.
 * HOW: a method returns a Locator and never navigates; the page's own object (RaProfilePage, CertificateDetailPage, …) opens the page.
 */
import { Locator, Page } from '@playwright/test';

export class PermissionPage {
    readonly main: Locator;

    constructor(private readonly page: Page) {
        this.main = page.locator('main');
    }

    control(testId: string | RegExp): Locator {
        return this.main.getByTestId(testId);
    }

    button(name: string): Locator {
        return this.main.getByRole('button', { name });
    }

    text(text: string | RegExp): Locator {
        return this.main.getByText(text);
    }

    heading(name: string): Locator {
        return this.main.getByRole('heading', { name, level: 1 });
    }

    /** A row of the details table, by its `data-id`. */
    detailRow(id: string): Locator {
        return this.main.locator(`tr[data-id="${id}"]`);
    }

    tab(name: string): Locator {
        return this.page.getByRole('tab', { name, exact: true });
    }

    dialog(): Locator {
        return this.page.getByRole('dialog');
    }

    /** A button of the dialog (the open one, or `dialog` when the test holds it). */
    dialogButton(name: string | RegExp, exact = false, dialog: Locator = this.dialog()): Locator {
        return dialog.getByRole('button', { name, exact });
    }

    field(label: string, dialog: Locator = this.dialog()): Locator {
        return dialog.getByLabel(label);
    }

    alerts(): Locator {
        return this.page.getByRole('alert');
    }

    accessDenied(): Locator {
        return this.page.getByText(/access denied/i);
    }

    tooltip(): Locator {
        return this.page.getByRole('tooltip');
    }

    /** A table row of the page that holds `text`. */
    row(text: string): Locator {
        return this.main.locator('tr').filter({ hasText: text });
    }

    /** The checkbox in the table row that holds `name`, in `scope` (the page by default). */
    rowCheckbox(name: string, scope: Locator = this.main): Locator {
        return scope.getByRole('row').filter({ hasText: name }).getByRole('checkbox');
    }
}
