/**
 * permissionTooltip — a control disabled for a missing permission names it in a tooltip; an enabled one shows its own title only.
 */
import { expect, Locator } from '@playwright/test';

const NEEDS_PERMISSION = /you need the .+ permission/i;
/** The tooltip stays on the page after the mouse left, so the control's own is the one its trigger (the button or its wrapper) points to while open. */
async function describedText(control: Locator, wrapper: Locator): Promise<string> {
    for (const trigger of [control, wrapper]) {
        const id = await trigger.getAttribute('aria-describedby');
        if (id) return (await trigger.page().locator(`[id="${id}"]`).first().textContent()) ?? '';
    }
    return '';
}

/** The tooltip the control points to names the missing permission (opened by hover or by focus). */
export async function expectNamesMissingPermission(control: Locator, label: string): Promise<void> {
    await expect.poll(() => describedText(control, control.locator('xpath=..')), { message: `${label} names the missing permission in its own tooltip` }).toMatch(NEEDS_PERMISSION);
}

/** The wrapper gets the hover: a disabled button gets none itself. */
export async function expectDisabledWithPermissionTooltip(control: Locator, label: string): Promise<void> {
    await expect(control, `${label} is disabled`).toBeDisabled();
    await control.locator('xpath=..').hover();
    await expectNamesMissingPermission(control, label);
}

/** The control's own title must have rendered before "no permission tooltip" means anything. */
export async function expectEnabledWithoutPermissionTooltip(control: Locator, label: string): Promise<void> {
    await expect(control, `${label} is enabled`).toBeEnabled();
    const wrapper = control.locator('xpath=..');
    await wrapper.hover();
    await expect.poll(() => describedText(control, wrapper), { message: `${label} shows its own title on hover` }).not.toBe('');
    expect(await describedText(control, wrapper), `${label} shows no permission tooltip`).not.toMatch(NEEDS_PERMISSION);
}
