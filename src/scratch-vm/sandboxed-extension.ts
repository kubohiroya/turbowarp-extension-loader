// SPDX-License-Identifier: MPL-2.0
import {terminateWorker} from './iframe-worker.js';
import {withErrorReporter} from './sandbox-error-reporter.js';
import type {ScratchVM} from './vm.js';

export interface SandboxErrorPosition {id: string; code: string; line: number; column: number}
export type SandboxErrorListener = (position: SandboxErrorPosition) => void;
export interface SandboxRequest {id: string; code: string; signal?: AbortSignal; timeoutMs?: number}
const failure = (code: string, message: string) => Object.assign(new Error(message), {code});

/** The first frame of the extension's own code in the stack its worker reported. */
const positionIn = (stack: unknown, source: string) => {
    if (typeof stack !== 'string' || stack.length > 16384) return null;
    for (const frame of stack.split('\n').slice(1)) {
        if (!/^\s+at\s/u.test(frame)) continue;
        const index = frame.lastIndexOf(source);
        if (index < 1 || (frame[index - 1] !== '(' && frame[index - 1] !== ' ')) continue;
        const match = /^:([1-9][0-9]{0,6}):([1-9][0-9]{0,6})\)?$/u.exec(frame.slice(index + source.length));
        if (match) return {line: Number(match[1]), column: Number(match[2])};
    }
    return null;
};

/**
 * Create an owned iframe service from host-verified code. The caller supplies the
 * host's authorization boundary; this module never decides URL trust or mode.
 * Worker initialization is scoped to this channel instead of the shared FIFO.
 * @param manager Owning extension manager.
 * @param dispatch Owning central dispatcher.
 * @param options Verified code, ID and lifecycle settings.
 * @param createWorker Creates the iframe worker of the VM.
 * @param listeners Told where an extension under development failed.
 * @returns Owned remote service and disposal boundary.
 */
