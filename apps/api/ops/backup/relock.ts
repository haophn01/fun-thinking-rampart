import { open } from 'node:fs/promises';
import { BackupError, HEADER_BYTES, decodeHeader, fixedHash, type BackupHeader } from './format';

/** A backup's header as read, with what reading it further needs. */
export interface BackupHeaderRead {
  header: BackupHeader;
  /** SHA-256 of the fixed part as canonical JSON. */
  fixedHash: Buffer;
  /** The file's size. */
  bytes: number;
}

/**
 * Reads only `path`'s header block and checks it
 * (`decodeHeader`). A file shorter than its header is `backup_damaged`.
 */
export async function readBackupHeader(path: string): Promise<BackupHeaderRead> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const block = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(block, 0, HEADER_BYTES, 0);
    if (bytesRead !== HEADER_BYTES) {
      throw new BackupError('backup_damaged', 'the file is shorter than its header');
    }
    const header = decodeHeader(block);
    return { header, fixedHash: fixedHash(header.fixed), bytes: size };
  } finally {
    await handle.close();
  }
}
