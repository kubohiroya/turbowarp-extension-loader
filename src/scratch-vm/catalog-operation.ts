// SPDX-License-Identifier: MPL-2.0
// Both the VM permission scope and the authoring transaction belong to one VM.
// Recheck registered IDs / the project manifest after each preceding operation.
/** Only the controller can mark the exact bytes of an in-progress same-project change. */
export const catalogInputs = new WeakMap<object, unknown>();
const pending = new WeakMap<object, Promise<unknown>>();

type Build = {id: string; url: string; sha256?: string; metadata?: {version?: string}; dependencies?: readonly string[]};
const requests = new WeakMap<object, Map<string, {entry: Build; task: Promise<unknown>}>>();

export function serializeCatalog<T>(vm: object, entries: readonly Build[], run: () => Promise<T>) {
    const previous = pending.get(vm);
    const queue = requests.get(vm) ?? new Map<string, {entry: Build; task: Promise<unknown>}>();
    const shared = new Set<Promise<unknown>>();
    for (const entry of entries) {
        const active = queue.get(entry.id);
        if (active) {
            uniqueBuilds([entry, active.entry]);
            shared.add(active.task);
        }
    }
    // A failed shared load fails both reviews. Independent work can still proceed.
    const waitFor = previous ? Promise.all([previous.catch(() => undefined), ...shared]) : Promise.resolve();
    const task = waitFor.then(run);
    pending.set(vm, task);
    requests.set(vm, queue);
    for (const entry of entries) queue.set(entry.id, {entry, task});
    const release = () => {
        for (const entry of entries) if (queue.get(entry.id)?.task === task) queue.delete(entry.id);
        if (pending.get(vm) === task) pending.delete(vm);
    };
    task.then(release, release);
    return task;
}

export function uniqueBuilds<T extends Build>(entries: readonly T[]) {
    const byId = new Map<string, T>();
    for (const entry of entries) {
        const previous = byId.get(entry.id);
        if (
            previous &&
            (previous.url !== entry.url ||
                previous.sha256 !== entry.sha256 ||
                previous.metadata?.version !== entry.metadata?.version ||
                JSON.stringify(previous.dependencies) !== JSON.stringify(entry.dependencies))
        ) {
            throw Object.assign(new Error('Conflicting extension builds: ' + entry.id), {code: 'ID_CONFLICT'});
        }
        byId.set(entry.id, entry);
    }
    return [...byId.values()];
}
