// @ts-nocheck -- drives the untyped VM
import {test} from 'node:test';
import assert from 'node:assert';
import {installHostServices} from '../../dist/scratch-vm/runtime.js';
import {vmModules, vmRequire} from './vm.ts';

const VM = vmRequire('scratch-vm/src/virtual-machine.js');
const {ScriptTreeGenerator} = vmRequire('scratch-vm/src/compiler/irgen.js');
const {BlockType, ArgumentType} = vmModules.ScratchCommon;

const text = value => [1, [10, value]];
const block = (opcode, parent, inputs, rest = {}) =>
    ({opcode, parent, next: null, inputs, fields: {}, shadow: false, topLevel: false, ...rest});
const result = {VARIABLE: ['result', 'result']};

// when flag clicked, set [result] to (holder [text] { set [result] to "ran" })
const project = {
    targets: [{
        isStage: true,
        name: 'Stage',
        variables: {result: ['result', '']},
        lists: {},
        broadcasts: {},
        blocks: {
            hat: block('event_whenflagclicked', null, {}, {next: 'set', topLevel: true, x: 0, y: 0}),
            set: block('data_setvariableto', 'hat', {VALUE: [3, 'holder', [10, '']]}, {fields: result}),
            holder: block('testholder_holder', 'set', {TEXT: text('value'), SUBSTACK: [2, 'inner']}),
            inner: block('data_setvariableto', 'holder', {VALUE: text('ran')}, {fields: result})
        },
        comments: {},
        currentCostume: 0,
        costumes: [],
        sounds: [],
        volume: 100,
        layerOrder: 0,
        tempo: 60,
        videoTransparency: 50,
        videoState: 'on',
        textToSpeechLanguage: null
    }],
    monitors: [],
    extensions: ['testholder'],
    meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
};

/** Runs the project on a VM that does or does not hand its compiler to the host. */
const run = async withCompiler => {
    const seen = [];
    class Holder {
        getInfo () {
            return {
                id: 'testholder',
                name: 'Holder',
                blocks: [{
                    opcode: 'holder',
                    blockType: BlockType.REPORTER,
                    text: 'holder [TEXT]',
                    branchCount: 1,
                    arguments: {TEXT: {type: ArgumentType.STRING}}
                }]
            };
        }
        holder (args, util) {
            seen.push({compiled: util.thread.isCompiled, block: util.thread.peekStack(), hasScript: 'SUBSTACK' in args});
            return args.TEXT;
        }
    }
    const vm = new VM();
    const parts = vm.getHostParts();
    vm.getHostParts = () => ({...parts, ScriptTreeGenerator: withCompiler ? ScriptTreeGenerator : undefined});
    installHostServices(vm);
    const errors = [];
    vm.runtime.on('COMPILE_ERROR', (target, error) => errors.push(String(error)));
    vm.extensionManager.addBuiltinExtension('testholder', Holder);
    await vm.loadProject(project);
    vm.greenFlag();
    vm.runtime._step();
    return {seen, errors, value: vm.runtime.getTargetForStage().lookupVariableById('result').value};
};

// The compiler's class is shared by every VM here, so the order of the two runs matters.
test('a script with a value block that holds a script is compiled', async () => {
    // This is the VM's own behaviour. Once it no longer fails, this wrapper can go.
    const before = await run(false);
    assert.strictEqual(before.errors.length, 1);
    assert.strictEqual(before.seen[0].compiled, false);
    assert.strictEqual(before.value, 'value');

    const after = await run(true);
    assert.deepStrictEqual(after, {
        seen: [{compiled: true, block: 'holder', hasScript: false}],
        errors: [],
        value: 'value'
    });

    const {descendCompatLayerInput} = ScriptTreeGenerator.prototype;
    await run(true);
    assert.strictEqual(ScriptTreeGenerator.prototype.descendCompatLayerInput, descendCompatLayerInput, 'wrapped once');
});
