/**
 * permissionTooltip — a control disabled for a missing permission names it in a tooltip; an enabled one shows its own title only.
 */
import { expect, Locator, Page } from '@playwright/test';

const NEEDS_PERMISSION = /you need the .+ permission/i;
const SAME_PLACE_X = 24;
const SAME_PLACE_Y = 100;

/** The tooltip stays on the page after the mouse left, so a tooltip counts as the control's own only when it sits at the control. */
async function sitsAt(wrapper: Locator, tooltip: Locator): Promise<boolean> {
    if (!(await tooltip.count())) return false;
    const [control, shown] = [await wrapper.boundingBox(), await tooltip.last().boundingBox()];
    if (!control || !shown) return false;
    return Math.abs(shown.x + shown.width / 2 - (control.x + control.width / 2)) < SAME_PLACE_X
        && Math.abs(shown.y + shown.height / 2 - (control.y + control.height / 2)) < SAME_PLACE_Y;
}

/** The wrapper gets the hover: a disabled button gets none itself. */
export async function expectDisabledWithPermissionTooltip(page: Page, control: Locator, label: string): Promise<void> {
    await expect(control, `${label} is disabled`).toBeDisabled();
    const wrapper = control.locator('xpath=..');
    await wrapper.hover();
    const tooltip = page.getByRole('tooltip').filter({ hasText: NEEDS_PERMISSION });
    await expect.poll(() => sitsAt(wrapper, tooltip), { message: `${label} names the missing permission in a tooltip at the control` }).toBe(true);
}

export async function expectEnabledWithoutPermissionTooltip(page: Page, control: Locator, label: string): Promise<void> {
    await expect(control, `${label} is enabled`).toBeEnabled();
    await control.locator('xpath=..').hover();
    // the control's own title must have rendered before "no permission tooltip" means anything
    await expect(page.getByRole('tooltip').first(), `${label} shows its title on hover`).toBeVisible();
    await expect(page.getByRole('tooltip').filter({ hasText: NEEDS_PERMISSION }), `${label} shows no permission tooltip`).toHaveCount(0);
}
