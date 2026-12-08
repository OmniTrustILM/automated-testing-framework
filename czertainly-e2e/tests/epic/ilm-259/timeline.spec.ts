/**
 * timeline — Epic ilm#259: the expiry notification of an X.509 certificate is sent once, with its text, by the next run of the certificate status job.
 * A seed uploads a certificate that expires within the threshold; one check after the next job run finds it by TIMELINE_ID and removes the timeline.
 */
import { APIRequestContext } from '@playwright/test';
import { minLifetimeForTest } from '../../../utils/auth/accessToken';
import { test, expect, getAuthenticatedApiContext } from '../../../fixtures/testFixtures';
import { recordCleanupFailure } from '../../../utils/cleanupLedger';
import { generateSelfSignedCert, uploadCertificate, findCertificateByFingerprint } from '../../../utils/certificateUtils';
import {
    EXPIRING_EVENT, ENVIRONMENT, call, cleanupStaleTimelines, cleanupTimeline, createGroup, createNotificationProfile, createNotifyingTrigger,
    findTimelineCertificates, getCertificate, isExpiring, listMyNotifications, notificationsOf, prefixOf, setGroup, statusJobRuns, userUuidOf, within,
} from '../../../utils/epic369Utils';

const NAME = 'x509expiring';

async function withApi<T>(request: APIRequestContext, env: Parameters<typeof getAuthenticatedApiContext>[1], body: (api: APIRequestContext) => Promise<T>): Promise<T> {
    const api = await getAuthenticatedApiContext(request, env, { minLifetimeMs: minLifetimeForTest(test.info().timeout) });
    try {
        return await body(api);
    } finally {
        await api.dispose();
    }
}

test.describe('@epic-259 expiry notification timeline', () => {
    // A retry of the seed would meet the certificate of the first attempt; the runner repeats the whole timeline instead.
    test.describe.configure({ retries: 0 });

    test('S29: an X.509 certificate that expires within the threshold is in a group with a notifying trigger (the seed of the timeline)', { tag: ['@epic-259', '@regression', '@timeline', '@timeline-t0'] }, async ({ request, env }) => {
        test.setTimeout(10 * 60_000);
        const prefix = prefixOf();
        await withApi(request, env, async (api) => {
            await cleanupStaleTimelines(api, prefix);
            const leftovers = await cleanupTimeline(api, prefix);
            if (leftovers.length) throw new Error(`${ENVIRONMENT} objects of an earlier seed with this prefix could not be removed:\n${leftovers.join('\n')}`);

            const group = await createGroup(api, `${prefix}g1`);
            const profile = await createNotificationProfile(api, `${prefix}p1`, await userUuidOf(api, env.username));
            await createNotifyingTrigger(api, `${prefix}t1`, EXPIRING_EVENT, [profile], group);

            // self-signed, valid for 10 days (inside the expiring threshold); a trusted CA, so that validation reaches the validity
            const cert = generateSelfSignedCert(`${prefix}${NAME}`, 10);
            await uploadCertificate(api, cert.pem);
            await expect.poll(async () => (await findCertificateByFingerprint(api, cert.fingerprint))?.uuid, { message: 'the certificate appears after the upload', timeout: 60_000 }).toBeTruthy();
            const uuid = (await findCertificateByFingerprint(api, cert.fingerprint))!.uuid;
            await setGroup(api, uuid, group);
            await call(api, 'patch', `/v1/certificates/${uuid}`, { trustedCa: true });
            await call(api, 'get', `/v1/certificates/${uuid}/validate`);
            await expect.poll(async () => (await getCertificate(api, uuid)).validationStatus, { message: 'validation status', timeout: 180_000, intervals: [5_000] }).toBe('expiring');
            expect(notificationsOf(await listMyNotifications(api), uuid).filter(isExpiring), 'no expiring notification before the job run').toHaveLength(0);
        });
    });

    test('S29: the next job run sends one expiring notification with the text of the certificate (the last check, removes the timeline)', { tag: ['@epic-259', '@regression', '@timeline', '@timeline-r1'] }, async ({ request, env }) => {
        test.setTimeout(10 * 60_000);
        const prefix = prefixOf();
        await withApi(request, env, async (api) => {
            let failures: string[] = [];
            try {
                const uuid = (await findTimelineCertificates(api, prefix))[NAME];
                if (!uuid) throw new Error(`${ENVIRONMENT} certificate ${prefix}${NAME} of the seed is not found: the timeline was not seeded or was removed`);
                const detail = (await call(api, 'get', `/v1/certificates/${uuid}`)) as { subjectDn: string; serialNumber: string; issuerDn: string };
                const notifications = notificationsOf(await listMyNotifications(api), uuid).filter(isExpiring);
                const runs = await statusJobRuns(api);
                expect(notifications.length, 'the job sent an expiring notification').toBeGreaterThan(0);
                const sentAt = notifications[0].sentAt;
                const index = runs.map((r) => r.start <= sentAt).lastIndexOf(true);
                if (index < 0) throw new Error(`${ENVIRONMENT} no run of the status job started before the notification`);
                const run = runs[index];
                expect(run.status, 'the job run that sent it succeeded').toBe('succeeded');
                expect(sentAt, 'sent while that run was working').toBeLessThanOrEqual((run.end ?? sentAt) + 60_000);
                expect(within(notifications, (n) => n.sentAt, run.start, runs[index + 1]?.start), 'sent once in that run').toHaveLength(1);
                const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                expect(notifications[0].message).toMatch(new RegExp(`^Certificate identified as '${escaped(detail.subjectDn)}' with serial number '${escaped(detail.serialNumber)}' issued by '${escaped(detail.issuerDn)}' is expiring on \\S+`));
            } finally {
                failures = await cleanupTimeline(api, prefix);
                for (const message of failures) recordCleanupFailure({ resource: 'timeline', name: prefix, message });
            }
            expect(failures, 'the timeline objects are removed').toEqual([]);
        });
    });
});
