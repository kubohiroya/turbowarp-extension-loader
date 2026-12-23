// SPDX-License-Identifier: MPL-2.0
import type {FetchPort} from './index.js';

const METADATA = 'https://data.jsdelivr.com/v1/packages/npm/';
const exact = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const script = /^\/(?:[\w.-]+\/)*[\w.-]+\.js$/u;
const MAX_VERSIONS = 256;
const BATCH = 8;
const MAX_METADATA_BYTES = 4 * 1024 * 1024;

const hex = (base64: unknown) => {
    if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/]{43}=$/u.test(base64)) return undefined;
    return Array.from(atob(base64), c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
};

/**
 * Find a script with this SHA-256 in the published versions of a package.
 *
 * The answer is a hint, never a permission: the caller still fetches the address and compares the
 * bytes. Published versions never change, so each file list is read once. Newest versions are asked
 * first, because a project usually carries a recent one.
 * @returns The exact npm address, or undefined when no version matches or the lists cannot be read.
 */
export function releaseLocator(fetcher: FetchPort, timeoutMs: number) {
    const lists = new Map<string, Promise<unknown>>();
    const read = (address: string, signal: AbortSignal) => {
        let list = lists.get(address);
        if (!list) {
            list = fetcher.fetch(address, {signal, maxBytes: MAX_METADATA_BYTES}).then(result => {
                if (result.redirects.length || result.finalURL !== address) throw new Error('Invalid release list');
                return JSON.parse(new TextDecoder().decode(result.bytes)) as unknown;
            });
            lists.set(address, list);
            list.catch(() => lists.delete(address));
        }
        return list;
    };
    const find = async (pkg: string, sha256: string) => {
        // One deadline for the whole search, so a slow host delays the question rather than hiding it.
        const signal = AbortSignal.timeout(timeoutMs);
        const {versions} = await read(METADATA + pkg, signal) as {versions?: {version?: unknown}[]};
        if (!Array.isArray(versions)) return undefined;
        const published = versions.map(item => item?.version)
            .filter((version): version is string => typeof version === 'string' && exact.test(version)).slice(0, MAX_VERSIONS);
        for (let start = 0; start < published.length; start += BATCH) {
            const batch = published.slice(start, start + BATCH);
            const matches = await Promise.all(batch.map(async version => {
                // A version whose list cannot be read is skipped; another may still match.
                try {
                    const {files} = await read(`${METADATA}${pkg}@${version}?structure=flat`, signal) as
                        {files?: {name?: unknown; hash?: unknown}[]};
                    const file = Array.isArray(files) ? files.find(item => typeof item?.name === 'string' &&
                        script.test(item.name) && hex(item.hash) === sha256) : undefined;
                    return file?.name as string | undefined;
                } catch {
                    return undefined;
                }
            }));
            const index = matches.findIndex(Boolean);
            if (index !== -1) return `https://cdn.jsdelivr.net/npm/${pkg}@${batch[index]}${matches[index]}`;
            if (signal.aborted) return undefined;
        }
        return undefined;
    };
    const found = new Map<string, Promise<string | undefined>>();
    return (pkg: string, sha256: string): Promise<string | undefined> => {
        const key = `${pkg}#${sha256}`;
        let answer = found.get(key);
        if (!answer) {
            answer = find(pkg, sha256).catch(() => undefined);
            found.set(key, answer);
            // Keep only a match: a new release or a recovered network can change a miss.
            void answer.then(url => url ?? found.delete(key));
        }
        return answer;
    };
}
