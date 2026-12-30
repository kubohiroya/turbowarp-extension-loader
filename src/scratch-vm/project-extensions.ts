import type {ScratchVM} from './vm.js';
import type {ProjectJSON} from '../project-data.js';

/** The VM already collects all placed blocks (including detached stacks) and visible monitors.
 * It drops storage for extensions without blocks, so read those values before choosing the
 * manifest. Never modify the live registry, the targets or the open project's archive. */
export function projectExtensions(vm: ScratchVM, json: string, includeUnused: boolean, inherited: ReadonlySet<string>) {
    const project: ProjectJSON = JSON.parse(json);
    const ids = new Set(project.extensions);
    const manager = vm.extensionManager;
    const loaded: Map<string, string> = manager?._loadedExtensions ?? new Map();
    if (includeUnused) {
        for (const id of loaded.keys()) if (!inherited.has(id)) ids.add(id);
    }
    const retainStorage = (source: Record<string, unknown> | undefined, output: ProjectJSON) => {
        if (!source) return;
        const entries = Object.entries(source).filter(([id, value]) =>
            value != null && (loaded.has(id) || ids.has(id)));
        if (!entries.length) return;
        for (const [id] of entries) ids.add(id);
        output.extensionStorage = Object.fromEntries(entries);
    };
    retainStorage(vm.runtime?.extensionStorage, project);
    const targets = vm.runtime?.targets?.filter((target: {isOriginal: boolean}) => target.isOriginal);
    if (Array.isArray(project.targets)) {
        project.targets.forEach((target, index) => retainStorage(targets?.[index]?.extensionStorage, target));
    }
    project.extensions = [...ids];
    const urls = manager?.getExtensionURLs?.() ?? {};
    const extra = project.extensions.filter(id => Object.hasOwn(urls, id) && typeof urls[id] === 'string');
    if (extra.length) {
        project.extensionURLs = {...project.extensionURLs, ...Object.fromEntries(extra.map(id => [id, urls[id]]))};
    }
    return project;
}
