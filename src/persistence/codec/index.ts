/** Codec: document model ⇄ file bytes (UTF-8 JSON, optionally in an encrypted envelope). */
import type { DocModel } from '@/domain/model';
import { parseDocument, type LoadResult } from '@/domain/schema/document';
import type { IntegrityIssue } from '@/domain/schema/integrity';
import { describeLoadError, type LoadError } from '@/domain/schema/loadError';
import { encryptFile, type EncryptionInfo } from './crypto';
import { decodeText, encodeText, serializeModel } from './serialize';

export function decodeDocument(bytes: Uint8Array): LoadResult {
  return parseDocument(decodeText(bytes));
}

export function encodeDocument(model: DocModel): Uint8Array {
  return encodeText(serializeModel(model));
}

export interface EncodeOptions {
  /** Encrypts the result. */
  encryption?: EncryptionInfo | null;
  /** Checks that the result can be opened again, and throws if it can't. */
  validate?: boolean;
}

export async function encodeForStorage(
  model: DocModel,
  { encryption, validate }: EncodeOptions,
): Promise<Uint8Array> {
  const text = serializeModel(model);
  if (validate) {
    const result = parseDocument(text);
    if (!result.ok) throw new Error(describeInvalid(text, result.error));
    if (result.repairs.length > 0) throw new Error(describeRepairs(result.repairs));
  }
  const plain = encodeText(text);
  return encryption ? encryptFile(plain, model.meta.fileId, encryption) : plain;
}

/** Explains why a document can't be saved, naming the items at fault. */
function describeInvalid(text: string, error: LoadError): string {
  const details =
    error.kind === 'invalid-schema'
      ? error.issues.map((issue) => {
          const item = nameAt(JSON.parse(text), issue.slice(0, issue.indexOf(':')).split('.'));
          return item ? `“${item}”: ${issue}` : issue;
        })
      : [describeLoadError(error)];
  return [
    'The file wasn’t written, because it couldn’t be opened again with this data. Your edits are still kept in this browser.',
    ...details.slice(0, 5),
  ].join('\n');
}

/** Explains that a document would only open again with some of its data changed. */
function describeRepairs(repairs: readonly IntegrityIssue[]): string {
  return [
    'The file wasn’t written, because these values would be changed when it is opened again. Your edits are still kept in this browser.',
    ...repairs.slice(0, 5).map((r) => r.message),
  ].join('\n');
}

/** Name of the innermost named thing on a path into the file (e.g. a payee). */
function nameAt(value: unknown, path: string[]): string | null {
  let name: string | null = null;
  for (const key of path) {
    if (typeof value !== 'object' || value === null) break;
    value = (value as Record<string, unknown>)[key];
    if (typeof value !== 'object' || value === null) break;
    const { name: named, payee } = value as { name?: unknown; payee?: unknown };
    const label = [named, payee].find((v) => typeof v === 'string' && v !== '');
    if (typeof label === 'string') name = label.length > 60 ? `${label.slice(0, 60)}…` : label;
  }
  return name;
}

export interface FileHeader {
  fileId: string | null;
  revision: number | null;
  savedAt: string | null;
}

/** Reads just the identifying metadata of a file (for conflict checks), without validating it. */
export function peekHeader(bytes: Uint8Array): FileHeader {
  try {
    const raw = JSON.parse(decodeText(bytes)) as { meta?: Record<string, unknown> };
    const meta = raw.meta ?? {};
    return {
      fileId: typeof meta.fileId === 'string' ? meta.fileId : null,
      revision: typeof meta.revision === 'number' ? meta.revision : null,
      savedAt: typeof meta.savedAt === 'string' ? meta.savedAt : null,
    };
  } catch {
    return { fileId: null, revision: null, savedAt: null };
  }
}
