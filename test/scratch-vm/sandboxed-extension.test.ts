// @ts-nocheck -- moved from the VM fork, whose hand-built stand-ins were never typed
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadSandboxedExtension} from '../../dist/scratch-vm/sandboxed-extension.js';
import {vmModules} from './vm.ts';

const Dispatcher = vmModules.dispatch.constructor;
const load = (manager, dispatch, request, Worker, listeners) =>
    loadSandboxedExtension(manager, dispatch, request, () => new Worker(), listeners);

const setup = ({metadataId = 'sample', silent = false, duplicate = false} = {}) => {
    const dispatch = new Dispatcher();
    const manager = {nextExtensionWorker: 0,
        workerURLs: [],
        _loadedExtensions: new Map(),
        isBuiltinExtension: () => false};
    const workers = [];
    class Worker {
        constructor () {
            this.isRemote = true;
            this.iframe = {dataset: {}};
            this.callbacks = new Map();
            this.nextId = 10000;
            this.terminated = false;
            workers.push(this);
        }
        postMessage (message) {
            if (silent) return;
            if (message.service) {
                const result = message.method === 'getInfo' ? {id: metadataId, blocks: []} : 42;
                const {stack, ...response} = this.response || {result};
                if (stack) queueMicrotask(() => this.onmessage({data: {failedCallStack: stack}}));
                queueMicrotask(() => this.onmessage({data: {responseId: message.responseId, ...response}}));
                if (message.method === 'handshake') this.run().catch(() => {});
            } else {
                const callback = this.callbacks.get(message.responseId);
                if (!callback) return;
                this.callbacks.delete(message.responseId);
                if (message.error) callback.reject(new Error(message.error));
                else callback.resolve(message.result);
            }
        }
        request (service, method, args = []) {
            return new Promise((resolve, reject) => {
                const responseId = this.nextId++;
                this.callbacks.set(responseId, {resolve, reject});
                queueMicrotask(() => this.onmessage({data: {service, method, args, responseId}}));
            });
        }
        async run () {
            const [id] = await this.request('extensions', 'allocateWorker');
            const service = `extension.${id}.0`;
            await this.request('dispatch', 'setService', [service]);
            if (duplicate) await this.request('dispatch', 'setService', [service]);
            await this.request('extensions', 'registerExtensionService', [service]);
            await this.request('extensions', 'onWorkerInit', [id]);
        }
        terminate () {
            this.terminated = true;
            this.onmessage = () => {};
        }
    }
    return {dispatch, manager, Worker, workers};
};

test('owned sandbox RPC registers only its ID and releases service, worker URL and frame', async () => {
    const {manager, dispatch, Worker, workers} = setup();
    const owned = await load(manager, dispatch, {id: 'sample', code: 'verified code'}, Worker);
    assert.equal(owned.id, 'sample');
    assert.equal(owned.info.id, 'sample');
    assert.equal(dispatch.workers.length, 1);
    assert.equal(await dispatch.call(owned.service, 'value'), 42);
    assert.equal(workers[0].iframe.dataset.testid, 'tw-plus-sandbox-frame');
    assert.equal(workers[0].iframe.dataset.extensionId, 'sample');
    await assert.rejects(workers[0].request('runtime', 'getEditingTarget'),
        /PERMISSION_DENIED|cannot call host services/);
    owned.dispose();
    owned.dispose();
    assert.equal(workers[0].terminated, true);
    assert.deepEqual(Object.keys(dispatch.services), []);
    assert.deepEqual(Object.keys(dispatch.callbacks), []);
    assert.equal(dispatch.workers.length, 0);
    assert.deepEqual(Object.keys(manager.workerURLs), []);
});

test('ID mismatch and extra registration remove all owned resources without VM registration', async () => {
    for (const options of [{metadataId: 'impostor'}, {duplicate: true}]) {
        const {manager, dispatch, Worker, workers} = setup(options);
        await assert.rejects(load(manager, dispatch, {id: 'sample', code: 'verified code'}, Worker),
            error => ['REGISTRATION_ID_MISMATCH', 'REGISTRATION_FAILED'].includes(error.code));
        assert.equal(workers[0].terminated, true);
        assert.equal(manager._loadedExtensions.size, 0);
        assert.deepEqual(Object.keys(dispatch.services), []);
        assert.equal(dispatch.workers.length, 0);
        assert.deepEqual(Object.keys(manager.workerURLs), []);
    }
});

test('sandbox responses cannot resolve or remove a different channel callback', async () => {
    const {manager, dispatch, Worker, workers} = setup();
    const owned = await load(manager, dispatch, {id: 'sample', code: 'verified code'}, Worker);
    let injected = false;
    const foreignId = dispatch._storeCallbacks(() => {
        injected = true;
    }, () => {
        injected = true;
    });
    const foreignCallback = dispatch.callbacks[foreignId];
    workers[0].onmessage({data: {responseId: foreignId, result: 'forged'}});
    workers[0].onmessage({data: {responseId: 999999, result: 'unknown'}});
    assert.equal(injected, false);
    assert.equal(dispatch.callbacks[foreignId], foreignCallback);
    assert.equal(await dispatch.call(owned.service, 'value'), 42);
    owned.dispose();
    assert.equal(dispatch.callbacks[foreignId], foreignCallback);
    delete dispatch.callbacks[foreignId];
});

test('owned sandbox diagnostics preserve the rejection and pass only the position from its pending call', async () => {
    const {manager, dispatch, Worker, workers} = setup();
    const diagnostics = [];
    const owned = await load(manager, dispatch, {id: 'sample', code: 'verified code'}, Worker,
        new Set([diagnostic => diagnostics.push(diagnostic)]));
    const stack = position => `Error: extension error\n    at /private/file.js:1:1\n    at Sample.value (tw-plus-extension-development-${owned.workerId}.js:${position})`;
    manager._loadedExtensions.set(owned.id, owned.service);
    const worker = workers[0];
    worker.response = {error: 'extension error', stack: stack('4:5')};
    worker.onmessage({data: {failedCallStack: stack('9:9')}});
    worker.onmessage({data: {responseId: 9000, error: 'forged'}});
    assert.deepEqual(diagnostics, []);
    await assert.rejects(dispatch.call(owned.service, 'value'), error => error === 'extension error');
    assert.deepEqual(diagnostics, [{id: 'sample', code: 'verified code', line: 4, column: 5}]);
    for (const other of [stack('0:5'), stack('4:5').replace('tw-plus', 'x-tw-plus'), stack('4:5').padEnd(20000), 7]) {
        worker.response.stack = other;
        await assert.rejects(dispatch.call(owned.service, 'value'), error => error === 'extension error');
    }
    assert.equal(diagnostics.length, 1);
    owned.dispose();
});

test('timeout and cancellation dispose a stalled worker and reject pending RPC', async () => {
    for (const abort of [false, true]) {
        const {manager, dispatch, Worker, workers} = setup({silent: true});
        const controller = new AbortController();
        const loading = load(manager, dispatch, {id: 'sample',
            code: 'verified code',
            signal: controller.signal,
            timeoutMs: 5}, Worker);
        if (abort) controller.abort();
        await assert.rejects(loading, {code: abort ? 'CANCELLED' : 'REGISTRATION_TIMEOUT'});
        assert.equal(workers[0].terminated, true);
        assert.deepEqual(Object.keys(dispatch.callbacks), []);
        assert.deepEqual(Object.keys(dispatch.services), []);
        assert.equal(dispatch.workers.length, 0);
    }
});
