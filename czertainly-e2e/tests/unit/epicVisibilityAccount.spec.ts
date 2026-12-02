/**
 * epicVisibilityAccount — unit tests of checkPersonaAccount() in utils/epicVisibility.ts: the ilm#367 personas use their own account P,
 * never one another suite relies on (the nightly's restricted account, the Epic accounts U, V, R, the smoke user).
 */
import { expect, test } from '@playwright/test';
import { TestEnv } from '../../utils/env';
import { checkPersonaAccount } from '../../utils/epicVisibility';

const OTHERS = { REG_RESTRICTED_USERNAME: 'reg-user' };
const user = (username: string) => ({ username, password: 'x' });
const envOf = (p?: string): TestEnv => ({
    username: 'admin-user', password: 'x',
    epicUsers: { U: user('u-user'), V: user('v-user'), R: user('r-user'), ...(p ? { P: user(p) } : {}) },
} as unknown as TestEnv);

test.describe('checkPersonaAccount', () => {
    test('reads the persona account', () => {
        expect(checkPersonaAccount(envOf('p-user'), OTHERS)).toBe('p-user');
    });

    test('names what is missing and never falls back to another account', () => {
        expect(() => checkPersonaAccount(envOf(), OTHERS)).toThrow('Missing EPIC_USER_P_USERNAME');
    });

    for (const [name, value] of [['REG_RESTRICTED_USERNAME', 'reg-user'], ['EPIC_USER_U_USERNAME', 'u-user'], ['EPIC_USER_V_USERNAME', 'v-user'], ['EPIC_USER_R_USERNAME', 'r-user'], ['SMOKE_USERNAME', 'admin-user']]) {
        test(`refuses an account that is also ${name}`, () => {
            expect(() => checkPersonaAccount(envOf(value.toUpperCase()), OTHERS)).toThrow(`EPIC_USER_P_USERNAME is also ${name}`);
        });
    }
});
