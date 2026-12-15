/**
 * timeline — Epic ilm#363 (regression risk): the certificate-expiring notification reaches a CA trusted for validation that is not archived, and no other.
 * WHY: after the Epic, validation trust is a purpose of a trust row; the expiry notification must keep following the validation status, which only
 * validation trust makes `expiring` for a CA, and must skip an archived certificate.
 * HOW: a seed uploads three self-signed CAs that expire within the threshold into a group with a notifying trigger: one trusted for validation, one
 * trusted for validation and then archived, one not trusted. One check after the next run of the certificate status job finds them by TIMELINE_ID
 * and removes the timeline. (A CA trusted for the platform only cannot be made on a self-hosted deployment; deployment.spec.ts checks that the
 * bundle's platform-only certificates are not valid for validation, which is why they never reach this notification.)
 */
import { test, expect } from '../../../fixtures/testFixtures';
import { recordCleanupFailure } from '../../../utils/cleanupLedger';
import { findCertificateByFingerprint, uploadCertificate } from '../../../utils/certificateUtils';
import {
    EXPIRING_EVENT, ENVIRONMENT, call, cleanupStaleTimelines, cleanupTimeline, createGroup, createNotificationProfile, createNotifyingTrigger,
    findTimelineCertificates, getCertificate, isExpiring, listMyNotifications, notificationsOf, prefixOf, removeEarlierSeed, setGroup, statusJobRuns, userUuidOf, withApi, within,
} from '../../../utils/epic369Utils';
import { DAY, pki, trust } from '../../../utils/epic363Utils';

const ROOT = 'atf-e363-';
const timelinePrefix = (): string => prefixOf(undefined, ROOT);
const NAMES = { trusted: 'trustedvalidation', archived: 'trustedarchived', untrusted: 'untrusted' } as const;

test.describe('@epic-363 expiry notification timeline', () => {
    // A retry of the seed would meet the certificates of the first attempt; the runner repeats the whole timeline instead.
    test.describe.configure({ retries: 0 });

    test('G5: three self-signed CAs expiring within the threshold, trusted, trusted and archived, and untrusted, are in a group with a notifying trigger (the seed of the timeline)', { tag: ['@epic-363', '@regression', '@timeline', '@timeline-t0'] }, async ({ request, env }) => {
        test.setTimeout(10 * 60_000);
        const prefix = timelinePrefix();
        await withApi(request, env, async (api) => {
            await cleanupStaleTimelines(api, prefix, ROOT);
            await removeEarlierSeed(api, prefix);

            const group = await createGroup(api, `${prefix}g1`, ROOT);
            const profile = await createNotificationProfile(api, `${prefix}p1`, await userUuidOf(api, env.username), { root: ROOT });
            await createNotifyingTrigger(api, `${prefix}t1`, EXPIRING_EVENT, [profile], group, ROOT);

            const uuids: Record<keyof typeof NAMES, string> = { trusted: '', archived: '', untrusted: '' };
            for (const key of Object.keys(NAMES) as Array<keyof typeof NAMES>) {
                const cert = pki(`${prefix}${NAMES[key]}`, { ca: true, validFor: 10 * DAY });
                await uploadCertificate(api, cert.pem);
                await expect.poll(async () => (await findCertificateByFingerprint(api, cert.fingerprint))?.uuid, { message: `${key}: the certificate appears after the upload`, timeout: 60_000 }).toBeTruthy();
                uuids[key] = (await findCertificateByFingerprint(api, cert.fingerprint))!.uuid;
                await setGroup(api, uuids[key], group);
            }
            await trust(api, [uuids.trusted, uuids.archived]);
            for (const uuid of Object.values(uuids)) await call(api, 'get', `/v1/certificates/${uuid}/validate`);
            await expect.poll(async () => (await getCertificate(api, uuids.trusted)).validationStatus, { message: 'the trusted CA is expiring', timeout: 180_000, intervals: [5_000] }).toBe('expiring');
            await expect.poll(async () => (await getCertificate(api, uuids.archived)).validationStatus, { message: 'the CA to archive is expiring', timeout: 180_000, intervals: [5_000] }).toBe('expiring');
            await expect.poll(async () => (await getCertificate(api, uuids.untrusted)).validationStatus, { message: 'the untrusted CA is invalid', timeout: 180_000, intervals: [5_000] }).toBe('invalid');
            await call(api, 'patch', `/v1/certificates/${uuids.archived}/archive`);
            const notified = await listMyNotifications(api);
            for (const uuid of Object.values(uuids)) expect(notificationsOf(notified, uuid).filter(isExpiring), 'no expiring notification before the job run').toHaveLength(0);
        });
    });

    test('G5: the next job run notifies only the CA trusted for validation that is not archived (the last check, removes the timeline)', { tag: ['@epic-363', '@regression', '@timeline', '@timeline-r1'] }, async ({ request, env }) => {
        test.setTimeout(10 * 60_000);
        const prefix = timelinePrefix();
        await withApi(request, env, async (api) => {
            let failures: string[] = [];
            try {
                const found = await findTimelineCertificates(api, prefix);
                for (const name of Object.values(NAMES)) {
                    if (!found[name]) throw new Error(`${ENVIRONMENT} certificate ${prefix}${name} of the seed is not found: the timeline was not seeded or was removed`);
                }
                const notifications = await listMyNotifications(api);
                const expiringOf = (name: string) => notificationsOf(notifications, found[name]).filter(isExpiring);
                const runs = await statusJobRuns(api);
                const sent = expiringOf(NAMES.trusted);
                expect(sent.length, 'the job sent an expiring notification for the CA trusted for validation').toBeGreaterThan(0);
                const index = runs.map((r) => r.start <= sent[0].sentAt).lastIndexOf(true);
                if (index < 0) throw new Error(`${ENVIRONMENT} no run of the status job started before the notification`);
                expect(runs[index].status, 'the job run that sent it succeeded').toBe('succeeded');
                expect(within(sent, (n) => n.sentAt, runs[index].start, runs[index + 1]?.start), 'sent once in that run').toHaveLength(1);
                expect(expiringOf(NAMES.archived), 'none for the archived CA trusted for validation').toHaveLength(0);
                expect(expiringOf(NAMES.untrusted), 'none for the untrusted CA').toHaveLength(0);
            } finally {
                failures = await cleanupTimeline(api, prefix);
                for (const message of failures) recordCleanupFailure({ resource: 'timeline', name: prefix, message });
            }
            expect(failures, 'the timeline objects are removed').toEqual([]);
        });
    });
});
