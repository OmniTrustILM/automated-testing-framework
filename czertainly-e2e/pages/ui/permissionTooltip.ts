/**
 * permissionTooltip — a control disabled for a missing permission names it in a tooltip; an enabled one shows its own title only.
 */
import { expect, Locator, Page } from '@playwright/test';

/** The tooltips after a hover on the control's wrapper (the disabled button gets no hover itself), taken once no permission tooltip is left from an earlier hover. */
async function hoverFresh(page: Page, control: Locator): Promise<Locator> {
    await page.locator('main').hover({ position: { x: 2, y: 2 } });
    await expect(page.getByRole('tooltip').filter({ hasText: /permission/i }), 'no permission tooltip is left from an earlier hover').toHaveCount(0);
    await control.locator('xpath=..').hover();
    return page.getByRole('tooltip');
}

export async function expectDisabledWithPermissionTooltip(page: Page, control: Locator, label: string): Promise<void> {
    await expect(control, `${label} is disabled`).toBeDisabled();
    await expect(await hoverFresh(page, control), `${label} names the missing permission`).toContainText(/permission/i);
}

export async function expectEnabledWithoutPermissionTooltip(page: Page, control: Locator, label: string): Promise<void> {
    await expect(control, `${label} is enabled`).toBeEnabled();
    const tooltip = await hoverFresh(page, control);
    // the control's own title must have rendered before "no permission tooltip" means anything
    await expect(tooltip.first(), `${label} shows its title on hover`).toBeVisible();
    await expect(tooltip.filter({ hasText: /permission/i }), `${label} shows no permission tooltip`).toHaveCount(0);
}
