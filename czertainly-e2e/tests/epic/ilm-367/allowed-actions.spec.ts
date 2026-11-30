/**
 * allowed-actions — Epic ilm#367: request limits and UUID formats of POST /v1/resources/{resource}/objects/allowed-actions (S7), what it reveals about other objects (S8) and which actions it reports (S9).
 * WHY: the endpoint takes a list of UUIDs from the client; its limits and its refusals must be exact.
 * HOW: the administrator asks about a certificate the test uploaded; the answers' status and messages are compared with the contract.
 */

import { randomUUID } from 'node:crypto';
import { test, expect, request as playwrightRequest, APIRequestContext } from '@playwright/test';
import { loadEnv, TestEnv } from '../../../utils/env';
import { uniqueName } from '../../../utils/names';
import { Cleanup, adminApi } from '../../../utils/epicOwnership';
import { readSmokeState } from '../../../utils/smokeState';
import { Persona, actionsByObject, allowedActions, createSecret, createVaultProfile, newKeyMaterial, uploadCertificate } from '../../../utils/epicVisibility';

const REGRESSION = ['@epic-367', '@regression'];

let env: TestEnv;
let grant: APIRequestContext;
let admin: APIRequestContext;
const cleanup = new Cleanup();
const run = uniqueName('e367').toLowerCase();
let certificateUuid: string;
let persona: Persona;

test.beforeAll(async () => {
    test.setTimeout(120_000);
    env = loadEnv();
    grant = await playwrightRequest.newContext({ ignoreHTTPSErrors: true });
    admin = adminApi(grant, env);
    persona = await Persona.open(admin, grant, env);
    certificateUuid = (await uploadCertificate(admin, cleanup, newKeyMaterial(), `${run}-s7.example.com`)).uuid;
});

test.afterAll(async () => {
    test.setTimeout(300_000);
    try {
        try {
            await persona?.restore();
        } finally {
            await cleanup.run(admin);
        }
    } finally {
        try {
            await persona?.dispose();
        } finally {
            await admin?.dispose();
            await grant?.dispose();
        }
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
    });
});

test.describe('allowed-actions answers', () => {
    test('S8: the endpoint cannot be used to find objects', { tag: REGRESSION }, async () => {
        const state = readSmokeState();
        if (!state) throw new Error('The RA profile of the global setup is missing (.smoke-state.json)');
        const keys = newKeyMaterial();
        const hidden = await uploadCertificate(admin, cleanup, keys, `${run}-s8-hidden.example.com`);
        const visible = await uploadCertificate(admin, cleanup, keys, `${run}-s8-visible.example.com`, { ownerUuid: persona.userUuid });
        const vault = await createVaultProfile(admin, cleanup, `${run}-s8-vp`);
        const secret = await createSecret(admin, cleanup, vault, `${run}-s8-own`, { ownerUuid: persona.userUuid });
        await persona.becomeRoleless();

        const answer = await allowedActions(persona.api, 'certificates', [hidden.uuid, randomUUID(), state.raProfileUuid, secret.uuid, visible.uuid, visible.uuid]);
        expect(answer.status, 'the answer').toBe(200);
        expect(Object.keys(actionsByObject(answer)), 'only the visible certificate, once: the hidden one, the random uuid, the RA profile and the secret are left out').toEqual([visible.uuid]);
        const items = ((answer.json as { items: unknown[] }).items);
        expect(items, 'the visible certificate appears once').toHaveLength(1);
    });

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
            expect(reported, `${resource}: no create`).not.toContain('create');
            expect(reported, `${resource}: no list`).not.toContain('list');
        }
    });
});
