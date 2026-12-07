/**
 * API-GEN-19 — Groups: PUT semantics, delete, bulk delete, members and list against detail (ilm#428).
 * An edit replaces custom attributes wholesale (core#1124).
 */
import { expect, test } from '../../../fixtures/regressionFixtures';
import { deleteOwnAndProveGone, expectGoneWith404, refusedWith } from '../../../utils/regression/inventory/configProbes';
import { bulkDeleteObjects, findRowByUuid, valuesOf } from '../../../utils/regression/inventory/credentialsApi';
import { certificateDetail, putGroup, readGroup } from '../../../utils/regression/inventory/groupProbes';
import { customAttributeRequest, createOwnCustomAttribute } from '../../../utils/regression/customAttributes';
import { groupUuidsOf, setCertificateGroups, groupCustomAttributes, createOwnGroup } from '../../../utils/regression/ownGroups';
import { uploadOwnSelfSigned } from '../../../utils/regression/ownCertificates';
import { rowsNamed } from '../../../utils/regression/listReads';
import { runName, ownName } from '../../../utils/regression/ledger/runState';
import { testMeta, tags } from '../../../utils/regression/tags';
import { readAnswer } from '../../../utils/regression/inventory/searchApi';
import { JsonObject } from '../../../utils/regression/json';
import { API_OWN_OBJECTS_TEST_MS } from '../../../utils/regression/timeouts';

const ISSUE = 'ilm#428';

