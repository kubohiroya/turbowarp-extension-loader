/**
 * Adding, configuring and removing a project's extensions, serialized against the VM.
 *
 * The host that installs the Loader on a VM makes one of these and keeps it in the map below; the
 * host's extension screens read it back through `getExtensionAuthoringHost`. Moved here from the
 * TurboWarp Plus Editor, which had it from the fork's `src/lib/tw-plus-extension-authoring.js`.
 */

/* global AggregateError */
import {createProjectUUID, prepareExtensionAddition} from '../project-authoring.js';
import {
    prepareCatalogExtensionChanges, readProjectAuthoringState
} from '../project-catalog.js';

import {catalogInputs} from './catalog-operation.js';
import {withProjectSerialization} from './serialization-context.js';
import {createProjectAddresser} from './project-address.js';
import {DEFAULT_LOADER_LIMITS} from '../limits.js';

import type {AuthoringPorts} from '../project-authoring.js';
import type {LoaderOptions, DiagnosticEvent, ExtensionSpec, ResolvedCode} from '../index.js';
import type {ZipConstructor} from '../project-codec.js';
import type {ScratchVM} from './vm.js';

// The preparation functions and their results belong to the Loader's authoring and catalog modules,
// which this controller hands through without reading their insides.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Port = any;
type Operation = {controller: AbortController};
type ApplyOptions = {signal?: AbortSignal; onPrepared?: (preview: unknown) => void};
type DevelopmentBuild = {id: string; sha256: string; previousSHA256?: string};
type DeferredUpdate = {
    run(): Promise<Port>;
    resolve(value: Port): void;
    reject(error: unknown): void;
    removeAbort(): void;
};

/** Keep extension authoring stable until a foreground reader, such as a test run, finishes. */
export interface ExtensionUpdateHold {
    /** Aborted when this project is replaced or its host is disposed. */
    readonly signal: AbortSignal;
    /** Idempotent; updates resume after the last reader releases its hold. */
    release(): void;
}

const sha256Pattern = /^[0-9a-f]{64}$/;
const describe = (error: unknown) => (error ?? {}) as {code?: string; message?: string; extensionId?: string; committed?: boolean};

const hosts = new WeakMap<object, ReturnType<typeof createExtensionAuthoringController>>();
const failure = (code: string, message: string) => Object.assign(new Error(message), {code});

/**
 * Keep project mutations outside the presentation layer and inside the active host.
 * @param {object} vm The VM owned by this host.
 * @returns {object} The serialized authoring lifecycle.
 */
