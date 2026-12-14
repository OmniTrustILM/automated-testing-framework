/**
 * REG-COMP-03 — the compliance status of an own certificate follows its profile's rules: nok wins over ok (ilm#436, ilm#70).
 * Re-adding the same rule replaces it, so a second own profile holds the other value.
 */
import { expect, test } from '../../../fixtures/regressionFixtures';
import { associateOwnComplianceProfile, checkOwnCertificateCompliance, createOwnComplianceProfile, expectedOverallStatus, keyLengthAttributes, overallComplianceStatus, patchOwnComplianceRule, x509KeyLengthRule } from '../../../utils/regression/platform/complianceProfiles';
import { getCertificate } from '../../../utils/regression/apiReads';
import { testMeta, tags } from '../../../utils/regression/tags';
import { LIFECYCLE_MS } from '../../../utils/regression/timeouts';
import { cloneRunRaProfile, type RunRaProfile } from '../../../utils/regression/ownRaProfiles';
import { isIssueOnly } from '../../../utils/regression/ledger/ledger';

test.describe('Compliance profiles (API)', { tag: tags.regression }, () => {
    test('the compliance status of an own certificate follows its rules and nok wins',
        testMeta({ id: 'REG-COMP-03', prio: 'P2', issue: 'ilm#436', needs: 'ca', rule: ['ilm#70 (overall nok if any rule is nok, na if none applies, else ok)'] }),
        async ({ api, own, ownRaProfile: ra }, testInfo) => {
            test.setTimeout(LIFECYCLE_MS);
            const found = await x509KeyLengthRule(api);
            test.skip(!found, 'no connected x509 compliance provider with the key length rule on this tier');
            const { rule, ref: ruleRef } = found!;
            // A pre-existing issue-only run profile (REG_RA_PROFILE_NAME) cannot take the association: the test clones its own then.
            const target: RunRaProfile = isIssueOnly(ra) ? await cloneRunRaProfile(api, own.spec, 'comp') : ra;
            const raRef = { uuid: target.uuid, name: target.name, kind: 'own' } as const;

            const certificate = await test.step('Own RSA-2048 certificate on the run RA profile', async () =>
                own.certificate.issue(target, { suffix: 'comp', sans: { dns: [], ip: [] }, fillRequiredAttributes: true, note: 'compliance subject' }));
            const profile = await createOwnComplianceProfile(api, own.spec, 'comp');
            expect((await associateOwnComplianceProfile(api, profile, 'raProfiles', raRef)).status(), 'the profile is associated with the RA profile').toBeLessThan(300);

            const check = async (title: string, expected: 'ok' | 'nok' | 'na') => test.step(title, async () => {
                const result = await checkOwnCertificateCompliance(api, certificate);
                expect(overallComplianceStatus(result), JSON.stringify(result).slice(0, 300)).toBe(expected);
            });
            const add = async (condition: 'Equals', length: number) =>
                expect((await patchOwnComplianceRule(api, profile, ruleRef, keyLengthAttributes(rule, condition, length))).status(), `add the rule ${condition} ${length}`).toBeLessThan(300);
            const remove = async () => expect((await patchOwnComplianceRule(api, profile, ruleRef, [], true)).status(), 'remove the rule').toBeLessThan(300);

            // Core skips a profile without rules (not_checked, not na); the na arm needs an existing rule that does not apply and is not built here.
            await test.step('A profile without rules checks nothing → not_checked (na needs an existing rule that does not apply)', async () => {
                const result = await checkOwnCertificateCompliance(api, certificate);
                const detail = await getCertificate(api, certificate.uuid);
                const status = String(detail.complianceStatus ?? '').toLowerCase() || overallComplianceStatus(result);
                testInfo.annotations.push({ type: 'compliance-no-rules', description: `status ${status}: ${JSON.stringify(result).slice(0, 200)}` });
                expect(['not_checked', 'na'], `a rule-less profile leaves the certificate not_checked (core skips it); na also accepted: ${status}`).toContain(status);
            });
            await add('Equals', 2048);
            await check('Equals 2048 → ok', 'ok');
            await remove();
            await add('Equals', 4096);
            await check('Equals 4096 → nok', 'nok');
            // Re-adding the same rule replaces it, so one profile cannot hold ok + nok: a second own profile holds Equals 4096 while the first holds Equals 2048.
            await add('Equals', 2048);
            await check('Equals 2048 on profile 1 → ok', 'ok');
            const second = await createOwnComplianceProfile(api, own.spec, 'comp2');
            expect((await associateOwnComplianceProfile(api, second, 'raProfiles', raRef)).status(), 'the second profile is associated').toBeLessThan(300);
            expect((await patchOwnComplianceRule(api, second, ruleRef, keyLengthAttributes(rule, 'Equals', 4096))).status(), 'the second profile holds Equals 4096').toBeLessThan(300);
            await check('ok (profile 1) + nok (profile 2) together → nok', expectedOverallStatus(['ok', 'nok']));
        });
});
