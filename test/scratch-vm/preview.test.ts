import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPreviewVmWithDispatch} from '@kubohiroya/turbowarp-extension-loader/scratch-vm/runtime';

test('construction preserves accessors, flags and the absence of services even on failure', async () => {
    const services = {other: Symbol('other')};
    Object.defineProperty(services, 'extensions', {
        get() {throw new Error('getter should not run');}, configurable: true
    });
    const before = Object.getOwnPropertyDescriptors(services);
    let fail = true;
    class VM {
        securityManager = {canLoadExtensionFromProject: () => true};
        extensionManager = {loadExtensionURL: async () => true, loadExtensionIdSync: () => true};
        constructor() {
            assert.deepEqual(Reflect.ownKeys(services), ['other']);
            Object.assign(services, {runtime: {}, extensions: {}});
            if (fail) throw new Error('failed during construction');
        }
    }
    assert.throws(() => createPreviewVmWithDispatch(VM, {services}), /failed during construction/);
    assert.deepEqual(Object.getOwnPropertyDescriptors(services), before);
    fail = false;
    const preview = createPreviewVmWithDispatch(VM, {services});
    assert.deepEqual(Object.getOwnPropertyDescriptors(services), before);
    assert.equal(preview.securityManager.canLoadExtensionFromProject(), false);
    assert.throws(() => preview.extensionManager.loadExtensionIdSync(), /cannot load extensions/);
    await assert.rejects(preview.extensionManager.loadExtensionURL(), /cannot load extensions/);
});

test('a locked second slot or a sealed table fails before touching the first slot', () => {
    const table = Object.defineProperty({runtime: 1}, 'extensions', {value: 2});
    for (const services of [table, Object.preventExtensions({runtime: 3})]) {
        const before = Object.getOwnPropertyDescriptors(services);
        const construct = class {
            securityManager = {};
            extensionManager = {};
            constructor() {assert.fail('unexpected constructor');}
        };
        assert.throws(() => createPreviewVmWithDispatch(construct, {services}), TypeError);
        assert.deepEqual(Object.getOwnPropertyDescriptors(services), before);
    }
});
