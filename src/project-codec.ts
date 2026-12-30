import {discoverManifest, LoaderError, validateManifest, type Manifest} from './index.js';
import {verifySourceBuildArtifacts} from './source-build-record.js';
import type {ProjectJSON} from './project-data.js';
import {DEFAULT_ENTRY_BYTES, DEFAULT_PROJECT_JSON_BYTES, DEFAULT_TOTAL_BYTES} from './limits.js';

export interface ArchiveLimits {
    maxArchiveBytes?: number;
    maxTotalBytes?: number;
    maxEntryBytes?: number;
    maxProjectBytes?: number;
    maxEntries?: number;
    maxRatio?: number;
}
export interface ZipEntryMetadata {
    readonly name: string;
    readonly size: number;
    readonly crc: number;
    readonly directory: boolean;
}
interface ZipEntrySpan extends ZipEntryMetadata {
    readonly method: number;
    readonly offset: number;
    readonly compressedBytes: number;
}
export interface ZipArchive {
    file(name: string): unknown;
    file(name: string, bytes: Uint8Array, options?: {dir?: boolean; createFolders?: boolean}): unknown;
}
export interface ZipConstructor {
    new(): any;
    loadAsync(bytes: Uint8Array, options: {checkCRC32: boolean; createFolders: boolean}): Promise<any>;
}
export interface ProjectContext { readonly __projectContext?: never; }
export interface PreparedProject {
    readonly manifest: Manifest | null;
    readonly input: unknown;
    readonly context: ProjectContext | null;
    /** Explicitly saved palette and storage-only extensions that the VM cannot infer from blocks. */
    readonly savedExtensionIDs?: readonly string[];
    readonly originalArchive?: VerifiedProjectArchive;
    readonly vmArchive?: VerifiedProjectArchive;
}
/** A view of the verified ZIP for readers in the current load. Consumers must treat project as read-only. */
export interface VerifiedProjectArchive {
    readonly project: unknown;
    readonly projectBytes: number;
    readonly parserText?: string;
    openZip(): any;
}
export interface ProjectIO {
    readonly supportsSharedArchive?: true;
    prepare(input: unknown, options?: {signal?: AbortSignal; shareArchive?: boolean}): Promise<PreparedProject>;
    activate(context: ProjectContext | null): void;
    readonly embeddedReader: {
        read(path: string, options?: {signal?: AbortSignal; maxBytes?: number}): Promise<Uint8Array>;
        readData(id: string, options?: {signal?: AbortSignal; maxBytes?: number}): Promise<Uint8Array>;
    };
    /** Derive a save-only context with the requested extensions and their dependencies. */
    selectExtensions?(context: ProjectContext, ids: readonly string[]): ProjectContext;
    restoreJSON<T extends string | Record<string, unknown>>(json: T, context: ProjectContext | null): T;
    restoreFiles(files: Record<string, Uint8Array>, context: ProjectContext | null): Record<string, Uint8Array>;
    restoreArchive<T extends ZipArchive>(archive: T, context: ProjectContext | null): T;
    /**
     * A context like `context` whose Manifest carries `uri`, for the restore calls that follow.
     *
     * This is how a project whose Manifest has no address gets one when it is first saved, and
     * keeps it on every later save: the host holds on to the context this returns. The address
     * follows the same rule as the `uri` option of `prepareExtensionAddition` and
     * `prepareCatalogExtensionChanges` (`INVALID_PROJECT_URI` unless HTTPS without credentials or
     * fragment), and comes back normalized in the Manifest.
     *
     * An address the project already has is never replaced unless `replace` says so: a different
     * one is refused with `PROJECT_URI_CONFLICT`, and the same one returns `context` itself. The
     * context passed in is left as it was. A project with no Manifest (a `null` context) has no
     * address to carry, and is refused.
     */
    assignProjectURI(context: ProjectContext, uri: string, options?: {replace?: boolean}): ProjectContext;
}

