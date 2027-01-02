// SPDX-License-Identifier: MPL-2.0

interface PreviewMachine {
    securityManager: {canLoadExtensionFromProject?: () => boolean};
    extensionManager: {
        loadExtensionURL?: (url: string) => Promise<unknown>;
        loadExtensionIdSync?: (id: string) => unknown;
    };
}

type ServiceTable = Record<string, unknown>;

/** Reserve a constructor-owned slot without evaluating or retaining a service getter. */
function reserve(table: ServiceTable, name: string) {
    const original = Object.getOwnPropertyDescriptor(table, name);
    if (original && !original.configurable) {
        throw new TypeError('The dispatch slot ' + name + ' cannot be temporarily isolated.');
    }
    return {
        clear() { delete table[name]; },
        restore() {
            if (original) Object.defineProperty(table, name, original);
            else delete table[name];
        }
    };
}

function rejectExtension(): never {
    throw new Error('Preview VMs cannot load extensions.');
}

/**
 * Only for a trusted native constructor and its own dispatch singleton. The caller supplies a
 * script-free, extension-free project. Never cross an async boundary with the slots reserved.
 */
export function createPreviewVmWithDispatch<T extends PreviewMachine>(
    construct: new () => T, dispatch: {services: ServiceTable}
): T {
    const table = dispatch?.services;
    if (typeof construct !== 'function' || !table || !Object.isExtensible(table)) {
        throw new TypeError('Expected a VM constructor and an extensible dispatch service table.');
    }
    // Preflight both slots before changing either of them.
    const runtime = reserve(table, 'runtime');
    const extensions = reserve(table, 'extensions');
    let preview: T;
    try {
        runtime.clear();
        extensions.clear();
        preview = new construct();
    } finally {
        try { extensions.restore(); }
        finally { runtime.restore(); }
    }
    preview.securityManager.canLoadExtensionFromProject = () => false;
    preview.extensionManager.loadExtensionIdSync = rejectExtension;
    preview.extensionManager.loadExtensionURL = async () => rejectExtension();
    return preview;
}
