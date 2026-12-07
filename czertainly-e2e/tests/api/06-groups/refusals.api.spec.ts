/**
 * API-GEN-19 — Groups: name rules, duplicates, unknown and malformed uuids, and the UI-only limits the API does not enforce (ilm#428).
 */
import { expect, test } from '../../../fixtures/regressionFixtures';
import { refused422, refusedWith } from '../../../utils/regression/inventory/configProbes';
import { deleteConfigObject } from '../../../utils/regression/inventory/credentialsApi';
import { probeGroup, putGroup, readGroup } from '../../../utils/regression/inventory/groupProbes';
import { groupBody, groupCustomAttributes, createOwnGroup } from '../../../utils/regression/ownGroups';
import { rowsNamed } from '../../../utils/regression/listReads';
import { ownName } from '../../../utils/regression/ledger/runState';
import { testMeta, tags } from '../../../utils/regression/tags';
import { createdUuid } from '../../../utils/regression/ownCrud';
import { JsonObject } from '../../../utils/regression/json';

const ISSUE = 'ilm#428';

const NAME_ROWS: ReadonlyArray<readonly [row: string, value: string | null, what: string]> = [
    ['name-blank', '', 'a blank'],
    ['name-null', null, 'a null'],
    ['name-whitespace', '   ', 'a whitespace-only'],
];

test.describe('group refusals', { tag: tags.api }, () => {
    for (const [row, value, what] of NAME_ROWS) {
        test(`${what} group name is refused 422`,
            testMeta({ id: 'API-GEN-19', row, prio: 'P1', issue: ISSUE, rule: ['GroupServiceImpl.createGroup "Name must not be empty"', 'name null, empty or blank (observed for whitespace)'] }),
            async ({ api, own }) => {
                const probe = await probeGroup(api, own.spec, groupBody(value, { description: 'API-GEN-19 probe', customAttributes: await groupCustomAttributes(api) }), `${row} probe`);
                expect(refused422(probe)).toEqual(['Name must not be empty']);
            });
    }

    test('the same name again answers 409 and exactly one group has the name',
        testMeta({ id: 'API-GEN-19', row: 'duplicate', prio: 'P1', issue: ISSUE, rule: ['name lookup then 409 AlreadyExistException; not trimmed, case-sensitive', 'a duplicate name is refused; the group form in the UI refuses it too', '409 "Object of type \'Group\' identified by <name> already exists."'] }),
        async ({ api, own }) => {
            const first = await createOwnGroup(api, own.spec, 'grp-dup', { description: 'API-GEN-19 duplicate' });
            const probe = await probeGroup(api, own.spec, groupBody(first.name, { description: 'second', customAttributes: await groupCustomAttributes(api) }), 'duplicate-name probe');
            expect(refusedWith(probe, 409)).toBe(`Object of type 'Group' identified by ${first.name} already exists.`);
            expect((await rowsNamed(api, '/api/v1/groups', first.name)).map((r) => r.uuid), 'exactly one group has the name: the first one').toEqual([first.uuid]);
        });

    test('GET, PUT and DELETE of an unknown group answer 404',
        testMeta({ id: 'API-GEN-19', row: 'unknown-uuid', prio: 'P1', issue: ISSUE, rule: ['unknown uuid on GET / PUT / DELETE (NotFoundException: ExceptionHandlingAdvice)', 'GET / PUT / DELETE unknown uuid 404', '404 "Object of type \'Group\' identified by <uuid> is not found."'] }),
        async ({ api }) => {
            const unknown = api.probeUuid();
            const text = `Object of type 'Group' identified by ${unknown} is not found.`;
            expect(refusedWith(await readGroup(api, unknown), 404), 'GET').toBe(text);
            expect(refusedWith(await putGroup(api, unknown, { description: 'x', customAttributes: await groupCustomAttributes(api) }), 404), 'PUT').toBe(text);
            expect(refusedWith(await deleteConfigObject(api, 'groups', unknown), 404), 'DELETE').toBe(text);
        });

    test('GET with a malformed uuid answers 422',
        testMeta({ id: 'API-GEN-19', row: 'malformed-uuid', prio: 'P1', issue: ISSUE, rule: ['malformed uuid 422 "Invalid UUID ...": GroupControllerImpl parses the path with SecuredUUID.fromString', 'path types differ per resource: certificates 400, groups 422', '422 ["Invalid UUID <value> in the request"]'] }),
        async ({ api }) => {
            const p = await readGroup(api, 'not-a-uuid');
            expect(refused422(p)).toEqual(['Invalid UUID not-a-uuid in the request']);
        });

    test('PUT and DELETE with a malformed uuid answer 422',
        testMeta({ id: 'API-GEN-19', row: 'malformed-uuid-write', prio: 'P1', issue: ISSUE, rule: ['malformed uuid 422 "Invalid UUID ..."', 'GroupControllerImpl.editGroup / deleteGroup: SecuredUUID.fromString(uuid) is the first statement, before any lookup', '422 ["Invalid UUID <value> in the request"]'] }),
        async ({ api }) => {
            const text = ['Invalid UUID not-a-uuid in the request'];
            expect(refused422(await putGroup(api, 'not-a-uuid', { description: 'x', customAttributes: await groupCustomAttributes(api) })), 'PUT').toEqual(text);
            expect(refused422(await deleteConfigObject(api, 'groups', 'not-a-uuid')), 'DELETE').toEqual(text);
        });

    test('an over-long description, bad e-mail and trailing-space name are accepted (201)',
        testMeta({ id: 'API-GEN-19', row: 'ui-limits-not-enforced', prio: 'P3', issue: ISSUE, pin: 'ui-limits-not-enforced-by-api', rule: ['the UI limits are UI-only: description 300, e-mail pattern, name regex; the API accepts anything', 'description over 300 characters, an e-mail that is not an address, and a name differing only by a trailing space are accepted', 'a 301-character description, the e-mail "notanemail" and a trailing-space name are accepted although the UI blocks them'] }),
        async ({ api, own }) => {
            const custom = await groupCustomAttributes(api);
            const accepted = async (what: string, name: string, fields: { description?: string; email?: string }): Promise<JsonObject> => {
                const probe = await probeGroup(api, own.spec, groupBody(name, { ...fields, customAttributes: custom }), `accepted-value observation: ${what}`);
                const createdId = createdUuid(probe);
                expect(probe.status, `${what}: ${probe.text.slice(0, 300)}`).toBe(201);
                expect(createdId, `${what}: the 201 answer carries the uuid`).toBeTruthy();
                return (await readGroup(api, createdId!)).json as JsonObject;
            };

            const longDescription = 'd'.repeat(301);
            const d = await accepted('description of 301 characters', ownName('grp-long-desc'), { description: longDescription });
            expect((d.description as string).length, 'the 301 characters are stored').toBe(301);
            const e = await accepted('e-mail without an address shape', ownName('grp-bad-mail'), { email: 'notanemail' });
            expect(e.email).toBe('notanemail');
            const trailing = ownName('grp-space') + ' ';
            const t = await accepted('name with a trailing space', trailing, {});
            expect(t.name, 'the trailing space is stored (the name is not trimmed)').toBe(trailing);
        });
});
