/**
 * epicVisibilityAccount — unit tests of restrictedCredentials() in utils/epicVisibility.ts: the ilm#367 personas use the Epic's own
 * restricted account, never the nightly regression's REG_RESTRICTED_* one (its every sign-in recreated the nightly's ILM user, 2026-12-01).
 */
import { expect, test } from '@playwright/test';
import { restrictedCredentials } from '../../utils/epicVisibility';

test.describe('restrictedCredentials', () => {
    test('reads the Epic account', () => {
        const env = { EPIC_USER_R_USERNAME: ' epic-r ', EPIC_USER_R_PASSWORD: 'p', REG_RESTRICTED_USERNAME: 'reg-user', REG_RESTRICTED_PASSWORD: 'q' };
        expect(restrictedCredentials(env)).toEqual({ username: 'epic-r', password: 'p' });
    });

    test('names what is missing and never falls back to the regression account', () => {
        const regOnly = { REG_RESTRICTED_USERNAME: 'reg-user', REG_RESTRICTED_PASSWORD: 'q' };
        expect(() => restrictedCredentials(regOnly)).toThrow('EPIC_USER_R_USERNAME and EPIC_USER_R_PASSWORD are required');
        expect(() => restrictedCredentials({ EPIC_USER_R_USERNAME: 'epic-r' })).toThrow('EPIC_USER_R_PASSWORD is required');
    });

    test('refuses the regression account under the Epic name', () => {
        const same = { EPIC_USER_R_USERNAME: 'Reg-User', EPIC_USER_R_PASSWORD: 'p', REG_RESTRICTED_USERNAME: 'reg-user' };
        expect(() => restrictedCredentials(same)).toThrow("is the nightly regression's REG_RESTRICTED_USERNAME");
    });
});
