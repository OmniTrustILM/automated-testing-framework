/**
 * REG-WFL-06 — Control: an RA profile without an association fires nothing. ilm#438.
 * The absence on B is asserted only after A's positive marker on the same asynchronous pipeline.
 */
import { expect, test } from '../../../fixtures/regressionFixtures';
import { groupUuidsOf } from '../../../utils/regression/ownGroups';
import { readProfile } from '../../../utils/regression/rbac/identities';
import { getCertificateDetail, eventCertificate } from '../../../utils/regression/events/workflowFixtures';
import { associateTriggers } from '../../../utils/regression/events/eventAssociations';
import { getFirings, readObjectHistory, waitForFinishedFirings } from '../../../utils/regression/events/eventHistory';
import { EVENT } from '../../../utils/regression/events/eventVocabulary';
import { createOwnChain, setGroupsAction } from '../../../utils/regression/events/workflowObjects';
import { testMeta, tags } from '../../../utils/regression/tags';
import { SLOW_LIFECYCLE_MS, TRIGGER_EFFECT_WAIT_MS } from '../../../utils/regression/timeouts';

test.describe('RA profile without association: control', { tag: tags.regression }, () => {
    test('an issue on an RA profile without association changes nothing and fires nothing',
        testMeta({
            id: 'REG-WFL-06', prio: 'P2', issue: 'ilm#438', needs: 'ca',
            rule: [
                'object-level triggers apply to the objects of their scope only; ilm#438 step 15 (control)', 'absence needs a positive marker on the same pipeline',
                'an issue makes the requesting user the owner (core CertificateServiceImpl: "set owner of certificate to logged user"; core#1841)',
            ],
        }),
        async ({ api, own, needs }) => {
            test.setTimeout(SLOW_LIFECYCLE_MS);
            await needs.platformTriggersFree(EVENT.actionPerformed);
            const raA = await own.raProfile('wf06-a');
            const raB = await own.raProfile('wf06-b');
            const group = await own.group('wf06-group');
            const chain = await createOwnChain(api, own.spec, 'wf06', { event: EVENT.actionPerformed, executionItems: [setGroupsAction([group.uuid])] });
            const assoc = await associateTriggers(api, own.spec, { event: EVENT.actionPerformed, resource: 'raProfiles', object: raA, triggers: [chain.trigger] });
            expect(assoc.status, assoc.text.slice(0, 300)).toBeLessThan(300);

            const certB = await own.certificate.issue(raB, eventCertificate('wf06-c-b'));
            const certA = await own.certificate.issue(raA, eventCertificate('wf06-c-a'));

            await test.step('Positive marker: the associated RA profile A shows its firing and its certificate is in the group', async () => {
                const page = await waitForFinishedFirings(api, { event: EVENT.actionPerformed, scope: { resource: 'raProfiles', objectUuid: raA.uuid } }, 1);
                expect(page.items[0], 'the firing of A finished with 1 evaluated and 1 matched').toMatchObject({ status: 'finished', objectsEvaluated: 1, objectsMatched: 1 });
                // The group update is visible once the trigger's transaction commits, which can be after the firing reads finished.
                await expect(async () => expect(groupUuidsOf(await getCertificateDetail(api, certA.uuid)), 'the certificate of A is in the group').toEqual([group.uuid]))
                    .toPass({ timeout: TRIGGER_EFFECT_WAIT_MS });
            });

            await test.step('Control: B\'s certificate has no group and the issuing user as owner, B\'s scope has no firing, the certificate has no trigger row', async () => {
                const detail = await getCertificateDetail(api, certB.uuid);
                expect(groupUuidsOf(detail), 'no group').toEqual([]);
                expect(detail.ownerUuid ?? detail.owner?.uuid ?? null, 'the owner is the issuing user, as the issue set it').toBe((await readProfile(api)).uuid);
                const firings = await getFirings(api, { event: EVENT.actionPerformed, scope: { resource: 'raProfiles', objectUuid: raB.uuid } });
                expect(firings.status, 'the firings of B can be read').toBe(200);
                expect(firings.page?.totalItems, 'no firing in the scope of B').toBe(0);
                expect((await readObjectHistory(api, 'certificates', certB.uuid)).rows.filter((r) => r.trigger.uuid === chain.trigger.uuid), 'the trigger of A never evaluated B\'s certificate').toEqual([]);
            });
        });
});
