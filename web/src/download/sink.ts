import type { OutputFormat } from '@core/types';

/** Where an export writes. Nothing is visible to the user before `finish`. */
export interface Sink {
  write(text: string): Promise<void>;
  finish(): Promise<void>;
  discard(): Promise<void>;
}

const MIME: Record<OutputFormat, string> = {
  csv: 'text/csv',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
};

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The browser reads the blob after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Keeps the file in browser-managed blobs, then hands it over as an ordinary download. */
export function blobSink(name: string, format: OutputFormat): Sink {
  let parts: Blob[] = [];
  return {
    async write(text) {
      if (text) parts.push(new Blob([text]));
    },
    async finish() {
      saveBlob(new Blob(parts, { type: MIME[format] }), name);
      parts = [];
    },
    async discard() {
      parts = [];
    },
  };
}

interface WritableFile {
  write(data: string): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}
interface FileHandle {
  createWritable(): Promise<WritableFile>;
}
interface DirectoryHandle {
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileHandle>;
}
interface FilePickers {
  showSaveFilePicker?: (options: {
    suggestedName: string;
  }) => Promise<FileHandle>;
  showDirectoryPicker?: (options: {
    mode: 'readwrite';
  }) => Promise<DirectoryHandle>;
}
const pickers = (): FilePickers => window as unknown as FilePickers;
export const canWriteToDisk = (): boolean =>
  !!pickers().showSaveFilePicker && !!pickers().showDirectoryPicker;

/** The browser writes to a temporary file and replaces the destination on close. */
function diskSink(open: () => Promise<FileHandle>): Sink {
  let file: WritableFile | undefined;
  return {
    async write(text) {
      file ??= await (await open()).createWritable();
      if (text) await file.write(text);
    },
    async finish() {
      await file?.close();
      file = undefined;
    },
    async discard() {
      await file?.abort();
      file = undefined;
    },
  };
}

/** A name that is free in the folder: an export never replaces a file unasked. */
async function freeFile(
  directory: DirectoryHandle,
  name: string,
): Promise<FileHandle> {
  const dot = name.lastIndexOf('.');
  for (let copy = 0; ; copy++) {
    const candidate = copy
      ? `${name.slice(0, dot)} (${copy})${name.slice(dot)}`
      : name;
    try {
      await directory.getFileHandle(candidate);
    } catch (error) {
      if ((error as DOMException).name === 'NotFoundError')
        return directory.getFileHandle(candidate, { create: true });
      // A folder of that name: try the next one.
      if ((error as DOMException).name !== 'TypeMismatchError') throw error;
    }
  }
}

/**
 * Asks where to save, and must therefore be called from a click.
 * Returns undefined when the user closes the picker.
 */
export async function pickDiskSinks(
  names: string[],
): Promise<Sink[] | undefined> {
  try {
    if (names.length === 1) {
      const handle = await pickers().showSaveFilePicker!({
        suggestedName: names[0],
      });
      return [diskSink(async () => handle)];
    }
    const directory = await pickers().showDirectoryPicker!({
      mode: 'readwrite',
    });
    return names.map((name) => diskSink(() => freeFile(directory, name)));
  } catch (error) {
    if ((error as DOMException).name === 'AbortError') return undefined;
    throw error;
  }
}
