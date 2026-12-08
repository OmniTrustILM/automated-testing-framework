/**
 * discovery — Epic ilm#259: network discovery imports X.509 certificates with their chain.
 * WHY: discovery now stores what it finds through the certificate type handler; the type, the chain link and the run's end must be as before.
 * HOW: create a discovery in the form against a TLS target of the run that serves a leaf and its intermediate, then read the discovery and the inventory.
 */
import { expect, test } from '../../../fixtures/areas/tlsTarget';
import { DiscoveryPage } from '../../../pages/DiscoveryPage';
import { getCertificate } from '../../../utils/regression/apiReads';
import { getDiscovery, IP_KIND, listDiscoveredCertificates, observeUntilCompleted, recordOnboarded } from '../../../utils/regression/discovery/discoveryApi';
import { lookupDiscovery, submitRecordingByNameOnFailure } from '../../../utils/regression/ledger/uiCreates';
import { ownName } from '../../../utils/regression/ledger/runState';
import { tags } from '../../../utils/regression/tags';
import { DISCOVERY_RUN_MS, LIFECYCLE_MS } from '../../../utils/regression/timeouts';

test.describe('Network discovery', () => {
    test('S32: the discovered certificates are X.509, the chain is linked and the discovery ends Completed',
        { tag: ['@epic-259', '@regression', tags.needs('scan-target'), tags.needs('v1-discovery')] },
        async ({ signedIn: page, api, own, discoveryTier, tlsTargets }) => {
            test.setTimeout(LIFECYCLE_MS);
            const scan = await tlsTargets.start({ listeners: 1, withIntermediate: true, stem: 'scan259' });
            const [leaf, intermediate] = ['leaf', 'intermediate'].map((role) => scan.distinct().find((c) => c.role === role)!);
            const name = ownName('disc259');
            const discoveries = new DiscoveryPage(page);
            const note = 'Epic ilm#259: v1 discovery built in the form against the own TLS target';

            const created = await submitRecordingByNameOnFailure({ type: 'discoveries', name, spec: own.spec, note, lookup: lookupDiscovery(api) }, () => discoveries.createFromForm({ name, provider: discoveryTier.v1!.name, kind: IP_KIND, hosts: scan.ipAttribute(), ports: scan.portsAttribute(), parallel: 1 }));
            const run = own.record('discoveries', created, { name, note });
            await discoveries.waitForDetailRoute();
            try {
                await observeUntilCompleted(api, run.uuid, DISCOVERY_RUN_MS);
            } finally {
                await recordOnboarded(api, own.spec, run);
            }

            expect((await getDiscovery(api, run.uuid)).status, 'the discovery ends Completed').toBe('completed');
            const rows = await listDiscoveredCertificates(api, run.uuid);
            const byFingerprint = new Map(rows.map((row) => [String(row.fingerprint ?? '').replace(/[:\s]/g, '').toLowerCase(), String(row.inventoryUuid)]));
            const leafUuid = byFingerprint.get(leaf.fingerprint);
            const intermediateUuid = byFingerprint.get(intermediate.fingerprint);
            expect(leafUuid, 'the leaf was discovered and reached the inventory').toBeTruthy();
            expect(intermediateUuid, 'the intermediate was discovered and reached the inventory').toBeTruthy();
            for (const uuid of [leafUuid!, intermediateUuid!]) {
                expect((await getCertificate(api, uuid)).certificateType, `type of ${uuid}`).toBe('X.509');
            }
            expect((await getCertificate(api, leafUuid!)).issuerCertificateUuid, 'the leaf is linked to the discovered intermediate').toBe(intermediateUuid);
        });
});
