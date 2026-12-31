// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import {installHostServices, type ThreadExecutionOptions} from '../../dist/scratch-vm/runtime.js';

const indexed = {indexedTargetMembership: true};
const target = (id: number) => ({
    id,
    blocks: {getBlock: (key: string) => key === 'script' ? {parent: null} :
        key === 'child' ? {parent: 'script'} : null}
});
const foreign = /Target is not part of this runtime/;
const invalid = /Block is not the top of a script/;

function fixture(count: number, options?: ThreadExecutionOptions, events = true) {
    let reads = 0;
    const source = Array.from({length: count}, (_, index) => target(index));
    const targets = new Proxy(source, {get(list, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(list, key, receiver);
    }});
    const runtime = Object.assign(new EventEmitter(), {
        targets,
        sequencer: {timer: {}},
        _pushThread: (id: string, owner: object) => ({id, owner}),
        getThreadExecutionPort: undefined
    });
    if (!events) Object.assign(runtime, {off: undefined, removeListener: undefined});
    const vm = {runtime, extensionManager: {}, getHostParts: () => ({})};
    installHostServices(vm, options);
    const port = runtime.getThreadExecutionPort();
    return {runtime, vm, source, port, reads: () => reads, clear: () => { reads = 0; }};
}

test('the fast path is opt-in, fixed at installation, and requires removable listeners', () => {
    for (const {vm, source, runtime, port, reads} of [fixture(10), fixture(10, indexed, false)]) {
        installHostServices(vm, indexed);
        assert.equal(port, runtime.getThreadExecutionPort());
        assert.equal(runtime.listenerCount('targetWasRemoved'), 0);
        port.startScript('script', source[9]);
        port.startScript('script', source[9]);
        assert.equal(reads(), 20);
    }
});

for (const count of [10, 100, 1000]) {
    test(`indexed membership reads one slot per steady start, at both ends of ${count} targets`, () => {
        const {runtime, source, port, reads, clear} = fixture(count, indexed);
        port.startScript('script', source[0]);
        assert.equal(reads(), count);
        for (const owner of [source[0], source[count - 1]]) {
            clear();
            const first = port.startScript('script', owner);
            const second = port.startScript('script', owner);
            assert.equal(first.owner, owner);
            assert.notEqual(first, second);
            assert.equal(reads(), 2);
        }
        const added = target(count);
        runtime.emit('targetWasCreated', added);
        assert.throws(() => port.startScript('script', added), foreign);
        runtime.targets.push(added);
        clear();
        assert.equal(port.startScript('script', added).owner, added);
        assert.equal(reads(), 1);
    });
}

test('never authorizes another VM, an invalid block, or a same-ID replacement by a stale slot', () => {
    const {port, runtime, source} = fixture(3, indexed);
    const a = source[0];
    const b = source[1];
    port.startScript('script', a);
    assert.throws(() => port.startScript('script', fixture(3, indexed).source[0]), foreign);
    assert.throws(() => port.startScript('script', null), foreign);
    assert.throws(() => port.startScript('missing', a), invalid);
    assert.throws(() => port.startScript('child', a), invalid);
    runtime.targets.reverse();
    assert.equal(port.startScript('script', a).owner, a);
    const next = target(b.id);
    runtime.targets[1] = next;
    assert.equal(port.startScript('script', next).owner, next);
    assert.throws(() => port.startScript('script', b), foreign);
    runtime.targets = [target(0), target(1), target(2)];
    assert.throws(() => port.startScript('script', a), foreign);
    const inserted = target(3);
    runtime.targets.unshift(inserted);
    assert.equal(port.startScript('script', inserted).owner, inserted);
});

test('removal notification invalidates a clone during filter and before a same-ID append', () => {
    const {runtime, port, source} = fixture(3, indexed);
    const removed = source[1];
    const kept = source[2];
    port.startScript('script', removed);
    runtime.on('targetWasRemoved', owner => {
        assert.throws(() => port.startScript('script', owner), foreign);
        assert.equal(port.startScript('script', kept).owner, kept);
    });
    runtime.targets = runtime.targets.filter(owner => {
        if (owner !== removed) return true;
        runtime.emit('targetWasRemoved', owner);
        return false;
    });
    const replacement = target(removed.id);
    runtime.targets.push(replacement);
    assert.equal(port.startScript('script', replacement).owner, replacement);
    assert.equal(port.startScript('script', kept).owner, kept);
    assert.throws(() => port.startScript('script', removed), foreign);
});

test('project reload and runtime disposal drop the index while allowing port reuse', () => {
    const {vm, runtime, port, source, clear, reads} = fixture(10, indexed);
    port.startScript('script', source[0]);
    runtime.emit('PROJECT_LOADED');
    clear();
    port.startScript('script', source[0]);
    assert.equal(reads(), 10);
    for (let i = 0; i < 2; ++i) {
        runtime.targets = [];
        runtime.emit('RUNTIME_DISPOSED');
        for (const event of ['targetWasRemoved', 'RUNTIME_DISPOSED']) {
            assert.equal(runtime.listenerCount(event), 0);
        }
        assert.equal(runtime.listenerCount('PROJECT_LOADED'), 1);
        runtime.targets = [target(i)];
        installHostServices(vm, indexed);
        assert.equal(port, runtime.getThreadExecutionPort());
        assert.throws(() => port.startScript('script', source[0]), foreign);
        const fresh = runtime.targets[0];
        assert.equal(port.startScript('script', fresh).owner, fresh);
        assert.equal(runtime.listenerCount('targetWasRemoved'), 1);
    }
});

test('the first start after project replacement may happen inside a removal callback', () => {
    const {runtime, port} = fixture(1, indexed);
    runtime.on('targetWasRemoved', removed => {
        assert.throws(() => port.startScript('script', removed), foreign);
    });
    runtime.targets = [];
    runtime.emit('RUNTIME_DISPOSED');
    runtime.targets = [target(0)];
    runtime.emit('PROJECT_LOADED');
    runtime.emit('targetWasRemoved', runtime.targets[0]);
    runtime.targets = [];
});
