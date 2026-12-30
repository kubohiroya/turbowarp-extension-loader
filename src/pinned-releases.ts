// SPDX-License-Identifier: MPL-2.0
import {createFetchPort, type FetchPort} from './index.js';
import {DEFAULT_ENTRY_BYTES} from './limits.js';
import {releaseLocator} from './release-locator.js';
import type {CatalogEntry} from './catalog-trust.js';

export type ReleaseCode = {
    source?: {type: string; url?: string}; actualSHA256: string; id?: string; execution?: string; sha256?: string;
};
export type ReleasePolicy = {scope: string; fetcher?: FetchPort};
/** An official extension the catalog vouches for, whether or not it can be installed today. */
export type OfficialExtension = {id: string; package: string};
const exact = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[a-z0-9-]+\/turbowarp-[a-z0-9-]+)@(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\/((?:[\w.-]+\/)*[\w.-]+\.js)$/u;
const route = (url: string, scope: string) => {
    const match = exact.exec(url);
    if (!match || !match[1].startsWith(scope + '/') || new URL(url).href !== url) return;
    return {pkg: match[1], key: match[1] + '/' + match[2]};
};

/** The extension ID a build states in its leading comment. The build itself is never run. */
const declaredID = (bytes: Uint8Array): string | undefined => {
    const source = new TextDecoder().decode(bytes.subarray(0, 16384)).replace(/^\uFEFF/u, '');
    for (const line of source.split('\n')) {
        const text = line.trim();
        if (text && !text.startsWith('//')) return undefined;
        const id = /^\/\/\s*ID:\s*([a-zA-Z0-9]+)\s*$/iu.exec(text);
        if (id) return id[1];
    }
    return undefined;
};

/**
 * The family's one rule: an official extension opens without a question unless its version was
 * revoked. Official means published to npm by a package the host's catalog names for that
 * extension ID. The version, the build and how the project runs it make no difference; the caller
 * has already refused revoked bytes. A project cannot nominate a package, and its own hash or ID
 * never establishes provenance: the published bytes do.
 */
export function releaseVerifier(entries: readonly CatalogEntry[], policy: ReleasePolicy, timeoutMs: number,
    official: readonly OfficialExtension[] = []) {
    const packages = new Map<string, Set<string>>();
    const paths = new Map<string, string>();
    const current = new Map<string, {id: string; sha256: string}>();
    const fetcher = policy.fetcher ?? createFetchPort();
    const verified = new Map<string, Promise<{sha256: string; id?: string}>>();
    const locate = releaseLocator(fetcher, timeoutMs);
    const allow = (id: string, pkg: string) => {
        if (pkg.startsWith(policy.scope + '/')) packages.set(pkg, (packages.get(pkg) ?? new Set()).add(id));
    };
    for (const {id, package: pkg} of official) allow(id, pkg);
    for (const entry of entries) {
        for (const {url, sha256} of [entry, ...(entry.variants ?? [])]) {
            const path = route(url, policy.scope);
            if (!entry.id || !sha256) continue;
            // Preserve explicit catalog approvals. Only exact npm paths can authorize another version.
            if (entry.metadata?.package?.startsWith(policy.scope + '/') && path?.pkg !== entry.metadata.package) continue;
            if (current.has(url)) throw new Error('Ambiguous catalog URL');
            current.set(url, {id: entry.id, sha256});
            if (!path || path.pkg !== entry.metadata?.package) continue;
            if (paths.has(path.key)) throw new Error('Ambiguous release entry point');
            paths.set(path.key, entry.id);
            allow(entry.id, path.pkg);
        }
    }

    const read = async (url: string) => {
        const result = await fetcher.fetch(url, {signal: AbortSignal.timeout(timeoutMs), maxBytes: DEFAULT_ENTRY_BYTES});
        if (result.redirects.length || result.finalURL !== url || !result.bytes.length || result.bytes.length > DEFAULT_ENTRY_BYTES) {
            throw new Error('Invalid release response');
        }
        const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(result.bytes));
        return {sha256: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join(''),
            id: declaredID(result.bytes)};
    };
    /** What an official package published at this exact address: its digest and extension ID. */
    const published = async (url: string) => {
        const path = route(url, policy.scope);
        const ids = path && packages.get(path.pkg);
        if (!ids) return undefined;
        try {
            if (!verified.has(url)) {
                if (verified.size >= 128) verified.delete(verified.keys().next().value!);
                verified.set(url, read(url));
            }
            const build = (await verified.get(url))!;
            // A path the catalog lists says whose build it is; any other build must say so itself.
            const id = paths.get(path.key) ?? build.id;
            return id !== undefined && ids.has(id) ? {id, sha256: build.sha256} : undefined;
        } catch {
            verified.delete(url);
            return undefined;
        }
    };

    const wellFormed = (code: ReleaseCode) => Boolean(code.id) && /^[a-f0-9]{64}$/u.test(code.actualSHA256) &&
        (code.sha256 === undefined || code.sha256 === code.actualSHA256) &&
        (code.execution === 'sandboxed' || code.execution === 'unsandboxed');
    const isPackageOf = (url: string, id: string) => {
        const path = route(url, policy.scope);
        return Boolean(path && packages.get(path.pkg)?.has(id));
    };

    const verify = async (url: string, code: ReleaseCode) => {
        if (!wellFormed(code)) return false;
        const listed = current.get(url);
        if (listed) return listed.id === code.id && listed.sha256 === code.actualSHA256;
        if (!isPackageOf(url, code.id!)) return false;
        const build = await published(url);
        return build?.id === code.id && build?.sha256 === code.actualSHA256;
    };

    /**
     * The address an official package published exactly this code at, for code a project carries
     * itself; undefined when it is no published release of that extension.
     * Embedded code names no address, so the published file lists say which release to compare it
     * with. They only choose the address: the bytes served there decide, exactly as for a remote.
     */
    const locateEmbedded = async (code: ReleaseCode): Promise<string | undefined> => {
        if (!wellFormed(code)) return undefined;
        for (const [pkg, ids] of packages) {
            if (!ids.has(code.id!)) continue;
            const url = await locate(pkg, code.actualSHA256);
            if (url && await verify(url, code)) return url;
        }
        return undefined;
    };
    return {verify, locateEmbedded, published};
}