export const loadSandboxedExtension = (manager: ScratchVM, dispatch: ScratchVM,
    {id, code, signal, timeoutMs = 30000}: SandboxRequest, createWorker: () => ScratchVM,
    listeners: ReadonlySet<SandboxErrorListener> = new Set()): Promise<ScratchVM> => {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(id) || typeof code !== 'string' ||
        !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
        return Promise.reject(failure('INVALID_SANDBOX_REQUEST', 'A verified ID and code are required'));
    }
    if (signal && signal.aborted) return Promise.reject(failure('CANCELLED', 'Sandbox registration cancelled'));
    const worker = createWorker();
    const workerId = manager.nextExtensionWorker++;
    const scriptURL = (script: string) => `data:application/javascript;charset=utf-8,${encodeURIComponent(script)}`;
    const url = scriptURL(code);
    const diagnosticSource = listeners.size ? `tw-plus-extension-development-${workerId}.js` : null;
    const runtimeURL = diagnosticSource ? scriptURL(withErrorReporter(code, diagnosticSource)) : url;
    const pendingCalls = () => [...responses.values()].filter(Boolean).length;
    // Stacks whose errors have not arrived yet, in the order the calls failed.
    const stacks: unknown[] = [];
    manager.workerURLs[workerId] = url;
    if (worker.iframe) {
        worker.iframe.dataset.testid = 'tw-plus-sandbox-frame';
        worker.iframe.dataset.extensionId = id;
    }
    const names = new Set<string>();
    const responses = new Map<number, boolean>();
    const post = worker.postMessage.bind(worker);
    let active = true;
    let allocated = false;
    let info: ScratchVM;
    let service: string | undefined;
    let registration: Promise<void> | undefined;
    let initialized = false;
    let resolve!: (service: ScratchVM) => void;
    let reject!: (cause: unknown) => void;
    const ready = new Promise<ScratchVM>((yes, no) => {
        resolve = yes; reject = no;
    });
    let settled = false;
    const waiting: {timer?: ReturnType<typeof setTimeout>; abort: () => void} = {abort: () => {}};
    const stopWaiting = () => {
        clearTimeout(waiting.timer);
        if (signal) signal.removeEventListener('abort', waiting.abort);
    };
    const dispose = () => {
        if (!active) return;
        active = false;
        stopWaiting();
        const errors: unknown[] = [];
        for (const name of names) {
            if (dispatch.services[name] === worker) {
                delete dispatch.services[name];
            } else {
                errors.push(failure('HOST_RECOVERY_REQUIRED', 'Owned sandbox service was replaced'));
            }
        }
        dispatch.workers = dispatch.workers.filter((item: unknown) => item !== worker);
        for (const responseId of responses.keys()) {
            const callbacks = dispatch.callbacks[responseId];
            if (callbacks) {
                delete dispatch.callbacks[responseId];
                callbacks[1](failure('EXTENSION_UNLOADED', 'The sandbox service was unloaded'));
            }
        }
        responses.clear();
        if (manager.workerURLs[workerId] === url) delete manager.workerURLs[workerId];
        terminateWorker(worker);
        if (errors.length) throw new AggregateError(errors, 'Sandbox service cleanup failed');
    };
    const fail = (cause: unknown) => {
        if (settled) return;
        settled = true;
        try {
            dispose();
        } catch (cleanupError) {
            cause = new AggregateError([cause, cleanupError], 'Sandbox initialization and cleanup failed');
        }
        reject(cause);
    };
    waiting.abort = () => fail(failure('CANCELLED', 'Sandbox registration cancelled'));
    const reply = (message: ScratchVM, result?: unknown, error?: unknown) => {
        if (active) {
            post(error ? {responseId: message.responseId, error: String(error)} :
                {responseId: message.responseId, result});
        }
    };
    const complete = () => {
        if (settled || !initialized || !info || !service) return;
        settled = true;
        stopWaiting();
        resolve(Object.freeze({id, info, service, workerId, dispose}));
    };
    worker.postMessage = (message: ScratchVM, transfer?: unknown) => {
        if (!active) throw failure('EXTENSION_UNLOADED', 'The sandbox service was unloaded');
        if (message.service && typeof message.responseId !== 'undefined') {
            responses.set(message.responseId, names.has(message.service) && message.method !== 'getInfo');
        }
        return post(message, transfer);
    };
    worker.onmessage = (event: {data: ScratchVM}) => {
        if (!active) return;
        const message = event.data;
        if (!message || typeof message !== 'object') return;
        if (diagnosticSource && message.failedCallStack) {
            // Keep at most one for each pending call of the extension.
            if (stacks.length < pendingCalls()) stacks.push(message.failedCallStack);
            return;
        }
        if (!message.service) {
            // A sandbox cannot inject a response into another channel's pending call.
            if (!responses.has(message.responseId)) return;
            const isExtensionCall = responses.get(message.responseId);
            responses.delete(message.responseId);
            dispatch._onMessage(worker, event);
            const stack = isExtensionCall && message.error ? stacks.shift() : null;
            if (!pendingCalls()) stacks.length = 0;
            if (diagnosticSource && stack && manager._loadedExtensions.get(id) === service) {
                const position = positionIn(stack, diagnosticSource);
                if (position) {
                    for (const listener of listeners) {
                        try {
                            listener({id, code, ...position});
                        } catch {
                            // Diagnostics are optional and cannot affect the service.
                        }
                    }
                }
            }
            return;
        }
        const args = message.args || [];
        try {
            if (message.service === 'extensions' && message.method === 'allocateWorker') {
                if (allocated) throw failure('REGISTRATION_FAILED', 'Sandbox allocated twice');
                allocated = true;
                reply(message, [workerId, runtimeURL]);
            } else if (message.service === 'dispatch' && message.method === 'setService') {
                const name = args[0];
                if (!allocated || name !== `extension.${workerId}.0` || names.size ||
                    Object.prototype.hasOwnProperty.call(dispatch.services, name)) {
                    throw failure('REGISTRATION_FAILED', 'Exactly one owned sandbox service must register');
                }
                names.add(name);
                dispatch.setServiceSync(name, worker);
                reply(message);
            } else if (message.service === 'extensions' && message.method === 'registerExtensionService') {
                const name = args[0];
                if (!names.has(name) || registration) {
                    throw failure('REGISTRATION_FAILED', 'Sandbox registration is not owned');
                }
                registration = dispatch.call(name, 'getInfo').then((metadata: ScratchVM) => {
                    if (!active) return;
                    if (!metadata || metadata.id !== id) {
                        throw failure('REGISTRATION_ID_MISMATCH', 'Extension getInfo().id differs from its Manifest');
                    }
                    if (manager.isBuiltinExtension(id) || manager._loadedExtensions.has(id)) {
                        throw failure('ID_CONFLICT', 'Extension ID is already registered');
                    }
                    info = metadata;
                    service = name;
                    reply(message);
                    complete();
                })
                    .catch((error: unknown) => {
                        reply(message, null, error); fail(error);
                    });
            } else if (message.service === 'extensions' && message.method === 'onWorkerInit') {
                if (args[0] !== workerId || args[1]) {
                    throw failure('REGISTRATION_FAILED', String(args[1] || 'Sandbox worker ID differs'));
                }
                initialized = true;
                reply(message);
                complete();
            } else {
                // No worker may select another VM service or reconstruct Scratch.vm through RPC.
                reply(message, null, failure('PERMISSION_DENIED', 'This sandbox cannot call host services'));
            }
        } catch (error) {
            reply(message, null, error); fail(error);
        }
    };
    dispatch.workers.push(worker);
    waiting.timer = setTimeout(() => fail(failure('REGISTRATION_TIMEOUT',
        'Sandbox extension did not register')), timeoutMs);
    if (signal) signal.addEventListener('abort', waiting.abort, {once: true});
    dispatch._remoteCall(worker, 'dispatch', 'handshake').catch(fail);
    return ready;
};
