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