export const createExtensionAuthoringController = (vm: ScratchVM, {
    ports, diagnostics = () => {}, prepareAddition = prepareExtensionAddition, zip, loaderOptions,
    // What the host accepts when reading a project's embedded extensions. The limits belong to the
    // distribution, so the host that installs this controller passes them in.
    archiveOptions = {},
    // Where the editor was opened (`location.origin`, no path). A project that gets its first
    // manifest here is given its default address under this origin; the editor entry reads it
    // from the page and passes it in, so nothing in here looks at `location`.
    origin, createUUID = createProjectUUID
}: {
    ports?: AuthoringPorts & {registrar?: ReturnType<typeof import('./registrar.js').createVMExtensionRegistrar>};
    diagnostics?: (event: DiagnosticEvent & {message?: string}) => void;
    prepareAddition?: Port;
    /** The JSZip the host bundles. */
    zip: ZipConstructor;
    loaderOptions?: LoaderOptions;
    archiveOptions?: object;
    origin?: string;
    createUUID?: () => string;
}) => {
    // Null where no address can be made: the origin is not HTTPS (see `project-address.ts`).
    const addressProject = createProjectAddresser(origin, createUUID);
    let revision = 0;
    let projectGeneration = 0;
    let pending: Operation | null = null;
    let ownLoad = false;
    const ownInputs = new Map<unknown, ExtensionSpec | undefined>();
    let disposed = false;
    const disposalListeners = new Set<() => void>();
    const replacementListeners = new Set<() => void>();
    const updateHolds = new Set<AbortController>();
    const deferredUpdates: DeferredUpdate[] = [];
    let drainingUpdate = false;
    const drainUpdates = () => {
        if (disposed || updateHolds.size || drainingUpdate) return;
        const next = deferredUpdates.shift();
        if (!next) return;
        drainingUpdate = true;
        next.removeAbort();
        let result: Promise<Port>;
        try { result = next.run(); } catch (error) { result = Promise.reject(error); }
        // Start synchronously: the admitted operation claims `pending` before another reader can enter.
        const finish = (notify: () => void) => {
            drainingUpdate = false;
            notify();
            drainUpdates();
        };
        void result.then(value => finish(() => next.resolve(value)), error => finish(() => next.reject(error)));
    };
    const deferDevelopmentUpdate = (run: () => Promise<Port>, signal?: AbortSignal): Promise<Port> => {
        if (disposed) return Promise.reject(failure('LOADER_DISPOSED', 'The extension host was disposed'));
        if (signal?.aborted) return Promise.reject(failure('CANCELLED', 'Extension update cancelled'));
        if (!updateHolds.size && !drainingUpdate && !deferredUpdates.length) return run();
        return new Promise((resolve, reject) => {
            const cancel = () => {
                const index = deferredUpdates.indexOf(entry);
                if (index < 0) return;
                deferredUpdates.splice(index, 1);
                entry.removeAbort();
                reject(failure('CANCELLED', 'Extension update cancelled'));
                drainUpdates();
            };
            const entry: DeferredUpdate = {run, resolve, reject,
                removeAbort: () => signal?.removeEventListener('abort', cancel)};
            deferredUpdates.push(entry);
            signal?.addEventListener('abort', cancel, {once: true});
            if (signal?.aborted) cancel();
            else drainUpdates();
        });
    };
    const revokeUpdateHolds = (error: Error) => {
        const readers = [...updateHolds];
        updateHolds.clear();
        for (const update of deferredUpdates.splice(0)) {
            update.removeAbort();
            update.reject(error);
        }
        for (const reader of readers) reader.abort(error);
    };
    let approvedBuild: (DevelopmentBuild & {previousInterface?: string}) | null = null;
    const changed = () => {
        // Restoring the development snapshot emits PROJECT_CHANGED from the VM itself. External
        // load requests revoke the build in projectLoadStarted before invalidating the revision.
        if (approvedBuild && ownInputs.size) return;
        revision++;
        if (pending && !ownLoad) pending.controller.abort();
    };
    vm.on('PROJECT_CHANGED', changed);
    const load = (bytes: unknown, approvedAddition?: ExtensionSpec) => {
        // The diagnostics/metadata wrapper can defer the host's load-start callback. Claim this
        // input now so a delayed callback neither cancels this operation nor changes its revision.
        revision++;
        ownInputs.set(bytes, approvedAddition);
        ownLoad = true;
        try {
            return Promise.resolve(vm.loadProject(bytes)).finally(() => ownInputs.delete(bytes));
        } catch (error) {
            ownInputs.delete(bytes);
            throw error;
        } finally {
            ownLoad = false;
        }
    };
    return Object.freeze({
        supportsSourceBuildRecords: true as const,
        projectLoadStarted (input: unknown) {
            if (!ownInputs.has(input)) {
                projectGeneration++;
                approvedBuild = null;
                changed();
                revokeUpdateHolds(failure('PROJECT_CHANGED', 'The project was replaced while holding extension updates'));
                for (const callback of replacementListeners) {
                    try { callback(); } catch { /* A departing listener cannot block the next project. */ }
                }
            }
            return ownInputs.get(input);
        },
        onDispose (callback: () => void) {
            disposalListeners.add(callback);
            return () => disposalListeners.delete(callback);
        },
        onProjectReplacement (callback: () => void) {
            replacementListeners.add(callback);
            return () => replacementListeners.delete(callback);
        },
        holdExtensionUpdates (): ExtensionUpdateHold {
            if (disposed) throw failure('LOADER_DISPOSED', 'The extension host was disposed');
            if (pending || drainingUpdate || deferredUpdates.length) {
                throw failure('PROJECT_BUSY', 'Wait for the active extension update');
            }
            const reader = new AbortController();
            updateHolds.add(reader);
            return Object.freeze({signal: reader.signal, release() {
                if (updateHolds.delete(reader)) drainUpdates();
            }});
        },
        isApplyingDevelopmentBuild () {
            return approvedBuild !== null;
        },
        isLoadingDevelopmentBuild () {
            return approvedBuild !== null && ownInputs.size > 0;
        },
        isDevelopmentBuildApproved (spec: ExtensionSpec | ResolvedCode) {
            return approvedBuild?.id === spec.id && spec.execution === 'sandboxed' &&
                spec.source.type === 'embedded-file' && !spec.source.url && !spec.dependencies.length &&
                !spec.capabilities.length && (!('actualSHA256' in spec) || spec.actualSHA256 === spec.sha256) &&
                (spec.sha256 === approvedBuild.sha256 || spec.sha256 === approvedBuild.previousSHA256);
        },
        checkDevelopmentInterface (spec: ResolvedCode, signature: string) {
            if (approvedBuild?.id === spec.id && approvedBuild.sha256 === spec.sha256 &&
                approvedBuild.previousInterface !== undefined && signature !== approvedBuild.previousInterface) {
                throw failure('DEVELOPMENT_INTERFACE_CHANGED', 'The development build registered an incompatible block interface');
            }
        },
        async apply (request: Port, {signal, onPrepared = () => {}}: ApplyOptions = {}, prepare: Port = prepareAddition,
            snapshot: () => Promise<unknown> = () => vm.saveProjectSb3('arraybuffer')): Promise<Port> {
            if (disposed) throw failure('LOADER_DISPOSED', 'The extension host was disposed');
            if (updateHolds.size) throw failure('PROJECT_BUSY', 'Extension updates are held by a foreground reader');
            if (pending) throw failure('PROJECT_BUSY', 'Another extension is being added');
            if (signal?.aborted) throw failure('CANCELLED', 'Extension addition cancelled');
            const operation: Operation = {controller: new AbortController()};
            pending = operation;
            const abort = () => operation.controller.abort();
            signal?.addEventListener('abort', abort, {once: true});
            const originalRevision = revision;
            const originalGeneration = projectGeneration;
            // The host may present the error after a newer project started loading. VM edit
            // events can also fire during recovery, so only replacement invalidates this guard.
            const isRecoveryCurrent = () => !disposed && projectGeneration === originalGeneration;
            let original: unknown;
            let appliedRevision: number | null = null;
            let legacy: Port;
            try {
                original = await withProjectSerialization(vm, {extensionSnapshot: true}, snapshot);
                const assertCurrent = () => {
                    if (disposed || operation.controller.signal.aborted || revision !== originalRevision) {
                        throw failure('PROJECT_CHANGED', 'The project changed or extension addition was cancelled');
                    }
                };
                assertCurrent();
                let state: Port;
                const readState = async () => {
                    if (state === undefined) state = await readProjectAuthoringState(original, {zip, archiveOptions});
                    return state;
                };
                // A project is addressed when its manifest is first written: adding an extension,
                // or a catalog selection that keeps at least one. One that already has an address
                // keeps it, because the Loader keeps the current one when it is given none. A
                // selection that leaves nothing never introduces an address.
                const writesManifest = Array.isArray(request) ? request.length > 0 : true;
                let uri: string | undefined;
                if (addressProject && writesManifest) {
                    const current = await readState();
                    assertCurrent();
                    if (typeof current?.uri !== 'string') uri = addressProject();
                }
                // The Loader reports a failure of its own `load()`, but not one of preparing a
                // change, so the end of a fetch it was still retrying would go unsaid and the
                // waiting indicator would stay up. Say it here, in the event shape `load()` uses.
                let prepared: Port;
                try {
                    prepared = await prepare(original, request, ports,
                        {zip, signal: operation.controller.signal, loaderOptions,
                            archiveOptions, ...(uri === undefined ? {} : {uri})});
                } catch (error) {
                    try {
                        diagnostics({type: 'error', code: describe(error).code || 'LOAD_FAILED',
                            id: describe(error).extensionId, message: describe(error).message} as DiagnosticEvent);
                    } catch {
                        // A presentation failure must not change the operation's outcome.
                    }
                    throw error;
                }
                assertCurrent();
                onPrepared(prepared.spec || prepared.manifest);
                const oldManifest = prepared.manifest ? await readState() : null;
                assertCurrent();
                const priorIds = new Set((oldManifest?.extensions || []).map((spec: {id: string}) => spec.id));
                const legacyIds = (prepared.manifest?.extensions || []).map((spec: {id: string}) => spec.id)
                    .filter((id: string) => !priorIds.has(id) && vm.extensionManager.isExtensionLoaded(id));
                if (legacyIds.length) {
                    if (typeof ports?.registrar?.prepareLegacyReplacement !== 'function') {
                        throw failure('UNSUPPORTED_HOST', 'This VM cannot transfer existing extension ownership');
                    }
                    legacy = ports.registrar.prepareLegacyReplacement(legacyIds);
                }
                // The core has already obtained the host's approval for these exact bytes.
                if (prepare === prepareCatalogExtensionChanges) catalogInputs.set(vm, prepared.projectBytes);
                try {
                    const loading = load(prepared.projectBytes, prepared.spec);
                    appliedRevision = revision;
                    await loading;
                } finally {
                    catalogInputs.delete(vm);
                }
                if (disposed || operation.controller.signal.aborted || revision !== appliedRevision) {
                    throw failure('PROJECT_CHANGED', 'A different project was opened while adding the extension');
                }
                await legacy?.commit();
                // Only this serialized operation owns the legacy stage reference.
                // eslint-disable-next-line require-atomic-updates
                legacy = null;
                if (disposed || operation.controller.signal.aborted || revision !== appliedRevision) {
                    throw failure('PROJECT_CHANGED', 'The project changed while completing the extension update');
                }
                vm.emit('PROJECT_CHANGED');
                return prepared.spec || prepared.manifest;
            } catch (error) {
                if (describe(error).committed === true) {
                    // eslint-disable-next-line require-atomic-updates
                    legacy = null;
                    if (!isRecoveryCurrent()) throw error;
                    diagnostics({type: 'project-error', code: 'PROJECT_RECOVERY_REQUIRED', message: describe(error).message} as DiagnosticEvent);
                    throw Object.assign(error as Error,
                        {code: 'PROJECT_RECOVERY_REQUIRED', originalProject: original, isRecoveryCurrent});
                }
                // Never restore a stale snapshot over a newer project loaded by another caller.
                if (appliedRevision !== null && revision === appliedRevision && isRecoveryCurrent()) {
                    try {
                        legacy?.rollback();
                        legacy = null;
                        if (isRecoveryCurrent()) await load(original);
                    } catch (cause) {
                        if (!isRecoveryCurrent()) throw error;
                        diagnostics({type: 'project-error',
                            code: 'PROJECT_RECOVERY_REQUIRED',
                            message: describe(cause).message} as DiagnosticEvent);
                        throw Object.assign(new AggregateError([error, cause],
                            'The original project could not be restored'), {code: 'PROJECT_RECOVERY_REQUIRED',
                            originalProject: original, isRecoveryCurrent});
                    }
                } else if (legacy) {
                    await legacy.commit({allowMissingReplacement: true});
                    // eslint-disable-next-line require-atomic-updates
                    legacy = null;
                }
                throw error;
            } finally {
                signal?.removeEventListener('abort', abort);
                if (pending === operation) pending = null;
            }
        },
        add (request: Port, options?: ApplyOptions) {
            return this.apply(request, options);
        },
        applyDevelopmentBuild (build: DevelopmentBuild & {bytes: Uint8Array},
            authorize: (build: Readonly<DevelopmentBuild>) => Promise<boolean>, options?: ApplyOptions) {
            const {id, sha256, previousSHA256} = build;
            if (!sha256Pattern.test(sha256) || (previousSHA256 !== undefined && !sha256Pattern.test(previousSHA256))) {
                return Promise.reject(failure('INVALID_ADDITION', 'A development build requires exact SHA-256 values'));
            }
            const bytes = build.bytes;
            if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 ||
                bytes.byteLength > (loaderOptions?.maxBytes ?? DEFAULT_LOADER_LIMITS.maxBytes)) {
                return Promise.reject(failure('INVALID_BYTES', 'The development build is empty or exceeds the byte limit'));
            }
            const approval = {id, sha256, previousSHA256, previousInterface: undefined as string | undefined};
            const request = {id, execution: 'sandboxed' as const, source: {type: 'embedded-file' as const},
                bytes: new Uint8Array(bytes)};
            const applyOptions = options === undefined ? undefined : {...options};
            return deferDevelopmentUpdate(() => this.apply(request, applyOptions, async (input: unknown, candidate: typeof request, authoringPorts: AuthoringPorts,
                preparation: Parameters<typeof prepareExtensionAddition>[3]) => {
                const developmentBuild = {
                    sha256, previousSHA256,
                    async authorize(_spec: ExtensionSpec, signal: AbortSignal) {
                        if (previousSHA256 !== undefined) {
                            approval.previousInterface = ports?.registrar?.sandboxedInterface(id);
                            if (approval.previousInterface === undefined) {
                                throw failure('DEVELOPMENT_BUILD_CHANGED', 'The previous development build is no longer registered');
                            }
                        }
                        if (signal.aborted || !(await authorize(Object.freeze({id, sha256, previousSHA256}))) || signal.aborted) {
                            throw failure('DEVELOPMENT_BUILD_DENIED', 'The Desktop session did not authorize this build');
                        }
                        if (previousSHA256 !== undefined && approval.previousInterface !== ports?.registrar?.sandboxedInterface(id)) {
                            throw failure('DEVELOPMENT_BUILD_CHANGED', 'The previous development build changed during approval');
                        }
                        approvedBuild = approval;
                    }
                };
                return prepareExtensionAddition(input, candidate, authoringPorts, {...preparation, developmentBuild});
            }, () => {
                const archive = vm._saveProjectZip();
                archive.file('project.json', vm.toJSON(undefined, {allowOptimization: false}));
                return archive.generateAsync({type: 'arraybuffer'});
            }).finally(() => {
                if (approvedBuild === approval) approvedBuild = null;
            }), applyOptions?.signal);
        },
        configure (requests: Port, options?: ApplyOptions) {
            return this.apply(requests, options, prepareCatalogExtensionChanges);
        },
        async inspect () {
            if (disposed || pending) throw failure('PROJECT_BUSY', 'Wait for the active project operation');
            const current = revision;
            const input = await withProjectSerialization(vm, {preview: true, extensionSnapshot: true}, () => vm.saveProjectSb3('arraybuffer'));
            const manifest = await readProjectAuthoringState(input, {zip, archiveOptions});
            if (current !== revision || disposed) {
                throw failure('PROJECT_CHANGED', 'The project changed during inspection');
            }
            return manifest;
        },
        dispose () {
            disposed = true;
            approvedBuild = null;
            pending?.controller.abort();
            revokeUpdateHolds(failure('LOADER_DISPOSED', 'The extension host was disposed'));
            vm.off('PROJECT_CHANGED', changed);
            for (const callback of disposalListeners) callback();
            disposalListeners.clear();
            replacementListeners.clear();
        }
    });
};

export const setExtensionAuthoringHost = (vm: ScratchVM, authoring: ReturnType<typeof createExtensionAuthoringController> | null | undefined) => {
    if (authoring) hosts.set(vm, authoring);
    else hosts.delete(vm);
};

export const getExtensionAuthoringHost = (vm: ScratchVM) => hosts.get(vm);