/** The JSZip entry members the codec reads; the internal stream reports the actual inflated bytes. */
interface ZipEntryStream {
    on(event: 'data', listener: (chunk: Uint8Array) => void): ZipEntryStream;
    on(event: 'error', listener: (error: unknown) => void): ZipEntryStream;
    on(event: 'end', listener: () => void): ZipEntryStream;
    pause(): ZipEntryStream;
    resume(): ZipEntryStream;
}
interface ZipEntry {
    readonly name: string;
    readonly dir: boolean;
    internalStream(type: 'uint8array'): ZipEntryStream;
}
interface ProjectState {
    manifest: Manifest; project: ProjectJSON; files: Map<string, Uint8Array>;
    /** The last serialized project and what it became. A context never changes, so equal text has an equal result. */
    restored?: {json: string; result: string};
}
/** Longer projects are converted every time instead of being kept in memory. */
const MAX_REMEMBERED_JSON = 16_000_000;

const DEFAULTS = Object.freeze({maxArchiveBytes: DEFAULT_TOTAL_BYTES, maxTotalBytes: DEFAULT_TOTAL_BYTES,
    maxEntryBytes: DEFAULT_ENTRY_BYTES, maxProjectBytes: DEFAULT_PROJECT_JSON_BYTES, maxEntries: 4096, maxRatio: 1000});
