/**
 * MBM-388: a backup can only be restored into the organization it came from.
 *
 * The backup writer (backup-clean.ts) already keeps a SHA-256 of everything
 * it writes before `metadata` (checksums.streamedData). The seal is an HMAC,
 * keyed from this server's own secret, over the organization's slug and that
 * SHA-256. So:
 *  - changing the organization written in the file breaks the seal;
 *  - changing any record breaks the SHA-256 (re-computed while the upload is read);
 *  - no one using the app can make a seal: the key never leaves the server.
 * A backup made on a server with a different secret can't be checked here
 * and counts as unsealed (as do backups made before MBM-388).
 */
import crypto from 'crypto'
import { Transform, type TransformCallback } from 'stream'

const SEAL_VERSION = 1

function sealKey(): Buffer {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error('NEXTAUTH_SECRET is not set: backups cannot be sealed')
  return crypto.createHash('sha256').update(`mbm-backup-seal:${secret}`).digest()
}

const sealOf = (slug: string, streamedData: string) =>
  crypto.createHmac('sha256', sealKey()).update(`v${SEAL_VERSION}|${slug}|${streamedData}`).digest('hex')

/** The seal written into a new backup's metadata */
export function makeBackupSeal(slug: string, streamedData: string) {
  return { version: SEAL_VERSION, hmac: sealOf(slug, streamedData) }
}

/**
 * Passes the uploaded (decompressed) backup through unchanged while hashing
 * it, holding back the end of the file, where `metadata` is. After the parse,
 * `verify(metadata)` hashes everything before that metadata.
 */
export class BackupHasher extends Transform {
  private hash = crypto.createHash('sha256')
  private tail: Buffer[] = []
  private tailBytes = 0
  private static KEEP = 4 * 1024 * 1024 // metadata is a few KB; 4 MB is plenty

  /** `source.pipe(this)`, passing on the source's errors (a damaged .gz) so the parse fails instead of waiting */
  readFrom(source: NodeJS.ReadableStream): this {
    source.on('error', err => this.destroy(err instanceof Error ? err : new Error(String(err))))
    return source.pipe(this)
  }

  _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    this.tail.push(chunk)
    this.tailBytes += chunk.length
    while (this.tail.length > 1 && this.tailBytes - this.tail[0].length >= BackupHasher.KEEP) {
      const first = this.tail.shift()!
      this.tailBytes -= first.length
      this.hash.update(first)
    }
    cb(null, chunk)
  }

  /** SHA-256 of the file before `,"metadata":…}`, or null if the file doesn't end with that metadata */
  dataHash(metadata: unknown): string | null {
    const end = Buffer.from(',"metadata":' + JSON.stringify(metadata) + '}')
    const rest = Buffer.concat(this.tail)
    if (rest.length < end.length || !rest.subarray(rest.length - end.length).equals(end)) return null
    return this.hash.copy().update(rest.subarray(0, rest.length - end.length)).digest('hex')
  }
}

export type SealCheck =
  | { state: 'sealed'; slug: string } // made by this server for this organization, unchanged
  | { state: 'unsealed' } // no seal (before MBM-388), another server's seal, an edited label, or not read as a stream
  | { state: 'broken'; reason: string } // the data was changed after the backup was made

/** Checks a parsed backup's seal; `hasher` is the BackupHasher it was read through (none = not checkable) */
export function checkBackupSeal(backupData: any, hasher: BackupHasher | null): SealCheck {
  const meta = backupData?.metadata
  const seal = meta?.seal
  if (!seal?.hmac) return { state: 'unsealed' }
  if (!hasher) return { state: 'unsealed' }
  const slug = meta?.organization?.slug
  const recorded = meta?.checksums?.streamedData
  if (!slug || !recorded) return { state: 'broken', reason: 'the seal has no organization or checksum' }
  const actual = hasher.dataHash(meta)
  if (!actual || actual !== recorded) return { state: 'broken', reason: 'the data was changed after the backup was made' }
  const expected = sealOf(slug, recorded)
  const ok = expected.length === seal.hmac.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(seal.hmac)))
  // Another server's secret, or the organization changed in the file: can't be
  // trusted, so the same as no seal (removing the seal would give that anyway)
  if (!ok) return { state: 'unsealed' }
  return { state: 'sealed', slug }
}

export { UNSEALED_CONFIRMATION } from './backup-seal-phrase'
