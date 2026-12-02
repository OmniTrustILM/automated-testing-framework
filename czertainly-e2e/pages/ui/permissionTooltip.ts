/**
 * permissionTooltip — a control disabled for a missing permission names it in a tooltip; an enabled one shows its own title only.
 */
import { expect, Locator, Page } from '@playwright/test';

const NEEDS_PERMISSION = /you need the .+ permissionzz/i;
/** The tooltip stays on the page after the mouse left, so the control's own is the one its trigger (the button or its wrapper) points to while open. */
async function describedText(control: Locator, wrapper: Locator): Promise<string> {
    for (const trigger of [control, wrapper]) {
        const id = await trigger.getAttribute('aria-describedby');
        if (id) return (await trigger.page().locator(`[id="${id}"]`).first().textContent()) ?? '';
    }
    return '';
}

/** The wrapper gets the hover: a disabled button gets none itself. */
export async function expectDisabledWithPermissionTooltip(page: Page, control: Locator, label: string): Promise<void> {
    await expect(control, `${label} is disabled`).toBeDisabled();
    const wrapper = control.locator('xpath=..');
    await wrapper.hover();
    await expect.poll(() => describedText(control, wrapper), { message: `${label} names the missing permission in its own tooltip` }).toMatch(NEEDS_PERMISSION);
}

export async function expectEnabledWithoutPermissionTooltip(page: Page, control: Locator, label: string): Promise<void> {
    await expect(control, `${label} is enabled`).toBeEnabled();
    await control.locator('xpath=..').hover();
    // the control's own title must have rendered before "no permission tooltip" means anything
    await expect(page.getByRole('tooltip').first(), `${label} shows its title on hover`).toBeVisible();
    await expect(page.getByRole('tooltip').filter({ hasText: NEEDS_PERMISSION }), `${label} shows no permission tooltip`).toHaveCount(0);
}
