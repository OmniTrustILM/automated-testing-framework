/**
 * API-KEY-12, 13, 14, 16 — sign, verify, encrypt and decrypt on own key items: the state and usage gates, every variant, the refusals (ilm#431).
 */
import * as crypto from 'crypto';
import { expect, test } from '../../../fixtures/areas/ownKeys';
import { allOptions, cipherChoices, CipherChoice, encryptedFamilies, FAMILIES, Family, namesForbiddenDigest, signedFamilies, signVariants, SIGN_DATA_BYTES } from '../../../utils/regression/platform/cryptoAlgorithmCases';
import { expect422Messages } from '../../../utils/regression/errorContract';
import { cipherAttributesFor, cipherOutputOf, cipherWithItem, itemRef, listEncryptAttributes, listSignAttributes, operationUrl, signatureAttributesFor, signatureOf, signWithItem, verificationOf, verifyWithItem } from '../../../utils/regression/platform/keyOperations';
import { disableOwnKey, enableOwnKey, updateOwnKeyItemUsages } from '../../../utils/regression/platform/keys';
import { send } from '../../../utils/regression/inventory/searchApi';
import { testMeta, tags } from '../../../utils/regression/tags';
import { API_MATRIX_TEST_MS, API_VARIANTS_TEST_MS } from '../../../utils/regression/timeouts';

const randomData = (bytes = SIGN_DATA_BYTES): string => crypto.randomBytes(bytes).toString('base64');
const PKCS1: CipherChoice = { label: 'PKCS1-v1_5', scheme: 'PKCS1' };
/** Fixed plain data for the refusals; 16 random bytes would encode like a base64 uuid, which the guard refuses to send. */
const PROBE_DATA = Buffer.from('REG API-KEY-16 encrypt probe').toString('base64');
const tampered = (b64: string): string => {
    const buf = Buffer.from(b64, 'base64');
    buf[0] = buf[0] ^ 0xff;
    return buf.toString('base64');
};

