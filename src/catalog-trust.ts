// SPDX-License-Identifier: MPL-2.0
import {releaseVerifier, type OfficialExtension, type ReleasePolicy, type ReleaseCode} from './pinned-releases.js';
export interface CatalogEntry {
    id?: string;
    metadata?: {package?: string; unsandboxed?: string};
    url: string;
    sha256?: string;
    variants?: readonly {url: string; sha256: string}[];
}
export interface CatalogTrustOptions {
    readCatalog(signal: AbortSignal): Promise<unknown>;
    parseCatalog(data: unknown): readonly CatalogEntry[];
    timeoutMs?: number;
    releases?: ReleasePolicy;
}
interface CatalogSnapshot {
    revoked: Set<string>;
    releases?: ReturnType<typeof releaseVerifier>;
    urls: Set<string>;
    digests: Map<string, string>;
    /** `id#sha256` to the address the catalog lists those bytes at. */
    listedBy: Map<string, string>;
    listedDigests: Set<string>;
}
type CatalogCode = ReleaseCode;
const empty: CatalogSnapshot = Object.freeze({
    revoked: new Set<string>(), urls: new Set<string>(), digests: new Map<string, string>(), listedBy: new Map<string, string>(), listedDigests: new Set<string>()
});

/** The pause before the catalog's one repeated read: the first pause extension downloads use too. */
const RETRY_DELAY_MS = 400;

/**
 * Read once more after a failed read. One dropped request would otherwise ask about official
 * extensions as if they were unknown. Both reads and the pause share the caller's deadline.
 */
const readTwice = async (readCatalog: CatalogTrustOptions['readCatalog'], signal: AbortSignal) => {
    try {
        return await readCatalog(signal);
    } catch (error) {
        if (signal.aborted) throw error;
        await new Promise<void>((resolve, reject) => {
            const stop = () => {
                clearTimeout(timer);
                reject(error);
            };
            const timer = setTimeout(() => {
                signal.removeEventListener('abort', stop);
                resolve();
            }, RETRY_DELAY_MS);
            signal.addEventListener('abort', stop, {once: true});
        });
        return readCatalog(signal);
    }
};

