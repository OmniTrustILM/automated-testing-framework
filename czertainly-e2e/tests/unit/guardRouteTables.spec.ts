/**
 * A failure after `npm run routes:generate` means Core moved a route that a table of guard/routes.ts still names: re-judge that entry against Core.
 */
import { expect, test } from '@playwright/test';
import { API_WORDS, CORE_ROUTES } from '../../utils/regression/guard/coreRoutes.generated';
import {
    BULK_ROUTES, LIST_BODY_TYPES, MALFORMED_UUID_PROBES, NO_HANDLER_PROBES, RESOURCE_TYPES, ROUTE_FIELD_WAIVERS, ROUTE_PATH_WAIVERS,
    SIDE_EFFECT_GETS, TARGET_TYPES,
} from '../../utils/regression/guard/routes';

const coreRoute = (method: string, path: string): string => `${method} ${path.replace(/\{[^}]+\}/g, '{}')}`;

/** Whether the Core route `key` would answer `method` on the literal `path`, each `{}` standing for one segment. */
function serves(key: string, method: string, path: string): boolean {
    const [keyMethod, template] = key.split(' ');
    const pattern = template.split('/').map((s) => (s === '{}' ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/');
    return keyMethod === method && new RegExp(`^${pattern}$`).test(path);
}

test('every bulk and list-body route is a Core route', () => {
    for (const { method, path } of [...BULK_ROUTES, ...LIST_BODY_TYPES]) expect(CORE_ROUTES.has(coreRoute(method, path)), `${method} ${path}`).toBe(true);
});

test('every waiver and malformed-uuid probe names a Core route', () => {
    for (const { method, path } of [...ROUTE_FIELD_WAIVERS, ...ROUTE_PATH_WAIVERS]) expect(CORE_ROUTES.has(coreRoute(method, path)), `${method} ${path}`).toBe(true);
    for (const { method, template } of MALFORMED_UUID_PROBES) expect(CORE_ROUTES.has(coreRoute(method, template)), `${method} ${template}`).toBe(true);
});

test('every side-effect GET is a Core GET route', () => {
    for (const path of SIDE_EFFECT_GETS) expect(CORE_ROUTES.has(coreRoute('GET', path)), path).toBe(true);
});

test('a no-handler probe sends its method to a path that Core serves only for GET', () => {
    for (const { method, path } of NO_HANDLER_PROBES) {
        expect(CORE_ROUTES.has(coreRoute('GET', path)), `GET ${path}`).toBe(true);
        expect([...CORE_ROUTES].filter((key) => serves(key, method, path)), `${method} ${path}`).toEqual([]);
    }
});

test('the segments that type a uuid are API words', () => {
    for (const key of Object.keys(TARGET_TYPES)) for (const segment of key.split('/')) expect(API_WORDS.has(segment), `TARGET_TYPES ${key}`).toBe(true);
    for (const code of Object.keys(RESOURCE_TYPES)) expect(API_WORDS.has(code), `RESOURCE_TYPES ${code}`).toBe(true);
});
