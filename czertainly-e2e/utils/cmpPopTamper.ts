/**
 * cmpPopTamper — Epic ilm#259: an `openssl cmp` request with a proof of possession that does not verify, still validly protected.
 * WHY: `openssl cmp` always signs a correct proof of possession; the protection (shared secret) covers the whole request, so changing the
 *      proof invalidates the protection and the server would answer badMessageCheck instead of badPOP.
 * HOW: `openssl cmp` writes its request to a file (the server is unreachable, nothing is sent); here the last byte of the proof signature is
 *      flipped and the password based MAC is computed again with the profile's secret; the answer's PKIStatusInfo is read for ip and error bodies.
 */
import * as crypto from 'crypto';
import * as forge from 'node-forge';
import { fromDerRaw, parsePkiMessage, statusInfo } from './regression/protocols/cmpMessageParser';
import type { PkiStatusInfo } from './regression/protocols/cmpMessageParser';

type Asn1 = forge.asn1.Asn1;
const { Class, Type } = forge.asn1;

const HASH_BY_OID: Record<string, string> = {
    '1.3.14.3.2.26': 'sha1', '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512',
    '1.3.6.1.5.5.8.1.2': 'sha1', '1.2.840.113549.2.7': 'sha1', '1.2.840.113549.2.9': 'sha256', '1.2.840.113549.2.10': 'sha384', '1.2.840.113549.2.11': 'sha512',
};

const kids = (node: Asn1): Asn1[] => node.value as Asn1[];
const bytes = (node: Asn1): Buffer => Buffer.from(node.value as string, 'binary');

/** The password based MAC of RFC 4210 section 5.1.3.1: the key is the owf applied `iterations` times to secret||salt. */
function passwordBasedMac(secret: string, params: Asn1, protectedPart: Buffer): Buffer {
    const [salt, owf, iterations, mac] = kids(params);
    const owfName = HASH_BY_OID[forge.asn1.derToOid(kids(owf)[0].value as string)];
    const macName = HASH_BY_OID[forge.asn1.derToOid(kids(mac)[0].value as string)];
    if (!owfName || !macName) throw new Error('unsupported password based MAC algorithms in the request');
    let key = Buffer.concat([Buffer.from(secret, 'utf8'), bytes(salt)]);
    for (let i = 0; i < Number(BigInt('0x' + bytes(iterations).toString('hex'))); i++) key = crypto.createHash(owfName).update(key).digest();
    return crypto.createHmac(macName, key).update(protectedPart).digest();
}

/** Sets the content bytes of a parsed BIT STRING (with its unused-bits byte); forge writes `bitStringContents` back as it was read unless it is replaced too. */
function setBitString(node: Asn1, contents: string): void {
    node.value = contents;
    (node as Asn1 & { bitStringContents?: string }).bitStringContents = contents;
    delete (node as Asn1 & { original?: Asn1 }).original;
}

const toDer = (node: Asn1): Buffer => Buffer.from(forge.asn1.toDer(node).getBytes(), 'binary');

/** The request of `openssl cmp -reqout` with the proof of possession broken (or kept, with `breakProof: false`) and the protection recomputed. */
export function reprotectedRequest(requestDer: Buffer, secret: string, breakProof: boolean): Buffer {
    const root = fromDerRaw(requestDer);
    const [header, body] = kids(root);
    if (breakProof) {
        const certReqMsg = kids(kids(body)[0])[0];
        const popo = kids(certReqMsg).find((n) => n.tagClass === Class.CONTEXT_SPECIFIC && n.type === 1);
        if (!popo) throw new Error('the request has no signature proof of possession');
        const signature = kids(popo)[kids(popo).length - 1];
        const raw = Buffer.from(signature.value as string, 'binary');
        raw[raw.length - 1] ^= 0x01;
        setBitString(signature, raw.toString('binary'));
    }
    const protectionAlg = kids(header).find((n) => n.tagClass === Class.CONTEXT_SPECIFIC && n.type === 1);
    if (!protectionAlg) throw new Error('the request is not protected');
    const params = kids(kids(protectionAlg)[0])[1];
    const protectedPart = toDer(forge.asn1.create(Class.UNIVERSAL, Type.SEQUENCE, true, [header, body]));
    const mac = passwordBasedMac(secret, params, protectedPart);
    const protection = kids(root).slice(2).find((n) => n.tagClass === Class.CONTEXT_SPECIFIC && n.type === 0)!;
    setBitString(kids(protection)[0], '\x00' + mac.toString('binary'));
    return toDer(root);
}

/** What a CMP answer says: the body and the PKIStatusInfo of an error body or of the first certificate response of an ip. */
export function cmpAnswerStatus(der: Buffer): { body: string; status?: PkiStatusInfo } {
    const message = parsePkiMessage(der);
    if (message.error) return { body: message.bodyName, status: message.error };
    if (message.bodyName !== 'ip') return { body: message.bodyName };
    const body = kids(fromDerRaw(der))[1];
    const certRep = kids(body)[0];
    const responses = kids(certRep).find((n) => n.tagClass === Class.UNIVERSAL && n.type === Type.SEQUENCE)!;
    const first = kids(responses)[0];
    return { body: 'ip', status: statusInfo(kids(first)[1]) };
}
