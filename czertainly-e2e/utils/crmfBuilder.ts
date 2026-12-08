/**
 * crmfBuilder — a CRMF certificate request (RFC 4211 CertReqMessages with one CertReqMsg) built with node-forge.
 * WHY: the v2 issue accepts the request format `crmf`; the suite had only PKCS#10 builders.
 * HOW: the CertTemplate carries the subject, the public key and a SAN extension; no proof of possession (POPO is optional in RFC 4211).
 */
import * as forge from 'node-forge';

const { asn1 } = forge;
const CONTEXT = asn1.Class.CONTEXT_SPECIFIC;

const sequence = (...items: forge.asn1.Asn1[]): forge.asn1.Asn1 => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, items);

export interface GeneratedCrmf {
    derBase64: string;
    publicKeyPem: string;
    commonName: string;
}

/** A CertReqMessages with the subject `CN=<commonName>`, the key's public half and the DNS names as SAN. */
export function crmfWithSan(keys: forge.pki.rsa.KeyPair, commonName: string, dnsNames: string[]): GeneratedCrmf {
    const oid = (value: string): forge.asn1.Asn1 => asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer(value).getBytes());
    const subject = sequence(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SET, true, [
        sequence(oid('2.5.4.3'), asn1.create(asn1.Class.UNIVERSAL, asn1.Type.UTF8, false, forge.util.encodeUtf8(commonName))),
    ]));
    const spki = forge.pki.publicKeyToAsn1(keys.publicKey);
    const generalNames = sequence(...dnsNames.map((name) => asn1.create(CONTEXT, 2, false, name)));
    const sanExtension = sequence(
        oid('2.5.29.17'),
        asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, asn1.toDer(generalNames).getBytes()),
    );
    // CertTemplate fields are context-tagged and optional: [5] subject (explicit), [6] publicKey (implicit), [9] extensions (implicit).
    const template = sequence(
        asn1.create(CONTEXT, 5, true, [subject]),
        asn1.create(CONTEXT, 6, true, spki.value as forge.asn1.Asn1[]),
        asn1.create(CONTEXT, 9, true, [sanExtension]),
    );
    const certRequest = sequence(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.INTEGER, false, asn1.integerToDer(0).getBytes()), template);
    const messages = sequence(sequence(certRequest));
    return {
        derBase64: forge.util.encode64(asn1.toDer(messages).getBytes()),
        publicKeyPem: forge.pki.publicKeyToPem(keys.publicKey),
        commonName,
    };
}