const decoder = new TextDecoder('utf-8', {fatal: true});
const encoder = new TextEncoder();
/** The one carrier spelling this family writes, and the only one a standard host is given. */
export const DATA_CARRIER_PREFIX = 'data:text/javascript;base64,';
function fail(message: string): never { throw new LoaderError('INVALID_ARCHIVE', message); }
const cancelled = (signal?: AbortSignal) => { if (signal?.aborted) throw new LoaderError('CANCELLED', 'Project preparation cancelled'); };
const table = Uint32Array.from({length: 256}, (_, value) => {
    for (let i = 0; i < 8; i++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
});
function crcUpdate(crc: number, bytes: Uint8Array): number {
    for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
    return crc;
}
function safeName(name: string): string {
    if (!name || name.length > 512 || /[\\\u0000-\u001f\u007f:]/.test(name) || name.startsWith('/') ||
        name.split('/').some((part, index, all) => part === '.' || part === '..' || (!part && index !== all.length - 1))) fail('Unsafe ZIP entry path');
    return name;
}
function parseJSON(bytes: Uint8Array, limit: number, onText?: (text: string) => void): unknown {
    if (bytes.byteLength > limit) fail('Project JSON exceeds byte limit');
    try {
        const text = decoder.decode(bytes);
        const project = JSON.parse(text);
        onText?.(text);
        return project;
    }
    catch (error) { throw new LoaderError('INVALID_PROJECT', 'Project JSON is not valid UTF-8 JSON', undefined, error); }
}
function byteView(input: unknown): Uint8Array | null {
    if (input instanceof Uint8Array) return new Uint8Array(input);
    if (input instanceof ArrayBuffer) return new Uint8Array(input.slice(0));
    return null;
}

/** Validate the central directory before JSZip normalizes paths or inflates data. */
export function inspectZip(bytes: Uint8Array, options: ArchiveLimits = {}): Map<string, ZipEntryMetadata> {
    return new Map([...scanZip(bytes, options)].map(([key, {name, size, crc, directory}]) =>
        [key, Object.freeze({name, size, crc, directory})]));
}

function scanZip(bytes: Uint8Array, options: ArchiveLimits): Map<string, ZipEntrySpan> {
    const limits = {...DEFAULTS, ...options};
    for (const key of Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[]) if (!Number.isSafeInteger(limits[key]) || limits[key] < 1) throw new TypeError(`Invalid ${key}`);
    if (!(bytes instanceof Uint8Array) || bytes.length > limits.maxArchiveBytes || bytes.length < 22) fail('Invalid or oversized ZIP');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (offset: number) => view.getUint16(offset, true);
    const u32 = (offset: number) => view.getUint32(offset, true);
    let end = -1;
    for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset--) {
        if (u32(offset) === 0x06054b50 && offset + 22 + u16(offset + 20) === bytes.length) { end = offset; break; }
    }
    if (end < 0 || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) fail('Missing or multidisk ZIP directory');
    const count = u16(end + 10), length = u32(end + 12), start = u32(end + 16);
    if (count === 65535 || start === 0xffffffff || length === 0xffffffff || count > limits.maxEntries || start + length !== end) fail('Unsupported ZIP64 or invalid directory bounds');
    const entries = new Map<string, ZipEntrySpan>(), spans: [number, number][] = [];
    let cursor = start, total = 0;
    for (let i = 0; i < count; i++) {
        if (cursor + 46 > end || u32(cursor) !== 0x02014b50) fail('Invalid central directory entry');
        const flags = u16(cursor + 8), method = u16(cursor + 10), crc = u32(cursor + 16);
        const compressed = u32(cursor + 20), size = u32(cursor + 24), nameLength = u16(cursor + 28);
        const extraLength = u16(cursor + 30), commentLength = u16(cursor + 32), local = u32(cursor + 42);
        const next = cursor + 46 + nameLength + extraLength + commentLength;
        if (next > end || u16(cursor + 34) || flags & ~0x0808 || ![0, 8].includes(method) ||
            [compressed, size, local].includes(0xffffffff)) fail('Unsupported ZIP entry encoding, encryption, or compression');
        const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
        if (!(flags & 0x0800) && rawName.some(byte => byte > 127)) fail('Non-UTF8 ZIP names are unsupported');
        let name: string;
        try { name = safeName(decoder.decode(rawName)); } catch { fail('Invalid ZIP entry name'); }
        if (entries.has(name)) fail('Duplicate ZIP entry');
        let extra = cursor + 46 + nameLength;
        const extraEnd = extra + extraLength;
        while (extra < extraEnd) {
            if (extra + 4 > extraEnd) fail('Malformed ZIP extra field');
            const id = u16(extra), n = u16(extra + 2);
            if (id === 1 || id === 0x7075 || extra + 4 + n > extraEnd) fail('Unsupported ZIP64 or Unicode path override');
            extra += 4 + n;
        }
        if (size > limits.maxEntryBytes || size > Math.max(1, compressed) * limits.maxRatio || (total += size) > limits.maxTotalBytes) fail('ZIP expansion exceeds limits');
        if (local + 30 > start || u32(local) !== 0x04034b50 || u16(local + 6) !== flags || u16(local + 8) !== method) fail('Invalid local ZIP header');
        const localNameLength = u16(local + 26), localExtraLength = u16(local + 28);
        const data = local + 30 + localNameLength + localExtraLength;
        if (localNameLength !== nameLength || data + compressed > start ||
            bytes.subarray(local + 30, local + 30 + nameLength).some((byte, index) => byte !== rawName[index])) fail('Conflicting local ZIP header');
        if (!(flags & 8) && (u32(local + 14) !== crc || u32(local + 18) !== compressed || u32(local + 22) !== size)) fail('Conflicting local ZIP sizes');
        spans.push([local, data + compressed]);
        entries.set(name, {name, size, crc, directory: name.endsWith('/'), method, offset: data, compressedBytes: compressed});
        cursor = next;
    }
    if (cursor !== end) fail('Unexpected central directory bytes');
    spans.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][1]) fail('Overlapping ZIP entries');
    if (!entries.has('project.json') || entries.get('project.json')!.directory) fail('Missing project.json');
    return entries;
}

