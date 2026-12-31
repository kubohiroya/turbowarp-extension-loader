// SPDX-License-Identifier: MPL-2.0
/**
 * Whether a project without a Plus Manifest uses an extension the host builds into its runtime, and
 * nothing that would need a source: no custom extension URL. Such a project still goes through the
 * Plus Packager, because the standard Packager's runtime does not have the host's extensions.
 */
export function usesBuiltinExtensions(project: unknown, builtinExtensions: readonly string[]): boolean {
    if (!project || typeof project !== 'object' || Array.isArray(project) || !builtinExtensions.length) return false;
    const {extensions, extensionURLs, turboWarpPlus} = project as Record<string, unknown>;
    if (turboWarpPlus !== undefined || !Array.isArray(extensions)) return false;
    if (extensionURLs !== undefined && (!extensionURLs || typeof extensionURLs !== 'object' || Object.keys(extensionURLs).length)) return false;
    return extensions.some(id => typeof id === 'string' && builtinExtensions.includes(id));
}

/** What keeps a project out of both Packagers: the host's extensions it uses, and its custom ones. */
export interface BuiltinConflict {readonly builtin: readonly string[]; readonly custom: readonly string[]}
/**
 * The extensions that keep a project without a Plus Manifest out of both Packagers, or null. The
 * standard Packager's runtime does not have the host's extensions, so the whole project stops there;
 * the Plus Packager does not run code from a custom extension URL that nobody pinned.
 * An ID that has its own URL is a custom extension, whatever the host calls it.
 */
export function findBuiltinConflict(project: unknown, builtinExtensions: readonly string[]): BuiltinConflict | null {
    if (!project || typeof project !== 'object' || Array.isArray(project)) return null;
    const {extensions, extensionURLs, turboWarpPlus} = project as Record<string, unknown>;
    if (turboWarpPlus !== undefined || !Array.isArray(extensions)) return null;
    if (!extensionURLs || typeof extensionURLs !== 'object') return null;
    const custom = Object.keys(extensionURLs);
    const builtin = [...new Set<string>(extensions.filter(id => typeof id === 'string' &&
        builtinExtensions.includes(id) && !Object.hasOwn(extensionURLs, id)))];
    return builtin.length && custom.length ? Object.freeze({builtin: Object.freeze(builtin), custom: Object.freeze(custom)}) : null;
}
