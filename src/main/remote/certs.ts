// The phone server's TLS identity: an ECDSA P-256 key and a self-signed
// certificate for it. Phones don't check names, dates or a chain: they pin the
// SHA-256 of the public key (SPKI), which they get from the pairing QR code.
// Node can't make certificates, and the libraries that can are large, so this
// writes the few DER structures a self-signed certificate needs.
import { X509Certificate, createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

export interface Identity {
  keyPem: string
  certPem: string
}

// --- DER ------------------------------------------------------------------

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n])
  const bytes: number[] = []
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}
const tlv = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag]), len(body.length), body])
const seq = (...parts: Buffer[]) => tlv(0x30, Buffer.concat(parts))
const set = (...parts: Buffer[]) => tlv(0x31, Buffer.concat(parts))
const explicit = (n: number, body: Buffer) => tlv(0xa0 | n, body)

function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number)
  const out = [40 * a + b]
  for (const n of rest) {
    const chunk = [n & 0x7f]
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift((v & 0x7f) | 0x80)
    out.push(...chunk)
  }
  return tlv(0x06, Buffer.from(out))
}

function integer(bytes: Buffer): Buffer {
  let b = bytes
  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1)
  // A set top bit would read as negative.
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b])
  return tlv(0x02, b)
}

/** UTCTime up to 2049, GeneralizedTime after (RFC 5280 4.1.2.5). */
function time(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(iso.slice(2))) : tlv(0x18, Buffer.from(iso))
}

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'))
const name = (cn: string) => seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn, 'utf8')))))

// --- identity --------------------------------------------------------------

/** A new key and a self-signed certificate valid for 20 years. */
export function createIdentity(commonName = 'HAM'): Identity {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const now = Date.now()
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))), // v3
    integer(randomBytes(16)),
    ECDSA_SHA256,
    name(commonName),
    seq(time(new Date(now - 86_400_000)), time(new Date(now + 20 * 365 * 86_400_000))),
    name(commonName),
    spki
  )
  // Node signs EC keys in DER (r, s) form, which is what X.509 wants.
  const signature = sign('sha256', tbs, privateKey)
  const cert = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])))
  const certPem = `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/.{64}/g, '$&\n').trimEnd()}\n-----END CERTIFICATE-----\n`
  return { keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), certPem }
}

/** SHA-256 of the certificate's SubjectPublicKeyInfo, as unpadded base64url: what phones pin. */
export function spkiFingerprint(certPem: string): string {
  const der = new X509Certificate(certPem).publicKey.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(der).digest('base64url')
}

/** Whether a saved identity is usable: the certificate parses and belongs to the key. */
export function isValidIdentity(id: Identity): boolean {
  try {
    return new X509Certificate(id.certPem).checkPrivateKey(createPrivateKey(id.keyPem))
  } catch {
    return false
  }
}