function boundedEntry(entry: ZipEntry, metadata: ZipEntryMetadata, signal?: AbortSignal): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        const stream = entry.internalStream('uint8array');
        let size = 0, crc = -1, done = false;
        const chunks: Uint8Array[] = [];
        const finish = (error: LoaderError | null) => {
            if (done) return;
            done = true;
            signal?.removeEventListener('abort', abort);
            if (error) { stream.pause(); reject(error); }
            else {
                const bytes = new Uint8Array(size);
                let offset = 0;
                for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
                resolve(bytes);
            }
        };
        const abort = () => finish(new LoaderError('CANCELLED', 'Project preparation cancelled'));
        signal?.addEventListener('abort', abort, {once: true});
        if (signal?.aborted) return abort();
        stream.on('data', chunk => {
            if (done) return;
            size += chunk.length;
            if (size > metadata.size) return finish(new LoaderError('INVALID_ARCHIVE', 'Actual ZIP expansion exceeds declared size'));
            crc = crcUpdate(crc, chunk);
            chunks.push(new Uint8Array(chunk));
        }).on('error', error => finish(new LoaderError('INVALID_ARCHIVE', 'ZIP decompression failed', undefined, error)))
            .on('end', () => finish(size !== metadata.size || ((crc ^ -1) >>> 0) !== metadata.crc ?
                new LoaderError('INVALID_ARCHIVE', 'ZIP size or CRC mismatch') : null)).resume();
    });
}

async function inflateLargeEntry(bytes: Uint8Array, metadata: ZipEntrySpan, signal?: AbortSignal) {
    if (metadata.method !== 8 || metadata.compressedBytes < 256 * 1024 || typeof DecompressionStream !== 'function') return;
    let inflater: DecompressionStream;
    try { inflater = new DecompressionStream('deflate-raw'); }
    catch { return; }

    const end = metadata.offset + metadata.compressedBytes;
    let offset = metadata.offset;
    const source = new ReadableStream<BufferSource>({
        pull(controller) {
            if (offset === end) return controller.close();
            const next = Math.min(offset + 16 * 1024, end);
            // Bound each write to the inflater even if the archive lied about its expansion.
            controller.enqueue(bytes.subarray(offset, next) as Uint8Array<ArrayBuffer>);
            offset = next;
        }
    });
    const reader = source.pipeThrough(inflater).getReader();
    const abort = () => { void reader.cancel().catch(() => {}); };
    signal?.addEventListener('abort', abort, {once: true});
    try {
        cancelled(signal);
        const output = new Uint8Array(metadata.size);
        let size = 0;
        let crc = -1;
        for (;;) {
            let chunk;
            try { chunk = await reader.read(); }
            catch {
                cancelled(signal);
                // Use the existing decoder for streams the native backend cannot read.
                return;
            }
            cancelled(signal);
            if (chunk.done) break;
            if (size + chunk.value.length > output.length) fail('Actual ZIP expansion exceeds declared size');
            output.set(chunk.value, size);
            size += chunk.value.length;
            crc = crcUpdate(crc, chunk.value);
        }
        if (size !== metadata.size || ((crc ^ -1) >>> 0) !== metadata.crc) fail('ZIP size or CRC mismatch');
        return output;
    } finally {
        signal?.removeEventListener('abort', abort);
        abort();
    }
}

