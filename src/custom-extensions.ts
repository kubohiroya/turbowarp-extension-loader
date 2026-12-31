// SPDX-License-Identifier: MPL-2.0
import {LoaderError, validateManifest, withFetchRetry, type ExecutionMode, type FetchRetryOptions, type Manifest} from './index.js';
import {createProjectIO, type ArchiveLimits, type ZipConstructor} from './project-codec.js';
import {readPreparedProject} from './project-data.js';
import {DEFAULT_ENTRY_BYTES, DEFAULT_LOADER_LIMITS} from './limits.js';

export interface PinCustomExtensionsOptions {
    zip: ZipConstructor;
    archiveOptions?: ArchiveLimits;
    fetchImpl?: typeof fetch;
    /** How the project ran each extension. An SB3 does not record it; the default is what the standard Packager does. */
    execution?(id: string): ExecutionMode;
    onRetry?: FetchRetryOptions['onRetry'];
    signal?: AbortSignal;
}
/** Names the extension and its address, which is what the author can act on. */
export type CustomExtensionError = LoaderError & {readonly url: string};
const unavailable = (id: string, url: string, message: string, cause?: unknown): CustomExtensionError =>
    Object.assign(new LoaderError('CUSTOM_EXTENSION_UNAVAILABLE', message, id, cause), {url});

/** An address a Manifest can record as the origin of embedded bytes; any other is left out. */
function originOf(value: string): {url?: string} {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.hash && value.length <= 4096 ? {url: url.href} : {};
    } catch { return {}; }
}

/**
 * Pin the custom extensions of a project copy that is about to be packaged: fetch what each URL in
 * `extensionURLs` serves now, embed those bytes and list them in the Plus Manifest by digest. The
 * Loader then asks for approval and runs them like any other Plus extension, when the HTML is
 * generated and again when it is opened. Nothing is evaluated or approved here.
 *
 * Unlike a Manifest source, a custom URL promises no particular bytes, so a redirect is followed as
 * the editor does.
 */
export async function pinCustomExtensions(input: unknown, {zip: Zip, archiveOptions, fetchImpl = globalThis.fetch,
    execution = () => 'unsandboxed', onRetry, signal}: PinCustomExtensionsOptions): Promise<Uint8Array> {
    const io = createProjectIO({zip: Zip, ...archiveOptions});
    const {project, files} = await readPreparedProject(await io.prepare(input, {signal}), io, Zip);
    const manifest = project.turboWarpPlus as Manifest | undefined;
    const known = new Set((manifest?.extensions ?? []).map(({id}) => id));
    const urls = new Map<string, string>();
    for (const [id, url] of Object.entries(project.extensionURLs ?? {})) {
        // A Plus source wins over a URL left beside it, as when the project is opened.
        if (known.has(id)) continue;
        if (typeof url !== 'string') throw unavailable(id, '', 'The extension has no usable address');
        const shared = urls.get(url);
        if (shared !== undefined) throw unavailable(id, url, `The same code registers ${shared} and ${id}; only one extension per file can be packaged`);
        urls.set(url, id);
    }
    const port = withFetchRetry({async fetch(url, {signal: requestSignal, maxBytes}) {
        const response = await fetchImpl(url, {signal: requestSignal, credentials: 'omit', referrerPolicy: 'no-referrer'});
        if (!response.ok) throw new LoaderError('FETCH_FAILED', `HTTP ${response.status}`, undefined, Object.freeze({status: response.status}));
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (!bytes.length || bytes.length > maxBytes) throw new LoaderError('INVALID_BYTES', 'The file is empty or too large');
        return {bytes, finalURL: response.url, redirects: []};
    }}, {onRetry});
    const added = await Promise.all([...urls].map(async ([url, id]) => {
        const timeout = AbortSignal.timeout(DEFAULT_LOADER_LIMITS.timeoutMs);
        try {
            const bytes = new Uint8Array((await port.fetch(url, {maxBytes: DEFAULT_ENTRY_BYTES, signal: signal ? AbortSignal.any([signal, timeout]) : timeout})).bytes);
            const mode = execution(id);
            // Parsing does not run the code. The runtime runs it as a strict function body, so a file
            // that only parses as a sloppy script would otherwise stop the finished HTML.
            if (mode === 'unsandboxed') new Function('Scratch', `"use strict";\n${new TextDecoder('utf-8', {fatal: true}).decode(bytes)}`);
            const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
            const path = `extensions/${id}-${sha256}.js`;
            const spec = {id, execution: mode, sha256, source: {type: 'embedded-file' as const, path, ...originOf(url)}};
            validateManifest({schemaVersion: 1, extensions: [spec]});
            return {spec, bytes};
        } catch (cause) {
            if (signal?.aborted) throw new LoaderError('CANCELLED', 'Package preparation cancelled', id, cause);
            throw unavailable(id, url, cause instanceof Error ? cause.message : String(cause), cause);
        }
    }));
    for (const {spec, bytes} of added) files[spec.source.path] = bytes;
    project.turboWarpPlus = validateManifest({schemaVersion: 1, ...manifest,
        extensions: [...manifest?.extensions ?? [], ...added.map(({spec}) => spec)]});
    project.extensionURLs = {};
    files['project.json'] = new TextEncoder().encode(JSON.stringify(project));
    const archive = new Zip();
    for (const [path, bytes] of Object.entries(files)) archive.file(path, bytes, {dir: path.endsWith('/'), createFolders: false});
    return archive.generateAsync({type: 'uint8array', compression: 'STORE'});
}

/** The custom extensions of a project that its Manifest does not already pin. */
export function customExtensions(project: unknown): string[] {
    const {extensionURLs, turboWarpPlus} = (project ?? {}) as {extensionURLs?: unknown; turboWarpPlus?: Partial<Manifest>};
    if (!extensionURLs || typeof extensionURLs !== 'object') return [];
    const pinned = new Set((Array.isArray(turboWarpPlus?.extensions) ? turboWarpPlus.extensions : []).map(spec => spec?.id));
    return Object.keys(extensionURLs).filter(id => !pinned.has(id));
}
