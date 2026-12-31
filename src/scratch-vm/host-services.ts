// SPDX-License-Identifier: MPL-2.0
import {guardIframeMessages} from './iframe-worker.js';
import {prepareLegacyReplacement} from './legacy-replacement.js';
import {leaveOutReporterBranches} from './reporter-branches.js';
import {loadSandboxedExtension, type SandboxErrorListener, type SandboxRequest} from './sandboxed-extension.js';
import {createThreadExecutionPort, type ThreadExecutionOptions} from './thread-execution.js';
import type {HostParts, ScratchVM} from './vm.js';

/**
 * The extension services a host owns in this VM. Unrelated registrations are never exposed or deleted.
 * A host and its VM may have distinct module caches, so the dispatcher comes from the VM's own parts.
 */
const createExtensionServicePort = (manager: ScratchVM, {dispatch, createIframeWorker}: HostParts) => {
    const owned = new Map<string, object>();
    const listeners = new Set<SandboxErrorListener>();
    const validName = (name: unknown) => typeof name === 'string' &&
        /^unsandboxed\.[0-9]+\.[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(name);
    return Object.freeze({
        version: 1,
        observeSandboxErrors(listener: SandboxErrorListener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        prepareLegacyReplacement: (ids: readonly string[]) => prepareLegacyReplacement(manager, dispatch, ids, owned),
        loadSandboxed: (request: SandboxRequest) =>
            loadSandboxedExtension(manager, dispatch, request, createIframeWorker, listeners),
        set(name: string, provider: object) {
            if (!validName(name) || !provider || typeof provider !== 'object' || Object.hasOwn(dispatch.services, name)) {
                throw new Error('Invalid or conflicting host extension service');
            }
            dispatch.setServiceSync(name, provider);
            owned.set(name, provider);
        },
        get(name: string) {
            if (!owned.has(name)) return undefined;
            const provider = dispatch.services[name];
            if (provider !== owned.get(name)) throw new Error('Host extension service ownership changed');
            return provider;
        },
        // Resolve the current registration each time. Never accept a different ID or a
        // provider owned by another VM, even if both VMs share a dispatch singleton.
        getById(id: string): object | undefined {
            if (typeof id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(id)) return undefined;
            const name = manager._loadedExtensions?.get?.(id);
            if (typeof name !== 'string' || !name.endsWith('.' + id)) return undefined;
            const provider = owned.get(name);
            return provider && dispatch.services[name] === provider ? provider : undefined;
        },
        remove(name: string, provider: object) {
            if (!owned.has(name) || owned.get(name) !== provider) {
                throw new Error('Host extension service is not owned by this port');
            }
            const current = dispatch.services[name];
            if (current !== undefined && current !== provider) {
                throw new Error('Host extension service ownership changed');
            }
            delete dispatch.services[name];
            owned.delete(name);
        }
    });
};

/**
 * Give a VM the services other packages look for on it: the extension service port on the extension
 * manager and the thread execution port on the runtime. A VM that has no host parts, or already has
 * the services, is left as it is.
 */
export const installHostServices = (vm: ScratchVM, options?: ThreadExecutionOptions) => {
    const {extensionManager: manager, runtime} = vm;
    const parts: HostParts | undefined = vm.getHostParts?.();
    if (!parts) return;
    guardIframeMessages();
    leaveOutReporterBranches(parts.ScriptTreeGenerator);
    if (typeof manager.getExtensionServicePort !== 'function') {
        const port = createExtensionServicePort(manager, parts);
        manager.getExtensionServicePort = () => port;
    }
    if (typeof runtime.getThreadExecutionPort !== 'function') {
        const port = createThreadExecutionPort(runtime, parts, options);
        runtime.getThreadExecutionPort = () => port;
    }
};
