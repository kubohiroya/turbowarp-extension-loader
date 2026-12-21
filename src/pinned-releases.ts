// SPDX-License-Identifier: MPL-2.0
import {createFetchPort, type FetchPort} from './index.js';
import {DEFAULT_ENTRY_BYTES} from './limits.js';
import type {CatalogEntry} from './catalog-trust.js';

export type ReleaseCode = {
    source?: {type: string; url?: string}; actualSHA256: string; id?: string; execution?: string; sha256?: string;
};
export type ReleasePolicy = {scope: string; fetcher?: FetchPort};
const exact = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[a-z0-9-]+\/turbowarp-[a-z0-9-]+)@(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\/((?:[\w.-]+\/)*[\w.-]+\.js)$/u;
const route = (url: string, scope: string) => {
    const match = exact.exec(url);
    if (!match || !match[1].startsWith(scope + '/') || new URL(url).href !== url) return;
    return {pkg: match[1], key: match[1] + '/' + match[2]};
};

// Only the host's parsed catalog defines the package, entry point, extension ID and execution policy.
// A project may choose an exact release of that entry, but cannot nominate a new entry point.
export function releaseVerifier(entries: readonly CatalogEntry[], policy: ReleasePolicy, timeoutMs: number) {
    const routes = new Map<string, CatalogEntry>();
    const current = new Map<string, {id: string; sha256: string}>();
    const fetcher = policy.fetcher ?? createFetchPort();
    const verified = new Map<string, Promise<string>>();
    for (const entry of entries) {
        for (const {url, sha256} of [entry, ...(entry.variants ?? [])]) {
            const path = route(url, policy.scope);
            if (!entry.id || !sha256) continue;
            // Preserve explicit catalog approvals. Only exact npm paths can authorize another version.
            if (entry.metadata?.package?.startsWith(policy.scope + '/') && path?.pkg !== entry.metadata.package) continue;
            if (current.has(url)) throw new Error('Ambiguous catalog URL');
            current.set(url, {id: entry.id, sha256});
            if (!path || path.pkg !== entry.metadata?.package) continue;
            if (routes.has(path.key)) throw new Error('Ambiguous release entry point');
            routes.set(path.key, entry);
        }
    }

    // A project hash (including one on a cache hit) cannot establish provenance on its own.
    const read = async (url: string) => {
        const result = await fetcher.fetch(url, {signal: AbortSignal.timeout(timeoutMs), maxBytes: DEFAULT_ENTRY_BYTES});
        if (result.redirects.length || result.finalURL !== url || !result.bytes.length || result.bytes.length > DEFAULT_ENTRY_BYTES) {
            throw new Error('Invalid release response');
        }
        const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(result.bytes));
        return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    };

    return async (url: string, code: ReleaseCode) => {
        if (!code.id || !/^[a-f0-9]{64}$/u.test(code.actualSHA256) ||
            (code.sha256 !== undefined && code.sha256 !== code.actualSHA256) ||
            (code.execution !== 'sandboxed' && code.execution !== 'unsandboxed')) return false;
        const listed = current.get(url);
        if (listed) return listed.id === code.id && listed.sha256 === code.actualSHA256;
        const path = route(url, policy.scope);
        const entry = path && routes.get(path.key);
        if (!entry || code.id !== entry.id) return false;
        if (code.execution === 'unsandboxed' && entry.metadata?.unsandboxed !== 'required') return false;
        try {
            if (!verified.has(url)) {
                if (verified.size >= 128) verified.delete(verified.keys().next().value!);
                verified.set(url, read(url));
            }
            return await verified.get(url) === code.actualSHA256;
        } catch {
            verified.delete(url);
            return false;
        }
    };
}
