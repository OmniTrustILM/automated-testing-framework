/**
 * epicVisibilityAccount — unit tests of restrictedCredentials() in utils/epicVisibility.ts: the ilm#367 personas use their own account
 * (EPIC_USER_P_*), never one another suite relies on (the nightly's REG_RESTRICTED_*, the Epic accounts U, V, R, the smoke user).
 */
import { expect, test } from '@playwright/test';
import { restrictedCredentials } from '../../utils/epicVisibility';

const OTHERS = {
    REG_RESTRICTED_USERNAME: 'reg-user', REG_RESTRICTED_PASSWORD: 'q', EPIC_USER_U_USERNAME: 'u-user', EPIC_USER_V_USERNAME: 'v-user',
    EPIC_USER_R_USERNAME: 'r-user', EPIC_USER_R_PASSWORD: 'r', SMOKE_USERNAME: 'admin-user',
};

test.describe('restrictedCredentials', () => {
    test('reads the persona account', () => {
        expect(restrictedCredentials({ ...OTHERS, EPIC_USER_P_USERNAME: ' p-user ', EPIC_USER_P_PASSWORD: 'p' })).toEqual({ username: 'p-user', password: 'p' });
    });

    test('names what is missing and never falls back to another account', () => {
        expect(() => restrictedCredentials(OTHERS)).toThrow('EPIC_USER_P_USERNAME and EPIC_USER_P_PASSWORD are required');
        expect(() => restrictedCredentials({ ...OTHERS, EPIC_USER_P_USERNAME: 'p-user' })).toThrow('EPIC_USER_P_PASSWORD is required');
    });

    for (const [name, value] of Object.entries(OTHERS).filter(([k]) => k.endsWith('_USERNAME'))) {
        test(`refuses an account that is also ${name}`, () => {
            expect(() => restrictedCredentials({ ...OTHERS, EPIC_USER_P_USERNAME: value.toUpperCase(), EPIC_USER_P_PASSWORD: 'p' }))
                .toThrow(`EPIC_USER_P_USERNAME is also ${name}`);
        });
    }
});