export const createTrustedCatalog = ({
    readCatalog,
    parseCatalog,
    releases,
    timeoutMs = 15000
}: CatalogTrustOptions) => {
    let pending: Promise<CatalogSnapshot> | null = null;
    // The digests the catalog lists, filled each time it is read and kept between reads: the
    // editor's cache files these as shared (no one project's), and reads this set at each write.
    const listedDigests = new Set<string>();
    const reviews = new WeakMap<object, {id: string; execution: string; sha256: string}>();
    const load = () => {
        if (!pending) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            pending = Promise.resolve()
                .then(() => readTwice(readCatalog, controller.signal))
                .then(data => {
                    const urls = new Set<string>();
                    const digests = new Map<string, string>();
                    const listedBy = new Map<string, string>();
                    const entries = parseCatalog(data);
                    const rows = releases ? (data as {revoked?: unknown}).revoked : undefined;
                    if (rows !== undefined && (!Array.isArray(rows) || rows.some(row =>
                        typeof row !== 'string' || !/^[a-f0-9]{64}$/u.test(row)))) throw new Error('Invalid revocations');
                    const revoked = new Set<string>(rows as string[] | undefined);
                    const allowed = entries.filter(item => !item.sha256 || !revoked.has(item.sha256));
                    // Official extensions the catalog does not offer for installation right now, such as one
                    // waiting for a dependency's release. Projects that already use them are unaffected.
                    const named = releases ? (data as {official?: unknown}).official ?? [] : [];
                    if (!Array.isArray(named) || named.some(row => typeof row?.id !== 'string' || !/^[a-zA-Z0-9]+$/u.test(row.id) ||
                        typeof row.package !== 'string')) throw new Error('Invalid official extensions');
                    const verifier = releases && releaseVerifier(entries, releases, timeoutMs, named as OfficialExtension[]);
                    for (const item of allowed) {
                        urls.add(item.url);
                        if (item.sha256) {
                            digests.set(item.url, item.sha256);
                            if (item.id) listedBy.set(`${item.id}#${item.sha256}`, item.url);
                        }
                        for (const variant of item.variants ?? []) {
                            if (revoked.has(variant.sha256)) continue;
                            urls.add(variant.url);
                            digests.set(variant.url, variant.sha256);
                            if (item.id) listedBy.set(`${item.id}#${variant.sha256}`, variant.url);
                        }
                    }
                    listedDigests.clear();
                    for (const digest of digests.values()) listedDigests.add(digest);
                    return {urls, digests, listedBy, revoked, releases: verifier, listedDigests: new Set(digests.values())};
                })
                .catch(() => {
                    pending = null;
                    return empty;
                })
                .finally(() => clearTimeout(timer));
        }
        return pending;
    };
    return Object.freeze({
        /**
         * What the catalog lists by digest, as one live set: empty until the catalog is first
         * read, then refilled on each read. A failed read leaves the last one in place.
         */
        listedDigests,
        // The review UI passes only source and digest. Keep its manifest identity outside project data.
        bindReview (spec: {source: object; id: string; execution: string; sha256: string}) {
            reviews.set(spec.source, {id: spec.id, execution: spec.execution, sha256: spec.sha256});
        },
        async isRevoked (sha256: string) {
            return (await load()).revoked.has(sha256);
        },
        /**
         * Whether an ordinary custom extension's address serves a build the catalog withdrew.
         * `isTrustedURL` answers false for both a withdrawn build and an unofficial one; a review
         * has to refuse the first and ask about the second.
         * @param {string} url Extension URL from a project.
         * @returns {Promise<boolean>} True only for an exact official release whose bytes are revoked.
         */
        async isRevokedURL (url: string) {
            const {revoked, releases: verifier} = await load();
            // Nothing withdrawn means nothing to compare, so no request is made.
            if (!revoked.size) return false;
            const build = await verifier?.published(url);
            return build !== undefined && revoked.has(build.sha256);
        },
        /**
         * Wait for the catalog's read, starting it if no trust check has yet, so `listedDigests`
         * is filled. A read that fails settles too, and the next check reads again.
         * @returns {Promise<void>} Settles once the read has.
         */
        async ready () {
            await load();
        },
        /**
         * @param {string} url Extension URL from a project.
         * @returns {Promise<boolean>} True for a URL listed in the catalog, or with `releases` set, the
         *   exact address of any official release that has not been revoked.
         */
        async isTrustedURL (url: string) {
            const {urls, revoked, releases: verifier} = await load();
            if (urls.has(url)) return true;
            const build = await verifier?.published(url);
            return build !== undefined && !revoked.has(build.sha256);
        },
        async isTrustedURLDigest (url: string, digest: string) {
            return (await load()).digests.get(url) === digest;
        },
        /**
         * @param {object} code Loader code whose bytes were already checked against its SHA-256.
         * @returns {Promise<boolean>} True when the code is the catalog's listed code, or with `releases`
         *   set, any published release of a listed extension that has not been revoked.
         */
        async isTrustedCode (code: CatalogCode) {
            const {urls, digests, listedDigests, revoked, releases: verifier} = await load();
            if (revoked.has(code.actualSHA256)) return false;
            if (releases && code.source?.type.startsWith('remote-')) {
                const {type, url} = code.source;
                if (!verifier || !url || (type !== 'remote-cacheable' && type !== 'remote-non-cacheable')) return false;
                return verifier.verify(url, {...reviews.get(code.source), ...code});
            }
            // Both remote forms name a URL; which of them decides only whether a copy may be kept
            // in the opener's browser, which has nothing to do with what this build stands behind.
            if (code.source && code.source.type.startsWith('remote-') && typeof code.source.url === 'string' && urls.has(code.source.url)) {
                const listed = digests.get(code.source.url);
                return !listed || listed === code.actualSHA256;
            }
            if (listedDigests.has(code.actualSHA256)) return true;
            if (!verifier || !code.source?.type.startsWith('embedded')) return false;
            return await verifier.locateEmbedded({...reviews.get(code.source), ...code}) !== undefined;
        },
        /**
         * Where the catalog or an official package published exactly these bytes, so a review can say
         * which release a project carries. It approves nothing: ask `isTrustedCode` for that.
         * @param {object} code The extension ID and the SHA-256 of the bytes in the project.
         * @returns {Promise<string|undefined>} The exact address, or undefined when none is known.
         */
        async publishedURL ({id, sha256}: {id: string; sha256: string}): Promise<string | undefined> {
            const {listedBy, releases: verifier} = await load();
            return listedBy.get(`${id}#${sha256}`) ??
                verifier?.locateEmbedded({id, actualSHA256: sha256, execution: 'unsandboxed'});
        }
    });
};

export const listTrustedDigests = async (
    catalog: Pick<ReturnType<typeof createTrustedCatalog>, 'isTrustedCode'>,
    manifest: {extensions: readonly (Omit<CatalogCode, 'actualSHA256'> & {sha256: string})[]}
) => {
    const listed: string[] = [];
    for (const spec of manifest.extensions) {
        if (await catalog.isTrustedCode({...spec, actualSHA256: spec.sha256})) listed.push(spec.sha256);
    }
    return [...new Set(listed)];
};
