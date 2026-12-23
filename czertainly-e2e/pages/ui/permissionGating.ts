/**
 * permissionGating — what the permission tests look for on any page: the controls that change an object, and the refusal text.
 */
import { Locator, Page } from '@playwright/test';

/** Test ids of the controls that change an object; deleting comes last, because the page goes with the object. */
export const CHANGING_CONTROL_IDS = ['edit', 'pencil', 'archive', 'retweet', 'rekey', 'gavel', 'check', 'times', 'disable', 'enable', 'user-cog', 'lock', 'trash', 'delete'].map((id) => `${id}-button`);

export function changingControl(page: Page, testId: string): Locator {
    return page.locator('main').getByTestId(testId).first();
}

export function accessDenied(page: Page): Locator {
    return page.getByText(/access denied/i);
}