test.describe('Key operations', { tag: tags.api }, () => {
    test('an operation needs an enabled key with the matching usage',
        testMeta({
            id: 'API-KEY-12', prio: 'P1', issue: 'ilm#431',
            rule: [
                'new keys are disabled; operations need ACTIVE and enabled and the usage: "Key needs to be Active and enabled.", "Key item \'<id>\' does not have required usage \'SIGN\'. Current usages: […]."; the cache is evicted on enable / disable / usages',
            ],
        }),
        async ({ api, ownKeys }) => {
            test.setTimeout(API_MATRIX_TEST_MS);
            const c = await ownKeys.chain();
            const key = await ownKeys.make('k12', { chain: c, family: 'rsa-2048' });
            const priv = itemRef(c, 'private', key);
            const pub = itemRef(c, 'public', key);
            const data = randomData();
            const rsa = signVariants('rsa-2048')[0];
            const offered = signatureAttributesFor(await listSignAttributes(api, priv), rsa);
            expect(offered, `${rsa.label}: the sign selection is offered`).toBeDefined();
            const sig = offered!;
            const cipher = cipherAttributesFor(await listEncryptAttributes(api, pub), PKCS1);
            expect(cipher, 'the PKCS#1 v1.5 encryption selection is offered').toBeDefined();

            await test.step('a new (disabled) key → 422 "Key needs to be Active and enabled."', async () => {
                const res = await signWithItem(api, priv, data, sig);
                expect(res.status()).toBe(422);
                expect(expect422Messages(await res.text()).join(' ')).toContain('Key needs to be Active and enabled.');
            });
            const signature = await test.step('enable → sign and verify succeed', async () => {
                await enableOwnKey(api, key);
                const s = await signWithItem(api, priv, data, sig);
                expect(s.status(), await s.text()).toBe(200);
                const value = signatureOf(await s.json());
                expect(value).toBeTruthy();
                const v = await verifyWithItem(api, pub, data, value!, sig);
                expect(v.status()).toBe(200);
                expect(verificationOf(await v.json())).toBe(true);
                const e = await cipherWithItem(api, pub, 'encrypt', data, cipher!);
                expect(e.status(), await e.text()).toBe(200);
                const d = await cipherWithItem(api, priv, 'decrypt', cipherOutputOf(await e.json())!, cipher!);
                expect(d.status(), await d.text()).toBe(200);
                return value!;
            });
            await test.step('without the usage → "does not have required usage" (per-item usage sets: private sign / decrypt, public verify / encrypt)', async () => {
                // Private item keeps only decrypt, public only encrypt: sign / verify lose their usage (per-item PUT).
                expect((await updateOwnKeyItemUsages(api, priv.itemUuid, ['decrypt'])).status()).toBeLessThan(300);
                expect((await updateOwnKeyItemUsages(api, pub.itemUuid, ['encrypt'])).status()).toBeLessThan(300);
                for (const [item, op, usage] of [[priv, 'sign', 'SIGN'], [pub, 'verify', 'VERIFY']] as const) {
                    const res = op === 'sign' ? await signWithItem(api, item, data, sig) : await verifyWithItem(api, item, data, signature, sig);
                    expect(res.status(), `${op} without ${usage}`).toBe(422);
                    expect(expect422Messages(await res.text()).join(' '), `${op} without ${usage}: the text names the missing usage`).toMatch(new RegExp(`does not have required usage '${usage}'`));
                }
                expect((await updateOwnKeyItemUsages(api, priv.itemUuid, ['sign'])).status()).toBeLessThan(300);
                expect((await updateOwnKeyItemUsages(api, pub.itemUuid, ['verify'])).status()).toBeLessThan(300);
                for (const [item, op, usage] of [[pub, 'encrypt', 'ENCRYPT'], [priv, 'decrypt', 'DECRYPT']] as const) {
                    const res = await cipherWithItem(api, item, op, data, []);
                    expect(res.status(), `${op} without ${usage}`).toBe(422);
                    expect(expect422Messages(await res.text()).join(' '), `${op} without ${usage}: the text names the missing usage`).toMatch(new RegExp(`does not have required usage '${usage}'`));
                }
                expect((await updateOwnKeyItemUsages(api, priv.itemUuid, ['sign', 'decrypt'])).status()).toBeLessThan(300);
                expect((await updateOwnKeyItemUsages(api, pub.itemUuid, ['verify', 'encrypt'])).status()).toBeLessThan(300);
            });
            await test.step('wrong item, unrelated ids, empty data', async () => {
                const wrong = await signWithItem(api, pub, data, sig);
                expect(wrong.status(), 'sign with the PUBLIC item is refused').toBeGreaterThanOrEqual(400);
                expect(wrong.status()).toBeLessThan(500);
                // The PRIVATE item, which signs under its own key: only the path association can refuse it.
                const mixed = await signWithItem(api, { ...priv, keyUuid: api.probeUuid() }, data, sig);
                expect(mixed.status(), 'the private item under another key uuid is refused (core requirePathAssociation)').toBe(422);
                expect(expect422Messages(await mixed.text()).join(' ')).toContain('are not associated');
                // Core checks the FIELD, not its content (`request.getData() == null`): the body goes without it.
                const empty = await send(api, 'POST', operationUrl(priv, 'sign'), { data: { signatureAttributes: sig } });
                expect(empty.status, empty.text.slice(0, 300)).toBe(422);
                expect(expect422Messages(empty.text).join(' ')).toContain('Cannot sign empty data');
                const emptyVerify = await send(api, 'POST', operationUrl(pub, 'verify'), { data: { signatureAttributes: sig, data: [{ data }] } });
                expect(emptyVerify.status, emptyVerify.text.slice(0, 300)).toBe(422);
                expect(expect422Messages(emptyVerify.text).join(' ')).toContain('Cannot verify empty data');
            });
            await test.step('disable again → refused at once (cache evicted)', async () => {
                await disableOwnKey(api, key);
                const res = await signWithItem(api, priv, data, sig);
                expect(res.status()).toBe(422);
            });
        });

    for (const family of signedFamilies('scp-v2')) {
        test(`each ${FAMILIES[family].label} signature variant signs and verifies`,
            testMeta({ id: 'API-KEY-13', row: family, prio: 'P1', issue: 'ilm#431', phaseB: true, rule: ['private key signs, public key verifies; core SignatureAlgorithmMapping: RSA = data_rsaSigScheme + data_sigDigest, ECDSA = data_sigDigest, ML-DSA / FALCON / SLH-DSA = the signatureAlgorithm option; no MD5 / SHA-1'] }),
            async ({ api, ownKeys }) => {
                test.setTimeout(API_MATRIX_TEST_MS);
                const c = await ownKeys.chain();
                const key = await ownKeys.make(`k13-${family}`, { chain: c, family, enabled: true });
                const priv = itemRef(c, 'private', key);
                const pub = itemRef(c, 'public', key);
                const defs = await listSignAttributes(api, priv);
                expect(namesForbiddenDigest(allOptions(defs)), 'no MD5 / SHA-1 in a v2 sign list').toEqual([]);
                const data = randomData();
                for (const variant of signVariants(family)) {
                    await test.step(variant.label, async () => {
                        const sig = signatureAttributesFor(defs, variant);
                        expect(sig, `${variant.label}: the sign selection is offered`).toBeDefined();
                        const started = Date.now();
                        const s = await signWithItem(api, priv, data, sig!);
                        expect(s.status(), await s.text()).toBe(200);
                        const value = signatureOf(await s.json())!;
                        const v = await verifyWithItem(api, pub, data, value, sig!);
                        expect(v.status(), await v.text()).toBe(200);
                        expect(verificationOf(await v.json()), `${variant.label} verifies`).toBe(true);
                        test.info().annotations.push({ type: 'round-trip-ms', description: `${variant.label}: ${Date.now() - started}` });
                    });
                }
            });
    }

    test('wrong data, signatures, levels and items fail verification or are refused, never 5xx',
        testMeta({ id: 'API-KEY-14', prio: 'P1', issue: 'ilm#431', rule: ['error texts; item roles; ("Signature algorithm {} does not fit the signing key ({})." / unsupported combination, connector 422 PARAMETER_UNSUPPORTED; FALCON-512 has no platform algorithm)', 'software-cryptography-provider V2ExceptionHandlingAdvice: PARAMETER_UNSUPPORTED answers its own wording "The supplied parameters name no operation this connector can perform."'] }),
        async ({ api, ownKeys }) => {
            test.setTimeout(API_MATRIX_TEST_MS);
            const c = await ownKeys.chain();
            const a = await ownKeys.make('k14a', { chain: c, family: 'ec-p256', enabled: true });
            const b = await ownKeys.make('k14b', { chain: c, family: 'ec-p256', enabled: true });
            const data = randomData();
            const variant = signVariants('ec-p256')[0];
            const offeredSig = signatureAttributesFor(await listSignAttributes(api, itemRef(c, 'private', a)), variant);
            expect(offeredSig, 'the sign selection is offered').toBeDefined();
            const sig = offeredSig ?? [];
            const sA = await signWithItem(api, itemRef(c, 'private', a), data, sig);
            expect(sA.status(), await sA.text()).toBe(200);
            const signedA = signatureOf(await sA.json());
            expect(signedA, 'the sign answer carries a signature').toBeDefined();
            const signatureA = signedA ?? '';
            await test.step('Positive control: the signature verifies with its own key', async () => {
                const own = await verifyWithItem(api, itemRef(c, 'public', a), data, signatureA, sig);
                expect(own.status()).toBe(200);
                expect(verificationOf(await own.json())).toBe(true);
            });
            await test.step('Tampered data → false; a signature of another key → false (both 200)', async () => {
                const t = await verifyWithItem(api, itemRef(c, 'public', a), tampered(data), signatureA, sig);
                expect(t.status()).toBe(200);
                expect(verificationOf(await t.json())).toBe(false);
                const f = await verifyWithItem(api, itemRef(c, 'public', b), data, signatureA, sig);
                expect(f.status()).toBe(200);
                expect(verificationOf(await f.json())).toBe(false);
            });
            await test.step('ML-DSA-44 key with an ML-DSA-65 algorithm → 422 (not 500)', async () => {
                const m = await ownKeys.make('k14m', { chain: c, family: 'ml-dsa-44', enabled: true });
                const mDefs = await listSignAttributes(api, itemRef(c, 'private', m));
                const selector = mDefs.find((d) => /signatureAlgorithm/i.test(d.name));
                const wrong = signatureAttributesFor(mDefs, { family: 'ml-dsa-65', label: 'ML-DSA-65' })
                    ?? [{ name: selector?.name ?? 'signatureAlgorithm', uuid: selector?.uuid, version: 'v2', contentType: 'string', content: [{ reference: 'ML-DSA-65', data: 'ML-DSA-65' }] }];
                const res = await signWithItem(api, itemRef(c, 'private', m), data, wrong);
                expect(res.status()).toBe(422);
                // core#3072: a connector refusal of the signing request is answered in core's words with the error code (the request carries the token's secrets).
                expect(await res.text()).toMatch(/does not fit the signing key|not supported|unavailable|name no operation this connector can perform|The connector refused the signing request \(PARAMETER_UNSUPPORTED\)/i);
            });
            await test.step('Unrelated ids → 422 "Token, token profile, key and key item in the request are not associated."', async () => {
                const res = await signWithItem(api, { ...itemRef(c, 'private', a), keyUuid: b.uuid }, data, sig);
                expect(res.status()).toBe(422);
                expect(expect422Messages(await res.text()).join(' ')).toContain('Token, token profile, key and key item in the request are not associated.');
            });
            await test.step('FALCON: the only platform algorithm is FALCON-1024 (a FALCON-512 key is not offered on v2; a FALCON-1024 key signs)', async () => {
                const f = await ownKeys.make('k14f', { chain: c, family: 'falcon-1024', enabled: true });
                const defs = await listSignAttributes(api, itemRef(c, 'private', f));
                const options = allOptions(defs).map((o) => String(o.reference ?? o.data));
                expect(options.some((o) => /FALCON-?1024/i.test(o)), 'FALCON-1024 offered').toBe(true);
                expect(options.some((o) => /FALCON-?512/i.test(o)), 'FALCON-512 never offered').toBe(false);
            });
        });

    for (const family of encryptedFamilies('scp-v2')) {
        test(`${FAMILIES[family].label} encrypt and decrypt round trip, and invalid data is refused`,
            testMeta({ id: 'API-KEY-16', row: family, prio: 'P1', issue: 'ilm#431', rule: ['"Cannot encrypt null data" / "Cannot decrypt null data"; the public key encrypts, the private key decrypts', 'core EncryptionAlgorithmMapping: data_rsaEncScheme, plus data_rsaOaepHash and data_rsaOaepMgf = true for OAEP; the selection is sent on encrypt and decrypt'] }),
            async ({ api, ownKeys }) => {
                test.setTimeout(API_VARIANTS_TEST_MS);
                const c = await ownKeys.chain();
                const key = await ownKeys.make(`k16-${family}`, { chain: c, family, enabled: true });
                const pub = itemRef(c, 'public', key);
                const priv = itemRef(c, 'private', key);
                const defs = await listEncryptAttributes(api, pub);
                const plain = randomData(32);
                const choices = cipherChoices(defs);
                expect(choices.map((x) => x.label), 'PKCS#1 v1.5 and OAEP are offered').toEqual(expect.arrayContaining(['PKCS1-v1_5', expect.stringMatching(/^OAEP /)]));
                for (const choice of choices) {
                    await test.step(`round trip ${choice.label}`, async () => {
                        const attrs = cipherAttributesFor(defs, choice)!;
                        const e = await cipherWithItem(api, pub, 'encrypt', plain, attrs);
                        expect(e.status(), await e.text()).toBe(200);
                        const d = await cipherWithItem(api, priv, 'decrypt', cipherOutputOf(await e.json())!, attrs);
                        expect(d.status(), await d.text()).toBe(200);
                        expect(cipherOutputOf(await d.json()), 'the decrypted data equals the plain data').toBe(plain);
                    });
                }
                await test.step('null data → 422', async () => {
                    // The FIELD `cipherData` missing (`getCipherData() == null`), not a null element.
                    const n = await send(api, 'POST', operationUrl(pub, 'encrypt'), { data: { cipherAttributes: [] } });
                    expect(n.status, n.text.slice(0, 300)).toBe(422);
                    expect(expect422Messages(n.text).join(' ')).toContain('Cannot encrypt null data');
                    const nd = await send(api, 'POST', operationUrl(priv, 'decrypt'), { data: { cipherAttributes: [] } });
                    expect(nd.status, nd.text.slice(0, 300)).toBe(422);
                    expect(expect422Messages(nd.text).join(' ')).toContain('Cannot decrypt null data');
                });
            });
    }

    test('plaintext over the RSA block limit is refused with a 4xx',
        testMeta({
            id: 'API-KEY-16', row: 'over-limit', prio: 'P1', issue: 'ilm#431', bug: 'software-cryptography-provider#175',
            rule: ['software-cryptography-provider#175 (data longer than one RSA block is a request error, 4xx; today the connector answers 500 ArrayIndexOutOfBoundsException and core 502)', '1024 bytes exceed one PKCS#1 v1.5 block of every offered RSA size'],
        }),
        async ({ api, ownKeys }, testInfo) => {
            test.setTimeout(API_VARIANTS_TEST_MS);
            const c = await ownKeys.chain();
            const statuses: number[] = [];
            for (const family of encryptedFamilies('scp-v2')) {
                await test.step(`${FAMILIES[family].label}: within the limit 200, over it refused`, async () => {
                    const key = await ownKeys.make(`k16o-${family}`, { chain: c, family, enabled: true });
                    const pub = itemRef(c, 'public', key);
                    const pkcs1 = cipherAttributesFor(await listEncryptAttributes(api, pub), PKCS1);
                    expect(pkcs1, 'the PKCS#1 v1.5 encryption selection is offered').toBeDefined();
                    const fits = await cipherWithItem(api, pub, 'encrypt', randomData(32), pkcs1!);
                    expect(fits.status(), `control: 32 bytes encrypt; ${await fits.text()}`).toBe(200);
                    const big = await cipherWithItem(api, pub, 'encrypt', randomData(1024), pkcs1!);
                    const text = (await big.text()).slice(0, 300);
                    testInfo.annotations.push({ type: 'refusal', description: `${family} 1024 bytes: ${big.status()} ${text.slice(0, 120)}` });
                    expect([400, 422, 502], `${family}: ${text}`).toContain(big.status());
                    statuses.push(big.status());
                });
            }
            test.fail(true, 'software-cryptography-provider#175: data over the RSA block limit answers 502 (connector 500) instead of a 4xx; remove this marker once it is fixed');
            expect(statuses.filter((s) => s >= 500), 'over-limit encrypts answered 5xx').toEqual([]);
        });

    test('encrypting with a key that is not RSA is refused with a 4xx',
        testMeta({ id: 'API-KEY-16', row: 'non-rsa', prio: 'P1', issue: 'ilm#431', rule: ['the key algorithm cases: encrypt / decrypt on non-RSA rejected; the forbidden-usage map covers ECDSA only: the provider refuses at operation time)'] }),
        async ({ api, ownKeys }) => {
            test.setTimeout(API_MATRIX_TEST_MS);
            const c = await ownKeys.chain();
            for (const family of ['ec-p256', 'ml-dsa-65', 'falcon-1024', 'ml-kem-768'] as Family[]) {
                await test.step(FAMILIES[family].label, async () => {
                    const key = await ownKeys.make(`k16n-${family}`, { chain: c, family, enabled: true });
                    const res = await cipherWithItem(api, itemRef(c, 'public', key), 'encrypt', PROBE_DATA, []);
                    expect(res.status(), `${family}: refused`).toBeGreaterThanOrEqual(400);
                    expect(res.status(), `${family}: never 5xx`).toBeLessThan(500);
                });
            }
        });
});
