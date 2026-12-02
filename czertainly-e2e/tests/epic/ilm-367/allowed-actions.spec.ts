/**
 * allowed-actions — Epic ilm#367: request limits and UUID formats of POST /v1/resources/{resource}/objects/allowed-actions and which actions it reports.
 * WHY: the endpoint takes a list of UUIDs from the client; its limits and its refusals must be exact.
 * HOW: the administrator asks about a certificate the test uploaded; the answers' status and messages are compared with the contract.
 */

import { randomUUID } from 'node:crypto';
import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, adminApi } from '../../../utils/epicOwnership';
import { readSmokeState } from '../../../utils/smokeState';
import { actionsByObject, allowedActions, createSecret, createVaultProfile, uploadCertificate } from '../../../utils/epicVisibility';
import { newKeyMaterial } from '../../../utils/regression/pkiBuilders';

const REGRESSION = ['@epic-367', '@regression'];

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
const cleanup = new Cleanup();
const run = uniqueName('e367').toLowerCase();
let certificateUuid: string;

test.beforeAll(async () => {
    test.setTimeout(120_000);
    env = loadEnv();
    grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    admin = adminApi(grant, env);
    certificateUuid = (await uploadCertificate(admin, cleanup, newKeyMaterial(), `${run}-s7.example.com`)).uuid;
});

test.afterAll(async () => {
    test.setTimeout(300_000);
    try {
        await cleanup.run(admin);
    } finally {
        await admin?.dispose();
        await grant?.dispose();
    }
});

const uuids = (n: number): string[] => Array.from({ length: n }, () => randomUUID());

test.describe('allowed-actions request', () => {
    test('S7: request limits and UUID formats', { tag: REGRESSION }, async () => {
        const accepted = [
            ['1 UUID', [certificateUuid]],
            ['1,000 UUIDs', [certificateUuid, ...uuids(999)]],
        ] as const;
        for (const [label, list] of accepted) {
            expect((await allowedActions(admin, 'certificates', list)).status, label).toBe(200);
        }

        const refused: Array<[string, unknown, string]> = [
            ['no uuids field', undefined, 'uuids must name at least one object'],
            ['an empty list', [], 'uuids must name at least one object'],
            ['[null]', [null], 'uuids must not contain null items'],
            ['1,001 UUIDs', [certificateUuid, ...uuids(1000)], 'uuids must contain at most 1000 objects'],
        ];
        for (const [label, list, message] of refused) {
            const answer = await allowedActions(admin, 'certificates', list);
            expect(answer.status, label).toBe(422);
            expect(answer.text, `${label}: the message names the problem`).toContain(message);
        }

        for (const resource of ['settings', 'no-such-resource']) {
            expect((await allowedActions(admin, resource, [certificateUuid])).status, `resource ${resource}`).toBe(422);
        }

        expect((await allowedActions(admin, 'certificates', ['not-a-uuid'])).status, 'not-a-uuid').toBe(400);
        expect((await allowedActions(admin, 'certificates', [`urn:uuid:${certificateUuid}`])).status, 'the URN form').toBe(400);

        const upper = await allowedActions(admin, 'certificates', [certificateUuid.toUpperCase()]);
        expect(upper.status, 'the upper-case UUID').toBe(200);
        expect(Object.keys(actionsByObject(upper)), 'the item once, its uuid in lower case').toEqual([certificateUuid.toLowerCase()]);
        expect((upper.json as { items: unknown[] }).items, 'the item appears once').toHaveLength(1);
    });
});

test.describe('allowed-actions answers', () => {
    test('S9: resource-wide actions are not reported', { tag: REGRESSION }, async () => {
        const state = readSmokeState();
        if (!state) throw new Error('The RA profile of the global setup is missing (.smoke-state.json)');
        const vault = await createVaultProfile(admin, cleanup, `${run}-s9-vp`);
        const secret = await createSecret(admin, cleanup, vault, `${run}-s9-secret`);
        const asked: Array<[string, string]> = [['certificates', certificateUuid], ['raProfiles', state.raProfileUuid], ['secrets', secret.uuid]];
        for (const [resource, uuid] of asked) {
            const answer = await allowedActions(admin, resource, [uuid]);
            expect(answer.status, `${resource}: the answer`).toBe(200);
            const reported = actionsByObject(answer)[uuid];
            expect(reported, `${resource}: the object is reported to the administrator`).toBeDefined();
            expect(reported.length, `${resource}: the administrator is offered some actions`).toBeGreaterThan(0);
            expect(reported, `${resource}: no create`).not.toContain('create');
            expect(reported, `${resource}: no list`).not.toContain('list');
        }
    });
});