test.describe('groups', { tag: tags.api }, () => {
    test('PUT ignores the body name and overwrites description, e-mail, attributes',
        testMeta({ id: 'API-GEN-19', row: 'put-overwrite', prio: 'P1', issue: ISSUE, rule: ['editGroup: the body name is ignored; description and email are overwritten; custom attributes are replaced wholesale', 'PUT own group: 200, name unchanged', 'overwrites description, e-mail and custom attribute content'] }),
        async ({ api, own }) => {
            const attribute = await createOwnCustomAttribute(api, own.spec, 'grp-attr', { resources: ['groups'], description: 'own, not required (API-GEN-19)', note: 'own custom attribute on groups, not required' });
            const group = await createOwnGroup(api, own.spec, 'grp-put', { description: 'description one', email: `${runName('one')}@example.test`, customAttributes: [customAttributeRequest(attribute, 'v1')] });
            const otherName = ownName('grp-ignored');
            const email = `${runName('two')}@example.test`;

            const put = await putGroup(api, group.uuid, { name: otherName, description: 'description two', email, customAttributes: await groupCustomAttributes(api, [customAttributeRequest(attribute, 'v2')]) });
            expect(put.status, put.text.slice(0, 300)).toBe(200);
            const detail = (await readGroup(api, group.uuid)).json as JsonObject;
            expect(detail.name, 'the body name is ignored').toBe(group.name);
            expect(detail.description).toBe('description two');
            expect(detail.email).toBe(email);
            expect(valuesOf(detail, 'customAttributes', attribute.name), 'the custom attribute is overwritten').toEqual(['v2']);
            expect(await rowsNamed(api, '/api/v1/groups', otherName), 'no group carries the ignored name').toEqual([]);
        });

    test('PUT without e-mail and attributes clears both',
        testMeta({ id: 'API-GEN-19', row: 'put-omitted', prio: 'P1', issue: ISSUE, rule: ['null or omitted e-mail clears it; any custom attribute not sent loses its content: AttributeEngine, PR core#1124', 'PUT omitting customAttributes', 'clears the e-mail and the omitted custom attribute loses its content'] }),
        async ({ api, own }) => {
            const attribute = await createOwnCustomAttribute(api, own.spec, 'grp-attr', { resources: ['groups'], description: 'own, not required (API-GEN-19)', note: 'own custom attribute on groups, not required' });
            const group = await createOwnGroup(api, own.spec, 'grp-omit', { description: 'description one', email: `${runName('one')}@example.test`, customAttributes: [customAttributeRequest(attribute, 'v1')] });
            const before = (await readGroup(api, group.uuid)).json as JsonObject;
            expect(valuesOf(before, 'customAttributes', attribute.name), 'precondition: the attribute holds its value').toEqual(['v1']);

            const put = await putGroup(api, group.uuid, { description: 'description three', customAttributes: await groupCustomAttributes(api) });
            expect(put.status, put.text.slice(0, 300)).toBe(200);
            const detail = (await readGroup(api, group.uuid)).json as JsonObject;
            expect(detail.description).toBe('description three');
            expect(detail.email ?? null, 'the omitted e-mail is cleared').toBeNull();
            expect(valuesOf(detail, 'customAttributes', attribute.name), 'the omitted custom attribute lost its content').toEqual([]);
        });

    test('deleting an own group answers 204, the group is gone, certificates lose it',
        testMeta({ id: 'API-GEN-19', row: 'delete-own', prio: 'P1', issue: ISSUE, rule: ['delete never refused for being in use: removes every group association; certificates stay without that group', 'DELETE of a group in use by certificates', 'the certificate that had the group shows no group'] }),
        async ({ api, own }) => {
            test.setTimeout(API_OWN_OBJECTS_TEST_MS);
            const certificate = await uploadOwnSelfSigned(api, own.spec);
            const group = await createOwnGroup(api, own.spec, 'grp-del', { description: 'API-GEN-19 delete' });
            await setCertificateGroups(api, certificate.uuid, [group.uuid]);
            expect(groupUuidsOf(await certificateDetail(api, certificate.uuid)), 'precondition: the certificate is in the group').toEqual([group.uuid]);

            await deleteOwnAndProveGone(api, 'groups', group, 'Group', own.spec);
            expect(groupUuidsOf(await certificateDetail(api, certificate.uuid)), 'the certificate shows no group any more').toEqual([]);
            expect(await findRowByUuid(api, '/api/v1/groups', group.uuid), 'the group is not listed any more').toBeUndefined();
        });

    test('bulk delete [own, unknown] answers 204 and removes the own group',
        testMeta({ id: 'API-GEN-19', row: 'bulk-delete', prio: 'P1', issue: ISSUE, rule: ['bulk DELETE /v1/groups skips unknown uuids: GroupServiceImpl.bulkDeleteGroup', 'the unknown one is skipped'] }),
        async ({ api, own }) => {
            const group = await createOwnGroup(api, own.spec, 'grp-bulk', { description: 'API-GEN-19 bulk' });
            const bulk = await bulkDeleteObjects(api, 'groups', [group.uuid, api.probeUuid()]);
            expect(bulk.status, bulk.text.slice(0, 300)).toBe(204);
            expect(bulk.text, 'a 204 has no body').toBe('');
            await expectGoneWith404(api, 'groups', group.uuid, 'Group');
            own.deleted('groups', group, 'bulk delete under test: 204, then 404 on read-back');
        });

    test('GET /v1/groups/{uuid}/users of an own group answers 200 []',
        testMeta({ id: 'API-GEN-19', row: 'users', prio: 'P1', issue: ISSUE, rule: ['GET /v1/groups/{uuid}/users: members of the group; core#2210, interfaces#950', 'GroupServiceImpl.getGroupUsers (a new group has no member)', 'an unknown group: 404'] }),
        async ({ api, own }) => {
            const group = await createOwnGroup(api, own.spec, 'grp-users', { description: 'API-GEN-19 members' });
            const members = await readAnswer(api, `/api/v1/groups/${group.uuid}/users`);
            expect(members.status, members.text.slice(0, 300)).toBe(200);
            expect(members.json, 'a group nobody joined has no member').toEqual([]);
            const unknown = api.probeUuid();
            expect(refusedWith(await readAnswer(api, `/api/v1/groups/${unknown}/users`), 404)).toBe(`Object of type 'Group' identified by ${unknown} is not found.`);
        });

    test('list items have null customAttributes, the detail has the array',
        testMeta({ id: 'API-GEN-19', row: 'list-detail', prio: 'P1', issue: ISSUE, rule: 'list items come from Group::mapToDto: customAttributes null; the detail adds the custom attributes array: GroupServiceImpl' }),
        async ({ api, own }) => {
            const group = await createOwnGroup(api, own.spec, 'grp-shape', { description: 'API-GEN-19 list vs detail' });
            const row = await findRowByUuid(api, '/api/v1/groups', group.uuid);
            expect(row, 'the own group is listed').toBeTruthy();
            expect(row!.customAttributes ?? null, 'a list item has no customAttributes').toBeNull();
            const detail = (await readGroup(api, group.uuid)).json as JsonObject;
            expect(Array.isArray(detail.customAttributes), 'the detail carries the customAttributes array').toBe(true);
        });

});
