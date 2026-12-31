// SPDX-License-Identifier: MPL-2.0
// Run after npm run build. Keep proxy instrumentation out of the timing pass.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {cpus, release} from 'node:os';
import {installHostServices} from '../../dist/scratch-vm/runtime.js';

const block = {parent: null};
const blocks = {getBlock: () => block};
const createTarget = () => ({blocks});

function measure (size, indexed) {
    const runtime = Object.assign(new EventEmitter(), {
        sequencer: {timer: {}},
        targets: Array.from({length: size}, createTarget),
        _pushThread: (id, target) => ({id, target})
    });
    installHostServices({runtime, extensionManager: {}, getHostParts: () => ({})},
        indexed ? {indexedTargetMembership: true} : undefined);
    const port = runtime.getThreadExecutionPort();
    const samples = {};
    const reads = {};

    function launch (phase, target, mode) {
        const targets = runtime.targets;
        if (mode === 'count') {
            reads[phase] = 0;
            runtime.targets = new Proxy(targets, {get (array, name, receiver) {
                if (typeof name === 'string' && /^\d+$/.test(name)) reads[phase]++;
                return Reflect.get(array, name, receiver);
            }});
        }
        const start = process.hrtime.bigint();
        const thread = port.startScript('script', target);
        const ns = Number(process.hrtime.bigint() - start);
        if (mode === 'count') runtime.targets = targets;
        if (mode === 'time') (samples[phase] ??= []).push(ns);
        assert.equal(thread.target, target);
    }

    function cycle (mode) {
        runtime.emit('PROJECT_LOADED');
        const first = runtime.targets[0];
        const last = runtime.targets.at(-1);
        launch('initial', last, mode);
        launch('first', first, mode);
        launch('last', last, mode);
        runtime.emit('targetWasRemoved', first);
        runtime.targets = runtime.targets.slice(1);
        launch('shifted', last, mode);
        const next = createTarget();
        runtime.targets.push(next);
        launch('appended', next, mode);
    }

    for (let i = 0; i < 200; i++) cycle('warmup');
    for (let i = 0; i < 1000; i++) cycle('time');
    cycle('count');
    assert.equal(reads.first, 1);
    assert.equal(reads.last, indexed ? 1 : size);
    assert.equal(reads.appended, indexed ? 1 : size);
    for (const [phase, values] of Object.entries(samples)) {
        values.sort((a, b) => a - b);
        console.log([size, Number(indexed), phase, reads[phase],
            (values[499] + values[500]) / 2, values[949]].join(','));
    }
    runtime.emit('RUNTIME_DISPOSED');
}

console.log(process.version, process.platform, release(), process.arch, cpus()[0]?.model);
console.log('targets,indexed,phase,reads,median_ns,p95_ns');
for (const size of [10, 100, 1000]) {
    for (const indexed of [false, true]) measure(size, indexed);
}
