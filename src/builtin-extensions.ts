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

/** What the standard Packager cannot start: the host's extensions its blocks use, and its custom ones. */
export interface BuiltinConflict {readonly builtin: readonly string[]; readonly custom: readonly string[]}
const values = (value: unknown): unknown[] => value && typeof value === 'object' ? Object.values(value) : [];
/** The IDs among `ids` that a block or a monitor uses, which is what makes a VM load an extension. */
function usedExtensions(project: Record<string, unknown>, ids: readonly string[]): string[] {
    const blocks = values(project.targets).flatMap(target => values((target as {blocks?: unknown} | null)?.blocks));
    const opcodes = [...blocks, ...values(project.monitors)].map(item => (item as {opcode?: unknown} | null)?.opcode)
        .filter(opcode => typeof opcode === 'string');
    return ids.filter(id => opcodes.some(opcode => opcode.startsWith(`${id}_`)));
}
/**
 * The extensions that keep a project without a Plus Manifest out of the standard Packager although
 * it has custom extensions, or null. That Packager's runtime does not have the host's extensions, so
 * the whole project stops there; the Plus Packager pins the custom ones first (`pinCustomExtensions`).
 *
 * A built-in extension that is only listed in `extensions`, as the editor does for a stage setting,
 * is not a conflict: a VM loads what blocks use, so the standard Packager still starts the project.
 * An ID that has its own URL is a custom extension, whatever the host calls it.
 */
export function findBuiltinConflict(project: unknown, builtinExtensions: readonly string[]): BuiltinConflict | null {
    if (!project || typeof project !== 'object' || Array.isArray(project)) return null;
    const {extensionURLs, turboWarpPlus} = project as Record<string, unknown>;
    if (turboWarpPlus !== undefined || !extensionURLs || typeof extensionURLs !== 'object') return null;
    const custom = Object.keys(extensionURLs);
    if (!custom.length) return null;
    const builtin = usedExtensions(project as Record<string, unknown>, builtinExtensions.filter(id => !Object.hasOwn(extensionURLs, id)));
    return builtin.length ? Object.freeze({builtin: Object.freeze(builtin), custom: Object.freeze(custom)}) : null;
}
