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
    retainStorage(vm, () => project, id => {
        if (!loaded.has(id) && !ids.has(id)) return false;
        ids.add(id);
        return true;
    });
    project.extensions = [...ids];
    const urls = manager?.getExtensionURLs?.() ?? {};
    const extra = project.extensions.filter(id => Object.hasOwn(urls, id) && typeof urls[id] === 'string');
    if (extra.length) {
        project.extensionURLs = {...project.extensionURLs, ...Object.fromEntries(extra.map(id => [id, urls[id]]))};
    }
    return project;
}

function retainStorage(vm: ScratchVM, getProject: () => ProjectJSON, include: (id: string) => boolean, targetId?: string) {
    const copy = (source: Record<string, unknown> | undefined, index?: number) => {
        if (!source) return;
        const entries = Object.entries(source).filter(([id, value]) => value != null && include(id));
        if (!entries.length) return;
        const project = getProject();
        const output = index === undefined ? project : Array.isArray(project.targets) && project.targets[index];
        if (output) output.extensionStorage = {...output.extensionStorage, ...Object.fromEntries(entries)};
    };
    if (targetId) {
        // A .sprite3 stores the selected original at the root. Never copy the stage,
        // project storage, another sprite or the project's extension manifest.
        const target = vm.runtime?.getTargetById?.(targetId);
        if (target?.isOriginal && !target.isStage) copy(target.extensionStorage);
        return;
    }
    copy(vm.runtime?.extensionStorage);
    let index = 0;
    for (const target of vm.runtime?.targets ?? []) {
        if (target.isOriginal) copy(target.extensionStorage, index++);
    }
}

/** Keep provider data in legacy projects and sprite exports without requesting additional extensions.
 * Avoid parsing a second time when there is no live storage to supplement. */
export function providerStorage(vm: ScratchVM, json: string, providers: ReadonlySet<string>, targetId?: string) {
    const loaded = vm.extensionManager?._loadedExtensions;
    if (!providers.size || !loaded?.size) return json;
    let project: ProjectJSON | undefined;
    retainStorage(vm, () => project ??= JSON.parse(json), id => providers.has(id) && loaded.has(id), targetId);
    return project ? JSON.stringify(project) : json;
}
