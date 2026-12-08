/**
 * nonInterference — the proof that a run changed only what it created on a shared tier (a finding for a person, not a lock).
 * Stored foreign objects, platform event associations and system jobs are unchanged; each total changes only as the ledger explains
 * (REG_NET_TOLERANCE); an unreadable required resource is a violation. Other tools' ledger lines count only inside the run window.
 * The Epic tests' objects (`atf-e<N>-`) are not foreign, and their change is left out of a total read whole on both sides: the nightly
 * Epic timelines seed and remove them while the regression runs, without a ledger the regression can read.
 */
export * from './snapshotModel';
export * from './snapshot';
export * from './foreignLedger';
export * from './compare';
export { SNAPSHOT_GAPS, SNAPSHOT_RESOURCES } from '../resourceTypes';