/** ZIP implementation is injected; all manifest/archive policy remains in the core. */
export function createProjectIO({zip: Zip, ...options}: ArchiveLimits & {zip?: ZipConstructor} = {}): ProjectIO {
    const limits = {...DEFAULTS, ...options};
    for (const key of Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[]) if (!Number.isSafeInteger(limits[key]) || limits[key] < 1) throw new TypeError(`Invalid ${key}`);
    const contexts = new WeakMap<ProjectContext, ProjectState>();
    const archiveView = (project: unknown, text: string, files: Map<string, Uint8Array>, json: Uint8Array,
        rewritten = false): VerifiedProjectArchive =>
        Object.freeze({
            project,
            projectBytes: json.byteLength,
            // The Scratch parser strips escaped backspaces before parsing. Let it handle those archives.
            parserText: rewritten || /\\(?:b|u0008)/.test(text) ? text : undefined,
            openZip() {
                const archive = new Zip!();
                for (const [name, content] of files) {
                    // JSZip can return a view of stored bytes. Keep readers independent of the verified originals.
                    archive.file(name, name === 'project.json' ? json.slice() : content.slice(),
                        {dir: name.endsWith('/'), createFolders: false});
                }
                return archive;
            }
        });
    let active: ProjectContext | null = null;
    const get = (context: ProjectContext | null | undefined): ProjectState | null => {
        if (context === null || context === undefined) return null;
        const value = contexts.get(context);
        if (!value) throw new TypeError('Unknown project context');
        return value;
    };
    function merged(project: ProjectJSON, state: ProjectState): ProjectJSON {
        const result: ProjectJSON = {...state.project, ...project, turboWarpPlus: state.manifest};
        result.extensions = [...new Set([...(project.extensions || []), ...state.manifest.extensions.map(spec => spec.id)])];
        const originalURLs = state.project.extensionURLs || {};
        const urls = {...(project.extensionURLs || {})};
        for (const spec of state.manifest.extensions) {
            if (Object.hasOwn(originalURLs, spec.id)) urls[spec.id] = originalURLs[spec.id];
            else delete urls[spec.id];
        }
        result.extensionURLs = urls;
        return result;
    }
    // The GUI passes back its own serialized project, which has the shape prepare() emitted.
    function restoreJSON<T extends string | Record<string, unknown>>(json: T, context: ProjectContext | null): T {
        const state = get(context);
        if (!state) return json;
        if (typeof json === 'string') {
            // An editor serializes an unchanged project many times in a row while it converts a document.
            if (state.restored?.json === json) return state.restored.result as T;
            const result = JSON.stringify(merged(parseJSON(encoder.encode(json), limits.maxProjectBytes) as ProjectJSON, state));
            state.restored = json.length <= MAX_REMEMBERED_JSON ? {json, result} : undefined;
            return result as T;
        }
        return merged(json as ProjectJSON, state) as T;
    }
    return Object.freeze({
        supportsSharedArchive: true,
        async prepare(input: unknown, {signal, shareArchive = false}: {signal?: AbortSignal; shareArchive?: boolean} = {}): Promise<PreparedProject> {
            cancelled(signal);
            if ((typeof input === 'string' && input.length > limits.maxProjectBytes) ||
                ((input instanceof Uint8Array || input instanceof ArrayBuffer) && input.byteLength > limits.maxArchiveBytes)) {
                fail('Invalid or oversized project input');
            }
            let bytes: Uint8Array | null | undefined, project: unknown, files = new Map<string, Uint8Array>();
            let originalArchive: VerifiedProjectArchive | undefined;
            if (typeof input === 'string') project = parseJSON(encoder.encode(input), limits.maxProjectBytes);
            else if (input instanceof Blob) {
                if (input.size > limits.maxArchiveBytes) fail('Input exceeds byte limit');
                bytes = new Uint8Array(await input.arrayBuffer());
            } else bytes = byteView(input);
            if (bytes) {
                if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
                    const metadata = scanZip(bytes, limits);
                    if (!Zip || typeof Zip.loadAsync !== 'function') throw new TypeError('A compatible JSZip constructor is required');
                    const archive = await Zip.loadAsync(bytes, {checkCRC32: false, createFolders: false});
                    for (const [name, meta] of metadata) {
                        cancelled(signal);
                        const entry: ZipEntry | undefined = archive.files[name];
                        if (!entry || entry.name !== name || Boolean(entry.dir) !== meta.directory) fail('ZIP parser changed entry identity');
                        const native = shareArchive ? await inflateLargeEntry(bytes, meta, signal) : undefined;
                        const content = native ?? await boundedEntry(entry, meta, signal);
                        files.set(name, content);
                    }
                    // inspectZip guarantees a project.json entry, and every entry was read above.
                    const json = files.get('project.json')!;
                    // Review and the Scratch parser have their own UTF-8 and entry selection rules.
                    const shareable = shareArchive && !(json[0] === 0xef && json[1] === 0xbb && json[2] === 0xbf) &&
                        ![...files.keys()].some(name => /^[^/]+\/project\.json$/.test(name));
                    let text = '';
                    project = parseJSON(json, limits.maxProjectBytes, shareable ? value => { text = value; } : undefined);
                    if (shareable) originalArchive = archiveView(project, text, files, json);
                } else project = parseJSON(bytes, limits.maxProjectBytes);
            } else if (!project) {
                if (!input || typeof input !== 'object') throw new LoaderError('INVALID_PROJECT', 'Unsupported project input');
                project = parseJSON(encoder.encode(JSON.stringify(input)), limits.maxProjectBytes);
            }
            cancelled(signal);
            const manifest = discoverManifest(project);
            // discoverManifest has checked that this is a plain project object.
            const data = project as ProjectJSON;
            const info = data.turboWarpPlusProject as Record<string, unknown> | undefined;
            const saved = info?.schemaVersion === 1 && typeof info.includeUnusedExtensions === 'boolean' &&
                Array.isArray(data.extensions) ? {savedExtensionIDs: data.extensions.filter(id => typeof id === 'string')} : {};
            if (!manifest) return {manifest: null, input, context: null, ...saved,
                ...(originalArchive && {originalArchive, vmArchive: originalArchive})};
            if (data.extensions !== undefined && (!Array.isArray(data.extensions) || data.extensions.some(id => typeof id !== 'string'))) throw new LoaderError('INVALID_PROJECT', 'Project extensions must be an ID array');
            if (data.extensionURLs !== undefined && (!data.extensionURLs || typeof data.extensionURLs !== 'object' || Array.isArray(data.extensionURLs))) throw new LoaderError('INVALID_PROJECT', 'Project extensionURLs must be an object');
            for (const spec of manifest.extensions) if (spec.source.type === 'embedded-file' && !files.has(spec.source.path)) fail('Missing embedded extension entry');
            for (const spec of manifest.extensions) await verifySourceBuildArtifacts(spec,
                async path => files.get(path) ?? fail('Missing source build artifact'), signal);
            const context: ProjectContext = Object.freeze({});
            contexts.set(context, {manifest, project: data, files});
            const legacy: ProjectJSON = {...data};
            delete legacy.turboWarpPlus;
            const ids = new Set(manifest.extensions.map(spec => spec.id));
            // Keep requested IDs for the GUI registration hook; remove automatic URL loading.
            legacy.extensions = [...new Set([...(data.extensions || []), ...ids])];
            legacy.extensionURLs = {...(data.extensionURLs || {})};
            for (const id of ids) delete legacy.extensionURLs[id];
            let prepared: unknown;
            let vmArchive: VerifiedProjectArchive | undefined;
            if (files.size) {
                // Entries exist only when a ZIP was read, which required a ZIP implementation.
                const archive = new Zip!();
                for (const [name, content] of files) archive.file(name, content, {dir: name.endsWith('/'), createFolders: false});
                const text = JSON.stringify(legacy);
                archive.file('project.json', text);
                prepared = await archive.generateAsync({type: 'uint8array', compression: 'STORE'});
                if (originalArchive) vmArchive = archiveView(legacy, text, files, encoder.encode(text), true);
            } else prepared = typeof input === 'object' && !bytes && !(input instanceof Blob) ? legacy : JSON.stringify(legacy);
            cancelled(signal);
            return {manifest, input: prepared, context, ...saved, ...(originalArchive && {originalArchive, vmArchive})};
        },
        activate(context: ProjectContext | null) { get(context); active = context; },
        embeddedReader: Object.freeze({
            async read(path: string, {signal, maxBytes}: {signal?: AbortSignal; maxBytes?: number} = {}): Promise<Uint8Array> {
                cancelled(signal);
                const bytes = get(active)?.files.get(path);
                if (!bytes || bytes.length > (maxBytes ?? limits.maxEntryBytes)) fail('Missing or oversized embedded content');
                return new Uint8Array(bytes);
            },
            // The data carrier lives in the project document, under the extension's own ID,
            // because that is the one place a standard TurboWarp host looks. Decoding is not
            // evaluating: what comes back is bytes, verified against the digest like any other.
            async readData(id: string, {signal, maxBytes}: {signal?: AbortSignal; maxBytes?: number} = {}): Promise<Uint8Array> {
                cancelled(signal);
                const carrier = get(active)?.project.extensionURLs?.[id];
                if (typeof carrier !== 'string' || !carrier.startsWith(DATA_CARRIER_PREFIX)) fail('Missing embedded data carrier');
                const encoded = carrier.slice(DATA_CARRIER_PREFIX.length);
                // Reject before allocating: base64 holds 3 bytes for every 4 characters.
                if (encoded.length / 4 * 3 > (maxBytes ?? limits.maxEntryBytes) + 2) fail('Missing or oversized embedded content');
                let binary: string;
                try { binary = atob(encoded); } catch { fail('Embedded data carrier is not base64'); }
                const bytes = new Uint8Array(binary.length);
                for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
                if (bytes.length > (maxBytes ?? limits.maxEntryBytes)) fail('Missing or oversized embedded content');
                return bytes;
            }
        }),
        selectExtensions(context: ProjectContext, ids: readonly string[]) {
            const state = get(context)!;
            const keep = new Set(ids);
            // Validated manifests are in dependency-first order.
            const specs = state.manifest.extensions;
            for (let index = specs.length - 1; index >= 0; index--) {
                const spec = specs[index]!;
                if (keep.has(spec.id)) for (const id of spec.dependencies) keep.add(id);
            }
            const extensions = specs.filter(spec => keep.has(spec.id));
            if (extensions.length === specs.length) return context;
            const files = new Map(state.files);
            const paths = (spec: typeof specs[number]) => [
                ...(spec.source.type === 'embedded-file' ? [spec.source.path] : []),
                ...(spec.build?.artifacts.map(artifact => artifact.path) ?? [])
            ];
            const shared = new Set(extensions.flatMap(paths));
            for (const spec of specs) {
                if (!keep.has(spec.id)) for (const path of paths(spec)) if (!shared.has(path)) files.delete(path);
            }
            const next = Object.freeze({});
            contexts.set(next, {manifest: {...state.manifest, extensions}, project: state.project, files});
            return next;
        },
        restoreJSON,
        restoreFiles(files: Record<string, Uint8Array>, context: ProjectContext | null): Record<string, Uint8Array> {
            const state = get(context);
            if (!state) return files;
            const result = {...files};
            for (const [name, bytes] of state.files) if (name !== 'project.json' && (!Object.hasOwn(result, name) || name.startsWith('extensions/'))) Object.defineProperty(result, name, {value: new Uint8Array(bytes), writable: true, configurable: true, enumerable: true});
            if (!(result['project.json'] instanceof Uint8Array)) throw new TypeError('Serialized files need project.json bytes');
            result['project.json'] = encoder.encode(restoreJSON(decoder.decode(result['project.json']), context));
            return result;
        },
        restoreArchive<T extends ZipArchive>(archive: T, context: ProjectContext | null): T {
            const state = get(context);
            if (!state) return archive;
            // The GUI toJSON hook has already restored project.json synchronously.
            for (const [name, bytes] of state.files) if (name !== 'project.json' && (!archive.file(name) || name.startsWith('extensions/'))) archive.file(name, new Uint8Array(bytes), {dir: name.endsWith('/'), createFolders: false});
            return archive;
        },
        assignProjectURI(context: ProjectContext, uri: string, {replace = false}: {replace?: boolean} = {}): ProjectContext {
            const state = get(context);
            if (!state) throw new TypeError('A project without a manifest has no address to assign');
            // The one address rule, through the one place that applies it.
            const address = validateManifest({schemaVersion: 1, uri, extensions: []}).uri!;
            const current = state.manifest.uri;
            if (current === address) return context;
            // Saying nothing keeps the address a project has; replacing it has to be asked for.
            if (current !== undefined && replace !== true) {
                throw new LoaderError('PROJECT_URI_CONFLICT', 'This project already has a different address');
            }
            const manifest: Manifest = Object.freeze({schemaVersion: state.manifest.schemaVersion, uri: address, extensions: state.manifest.extensions});
            const next: ProjectContext = Object.freeze({});
            contexts.set(next, {manifest, project: state.project, files: state.files});
            return next;
        }
    });
}
