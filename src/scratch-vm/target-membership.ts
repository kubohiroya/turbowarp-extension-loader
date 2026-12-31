// SPDX-License-Identifier: MPL-2.0
import type {ScratchVM} from './vm.js';

/** Cache array positions, never authority to start a script. */
export const createTargetMembership = (runtime: ScratchVM, enabled: boolean) => {
    const includes = (target: object): boolean => runtime.targets.includes(target);
    if (!enabled || !Array.isArray(runtime.targets) || typeof runtime.on !== 'function') return includes;
    const off = runtime.off ?? runtime.removeListener;
    if (typeof off !== 'function') return includes;

    let positions = new WeakMap<object, number>();
    let removed = new WeakSet<object>();
    let indexed = 0;
    let watching = false;

    // disposeTarget emits this from inside Array.filter, before replacing targets.
    const remove = (target: object) => {
        if (target && typeof target === 'object') removed.add(target);
    };
    const reset = () => {
        positions = new WeakMap();
        indexed = 0;
    };
    const dispose = () => {
        off.call(runtime, 'targetWasRemoved', remove);
        off.call(runtime, 'RUNTIME_DISPOSED', dispose);
        watching = false;
        removed = new WeakSet();
        reset();
    };
    const listen = typeof runtime.prependListener === 'function' ? runtime.prependListener : runtime.on;
    const watch = () => {
        listen.call(runtime, 'targetWasRemoved', remove);
        runtime.on('RUNTIME_DISPOSED', dispose);
        watching = true;
    };
    // RUNTIME_DISPOSED also means "clear this project". Keep a single listener
    // for the lifetime of the port to rearm *before* the next project's first
    // startScript, which may itself run from a removal callback.
    listen.call(runtime, 'PROJECT_LOADED', () => {
        reset();
        if (!watching) watch();
    });
    watch();

    const indexRange = (targets: readonly object[], target: object, start: number, end: number) => {
        let found = false;
        for (let i = start; i < end; i++) {
            const current = targets[i];
            if (!current || typeof current !== 'object') continue;
            positions.set(current, i);
            if (current === target) found = true;
        }
        return found;
    };

    return (target: object): boolean => {
        // Loading another project can reuse both the runtime and this port.
        if (!watching) watch();
        if (removed.has(target)) return false;
        const targets: readonly object[] = runtime.targets;
        if (!Array.isArray(targets)) return includes(target);

        const position = positions.get(target);
        if (position !== undefined && targets[position] === target) return true;

        // New clones are appended *after* targetWasCreated. Only inspect the tail
        // on a normal addition. A stale slot or an unexplained miss can also mean
        // a reorder or replacement, even when array identity and length match.
        const start = position === undefined && targets.length > indexed ? indexed : 0;
        indexed = targets.length;
        return indexRange(targets, target, start, indexed) ||
            (start > 0 && indexRange(targets, target, 0, start));
    };
};
