/**
 * kind-proof.setup — the proof a developers' block run on the throw-away kind ILM takes first (the `<block>-proof` project,
 * next to local-proof.setup.ts). On TIER_KIND=kind every failed check fails this test, so the block's setup and its `@kind`
 * rows do not run and the run is red; it never skips there. See utils/regression/tier/kindProof.ts.
 */
import { test } from '@playwright/test';
import { isKindTier } from '../../utils/regression/tier/kind';
import { proveKind } from '../../utils/regression/tier/kindProof';

test.skip(!isKindTier(), 'kind only (TIER_KIND=kind)');

test('the throw-away kind cluster is proven for this block run', { tag: ['@dev-tests', '@kind', '@local'] }, async () => {
    await proveKind(process.env);
});
