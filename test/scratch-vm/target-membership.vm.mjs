// SPDX-License-Identifier: MPL-2.0
// Optional real-VM comparison. Run after npm run build, outside the test runner.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {cpus} from 'node:os';
import {resolve} from 'node:path';
import {installHostServices} from '../../dist/scratch-vm/runtime.js';

const require = createRequire(import.meta.url);
const root = process.env.SCRATCH_VM_PATH ? resolve(process.env.SCRATCH_VM_PATH) : 'scratch-vm';
const VM = require(root + '/src/virtual-machine');
const Sprite = require(root + '/src/sprites/sprite');
const Blocks = require(root + '/src/engine/blocks');

const withStage = process.argv.includes('--stage');
const firstIndex = withStage ? 2 : 1;

function compare (size, compiled, indexed) {
    const vm = new VM();
    const runtime = vm.runtime;
    vm.setCompilerOptions({enabled: compiled});
    installHostServices(vm, indexed ? {indexedTargetMembership: true} : undefined);
    const port = runtime.getThreadExecutionPort();
    if (withStage) {
        const stage = new Sprite(new Blocks(runtime), runtime).createClone();
        stage.isStage = true;
        runtime.addTarget(stage);
    }
    const blocks = new Blocks(runtime);
    const sprite = new Sprite(blocks, runtime);
    sprite.name = 'Benchmark';
    const owner = sprite.createClone();
    runtime.addTarget(owner);
    owner.createVariable('hits', 'hits', '', false);
    blocks.createBlock({
        id: 'count', opcode: 'data_changevariableby', parent: null, next: null, topLevel: true,
        inputs: {VALUE: {name: 'VALUE', block: 'one', shadow: 'one'}},
        fields: {VARIABLE: {name: 'VARIABLE', id: 'hits', value: 'hits'}}
    });
    blocks.createBlock({
        id: 'one', opcode: 'math_number', parent: 'count', next: null, shadow: true,
        inputs: {}, fields: {NUM: {name: 'NUM', value: '1'}}
    });
    const append = () => {
        const clone = owner.makeClone();
        runtime.addTarget(clone);
        return clone;
    };
    for (let i = 0; i < size; i++) append();

    const reads = {};
    const samples = {};
    // Observe the VM separately: compiled code can look for a missing stage in _pushThread.
    function countReads () {
        let current;
        const observe = targets => new Proxy(targets, {
            get (array, name, receiver) {
                if (current && typeof name === 'string' && /^\d+$/.test(name)) current.reads++;
                return Reflect.get(array, name, receiver);
            }
        });
        let list = observe(runtime.targets);
        Object.defineProperty(runtime, 'targets', {
            configurable: true, get: () => list, set: targets => { list = observe(targets); }
        });
        const push = runtime._pushThread;
        runtime._pushThread = function (...args) {
            current = current?.vm;
            return push.apply(this, args);
        };
        return (phase, target) => {
            current = reads[phase] = {reads: 0, vm: {reads: 0}};
            const thread = port.startScript('count', target);
            current = undefined;
            return thread;
        };
    }

    let countedStart;
    function launch (phase, target, mode) {
        const before = target.variables.hits.value;
        let thread;
        if (mode === 'count') {
            thread = countedStart(phase, target);
        } else {
            const start = performance.now();
            thread = port.startScript('count', target);
            const elapsed = (performance.now() - start) * 1000;
            if (mode === 'time') (samples[phase] ??= []).push(elapsed);
        }
        assert.equal(thread.target, target);
        assert.equal(!!thread.isCompiled, compiled);
        runtime._step();
        assert.equal(target.variables.hits.value, before + 1);
    }

    function cycle (mode) {
        runtime.emit('PROJECT_LOADED');
        const first = runtime.targets[firstIndex];
        const last = runtime.targets.at(-1);
        launch('initial', last, mode);
        launch('first', first, mode);
        launch('last', last, mode);
        runtime.disposeTarget(first);
        launch('shifted', last, mode);
        launch('appended', append(), mode);
        assert.throws(() => port.startScript('count', first), /not part of this runtime/);
    }

    try {
        for (let i = 0; i < 20; i++) cycle('warmup');
        for (let i = 0; i < 100; i++) cycle('time');
        // Install traps only after timing and keep the proxy identity stable across lookups.
        countedStart = countReads();
        cycle('count');
        assert.equal(reads.first.reads, indexed ? 1 : firstIndex + 1);
        assert.equal(reads.last.reads, indexed ? 1 : size + firstIndex);
        if (withStage) {
            assert.equal(reads.first.vm.reads + reads.last.vm.reads, 0);
        }
        for (const [phase, times] of Object.entries(samples)) {
            times.sort((a, b) => a - b);
            console.log([size, Number(compiled), Number(indexed), phase, reads[phase].reads, reads[phase].vm.reads,
                ((times[49] + times[50]) / 2).toFixed(3), times[94].toFixed(3)].join(','));
        }
    } finally {
        vm.quit();
    }
}

console.log(process.version, process.platform, process.arch, cpus()[0]?.model,
    'scratch-vm', require(root + '/package.json').version, {withStage});
console.log('clones,compiler,indexed,phase,membership_reads,vm_reads,median_us,p95_us');
for (const compiled of [false, true]) {
    for (const size of [10, 100, 250]) {
        for (const indexed of [false, true]) compare(size, compiled, indexed);
    }
}
