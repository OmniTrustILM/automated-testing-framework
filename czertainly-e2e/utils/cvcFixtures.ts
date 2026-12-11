/**
 * cvcFixtures — a card verifiable certificate for the Epic ilm#259 tests of the CVC type.
 * WHY: no connector issues CVC, so the type is reached by uploading a certificate; the product's own test material is used.
 * HOW: `cvca.cvc-der` of the core repository (src/test/resources/cvc, a self-signed CVCA of a throwaway lab authority), as bytes.
 */
export const CVCA_DER = Buffer.from(
    'fyGCAbJ/ToIBal8pAQBCDlNFSUxNQ1ZDQTAwMDAxf0mCAR0GCgQAfwAHAgICAgOBIP////8AAAABAAAAAAAAAAAAAAAA////////////////giD/////AAAAAQAAAAAAAAAAAAAAAP///////////////IMgWsY12Ko6k+ez671VdpiGvGUdBrDMU7D2O848PifSYEuEQQRrF9Hy4SxCR/i85uVjpEDydwN9gS3rM6D0oTlF2JjClk/jQuL+Gn+bjufrSnwPnhYrzjNXazFezsu2QGg3v1H1hSD/////AAAAAP//////////vOb6racXnoTzucrC/GMlUYZBBOcennQ9RfP5PzMwA7z7jQFJXhuOnDWvKhgleC7QZDcpBUZj5u7KdBGjQeT1t61XsBoU7hqFhM1Bfzgc4wXulPiHAQFfIA5TRUlMTUNWQ0EwMDAwMX9MDgYJBAB/AAcDAQIBUwHDXyUGAgYBAAMAXyQGAwYBAAIHXzdAxYWn1WMRjc8dgiIZrXqqXjutZZKfMQNAPC1u7fsCJnu3kjIqsHDwlg26Z72cXRyF57vyZIV2P7ZF9Pey/OxE1A==',
    'base64',
);
