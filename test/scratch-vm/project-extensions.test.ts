import test from 'node:test';
import assert from 'node:assert/strict';
import {createProjectIO} from '@kubohiroya/turbowarp-extension-loader/project-codec';
import {installExtensionLoader, withProjectSerialization} from '@kubohiroya/turbowarp-extension-loader/scratch-vm';
import {vmRequire} from './vm.ts';

const Zip = vmRequire('@turbowarp/jszip');
const spec = (id: string, dependencies: string[] = []) => ({
    id, dependencies, source: {type: 'embedded-file', path: `extensions/${id}.js`},
    execution: 'unsandboxed', sha256: 'a'.repeat(64)
});
const specs = [spec('base'), spec('middle', ['base']), spec('used', ['middle']), spec('unused'), spec('stored')];
const saved = (project: object) => JSON.stringify(project);
const parse = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));

function setup(sprite = {}) {
    const requests = [];
    const loaded = new Map<string, string>();
    const globalData: Record<string, unknown> = {};
    const localData: Record<string, unknown> = {};
    const native = {targets: [{}], extensions: [] as string[]};
    const vm = {
        runtime: {extensionStorage: globalData, targets: [{isOriginal: false}, {isOriginal: true, extensionStorage: localData}]},
        extensionManager: {_loadedExtensions: loaded, getExtensionURLs: () => ({custom: 'https://example.org/custom.js'})},
        async loadProject(input) {
            const json = input instanceof Uint8Array ? JSON.parse(await (await Zip.loadAsync(input)).file('project.json').async('string')) : input;
            await this._loadExtensions([], new Map(Object.entries(json.extensionURLs ?? {})));
        },
        async _loadExtensions(ids, urls) {
            requests.push([[...ids], [...urls]]);
            for (const id of ids) loaded.set(id, id);
        },
        toJSON(target?: string) { return target ? saved(sprite) : saved(native); },
        _saveProjectZip() { return new Zip().file('project.json', this.toJSON()); },
        saveProjectSb3DontZip() { return {'project.json': new TextEncoder().encode(this.toJSON())}; }
    };
    const dispose = installExtensionLoader({vm, projectIO: createProjectIO({zip: Zip}), transactionalRegistration: true}, {
        async load(manifest) {
            const ids = manifest.extensions.map(s => s.id);
            for (const id of ids) loaded.set(id, id);
            return {ids};
        },
        async unload() { for (const {id} of specs) loaded.delete(id); }
    });
    return {vm, native, requests, loaded, globalData, localData, dispose};
}

test('one save selects dependency closure, data and companion files without changing the open project', async () => {
    const {vm, native, loaded, globalData, localData, dispose} = setup();
    const zip = new Zip().file('project.json', saved({targets: [], extensionURLs: {unused: 'old URL'},
        turboWarpPlus: {schemaVersion: 1, extensions: specs}})).file('other.txt', 'retain');
    for (const {source} of specs) zip.file(source.path, 'code');
    await vm.loadProject(await zip.generateAsync({type: 'uint8array'}));
    native.extensions = ['used'];
    localData.stored = {value: 42};
    globalData.stored = false;
    loaded.set('pen', 'pen');
    loaded.set('custom', 'custom');
    const off = {includeUnusedExtensions: false};
    const files = withProjectSerialization(vm, off, () => vm.saveProjectSb3DontZip());
    const project = parse(files['project.json']);
    assert.deepEqual(project.turboWarpPlus.extensions.map(s => s.id), ['base', 'middle', 'used', 'stored']);
    assert.deepEqual(project.extensionURLs, {});
    assert.deepEqual(project.extensionStorage, {stored: false});
    assert.deepEqual(project.targets[0].extensionStorage, {stored: {value: 42}});
    assert.ok(files['extensions/base.js'] && files['other.txt']);
    assert.equal(files['extensions/unused.js'], undefined);
    const archive = withProjectSerialization(vm, off, () => vm._saveProjectZip());
    assert.equal(archive.file('extensions/unused.js'), null);
    assert.deepEqual(JSON.parse(await archive.file('project.json').async('string')), project);
    assert.equal(loaded.has('unused'), true);
    assert.equal(withProjectSerialization(vm, off, () => vm.toJSON('sprite')), '{}');
    for (const options of [{}, {includeUnusedExtensions: true}, {...off, extensionSnapshot: true}]) {
        const all = withProjectSerialization(vm, options, () => vm.saveProjectSb3DontZip());
        const json = parse(all['project.json']);
        assert.equal(json.turboWarpPlus.extensions.length, specs.length);
        assert.ok(all['extensions/unused.js']);
        assert.equal(json.extensions.includes('pen'), 'includeUnusedExtensions' in options);
        assert.equal(json.extensionURLs.custom, 'includeUnusedExtensions' in options ? 'https://example.org/custom.js' : undefined);
    }
    await dispose();
});

test('restore requests only explicit projects through the native permission path and isolates the next project', async () => {
    const {vm, requests, dispose} = setup();
    const project = {extensions: ['pen', 'custom'], extensionURLs: {custom: 'https://example.org/custom.js'}};
    await vm.loadProject(project);
    assert.deepEqual(requests[0][0], []);
    for (const includeUnusedExtensions of [true, false]) {
        await vm.loadProject({...project, turboWarpPlusProject: {schemaVersion: 1, includeUnusedExtensions}});
        assert.deepEqual(requests.at(-1), [project.extensions, Object.entries(project.extensionURLs)]);
    }
    await vm.loadProject({extensions: []});
    const next = withProjectSerialization(vm, {includeUnusedExtensions: true}, () => JSON.parse(vm.toJSON()));
    assert.deepEqual(next.extensions, []);
    assert.equal(next.extensionURLs, undefined);
    await dispose();
});

test('the VM counts detached blocks and visible monitors but never a palette entry or a hidden monitor alone', async () => {
    const VM = vmRequire('scratch-vm/src/virtual-machine');
    const Monitor = vmRequire('scratch-vm/src/engine/monitor-record');
    const vm = new VM();
    const dispose = installExtensionLoader({vm, projectIO: createProjectIO({zip: Zip}), transactionalRegistration: true},
        {async load() {return {ids: []};}, async unload() {}});
    const stage = {isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {},
        currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 0, tempo: 60, videoTransparency: 50,
        videoState: 'on', textToSpeechLanguage: null};
    const project = {targets: [stage], monitors: [], extensions: [], meta: {semver: '3.0.0', agent: '', vm: '0.2.0'}};
    await vm.loadProject(project);
    vm.extensionManager.loadExtensionIdSync('pen');
    const ids = (includeUnusedExtensions: boolean) => withProjectSerialization(vm, {includeUnusedExtensions},
        () => JSON.parse(vm.toJSON()).extensions);
    assert.deepEqual(ids(false), []);
    assert.deepEqual(ids(true), ['pen']);
    assert.equal(vm.extensionManager.isExtensionLoaded('pen'), true);
    vm.runtime.requestAddMonitor(new Monitor({id: 'tempo', opcode: 'music_getTempo', visible: false}));
    assert.deepEqual(ids(false), []);
    vm.runtime.requestUpdateMonitor({id: 'tempo', visible: true});
    assert.deepEqual(ids(false), ['music']);
    vm.runtime.targets[0].blocks.createBlock({opcode: 'pen_clear', id: 'detached', inputs: {}, fields: {},
        next: null, parent: null, shadow: false, topLevel: true, x: 40, y: 30});
    assert.deepEqual(ids(false), ['pen', 'music']);
    await dispose();
});

test('a legacy project keeps live data for manifest providers without adding unused extensions', async () => {
    const {vm, native, loaded, globalData, localData, dispose} = setup();
    const definitions = [{kind: 'symbol', id: 'go', use: 'event', scope: 'global'},
        {kind: 'constant', id: 'number', value: '005', future: {unit: 'tag'}}];
    const project = {targets: [{}], turboWarpPlus: {schemaVersion: 1, extensions: [spec('stored'), spec('used')]}};
    const zip = new Zip().file('project.json', saved(project));
    for (const item of project.turboWarpPlus.extensions) zip.file(item.source.path, 'code');
    await vm.loadProject(await zip.generateAsync({type: 'uint8array'}));
    native.extensions = ['used'];
    loaded.set('custom', 'custom');
    loaded.set('pen', 'pen');
    Object.assign(globalData, {stored: false, custom: 42});
    Object.assign(localData, {stored: {version: 1, definitions}, pen: 'unrelated', stale: 'missing'});
    for (const json of [JSON.parse(vm.toJSON()), parse(vm.saveProjectSb3DontZip()['project.json']),
        JSON.parse(await vm._saveProjectZip().file('project.json').async('string'))]) {
        assert.deepEqual(json.targets[0].extensionStorage, {stored: {version: 1, definitions}});
        assert.deepEqual(json.extensionStorage, {stored: false});
        assert.deepEqual(json.extensions, ['used', 'stored']);
        assert.deepEqual(json.extensionURLs, {});
        assert.equal(json.turboWarpPlusProject, undefined);
    }
    assert.equal(vm.toJSON('sprite'), '{}');
    loaded.delete('stored');
    assert.equal(JSON.parse(vm.toJSON()).targets[0].extensionStorage, undefined);
    loaded.set('stored', 'stored');
    delete localData.stored;
    assert.equal(JSON.parse(vm.toJSON()).targets[0].extensionStorage, undefined);
    await vm.loadProject({targets: [{}]});
    localData.stored = 'previous project';
    assert.equal(vm.toJSON(), saved(native));
    await dispose();
});

test('sprite export keeps its own manifest provider data without exporting the project or requesting code', async () => {
    const sprite = {extensions: ['used'], extensionStorage: {used: 'native'}};
    const {vm, loaded, globalData, localData, dispose} = setup(sprite);
    const zip = new Zip().file('project.json', saved({targets: [{}],
        turboWarpPlus: {schemaVersion: 1, extensions: [spec('used'), spec('stored')]}}));
    for (const id of ['used', 'stored']) zip.file(`extensions/${id}.js`, 'code');
    await vm.loadProject(await zip.generateAsync({type: 'uint8array'}));
    const stored = {version: 1, definitions: [
        {id: 'mine', kind: 'symbol', scope: 'sprite', use: 'event', future: {unit: 'tag'}},
        {id: 'code', kind: 'constant', scope: 'sprite', value: '005'}
    ]};
    globalData.stored = 'global';
    localData.stored = 'another sprite';
    loaded.set('external', 'external');
    const storage = {stored, external: 'not in manifest', used: null};
    Object.assign(vm.runtime, {getTargetById: (id: string) => id === 'missing' ? undefined :
        {isOriginal: id !== 'clone', isStage: id === 'stage', extensionStorage: storage}});
    const expected = {...sprite, extensionStorage: {used: 'native', stored}};
    assert.deepEqual(JSON.parse(vm.toJSON('owner')), expected);
    for (const includeUnusedExtensions of [false, true]) {
        const json = withProjectSerialization(vm, {includeUnusedExtensions}, () => vm.toJSON('owner'));
        assert.deepEqual(JSON.parse(json), expected);
    }
    for (const id of ['clone', 'stage', 'missing']) assert.equal(vm.toJSON(id), saved(sprite));
    loaded.delete('stored');
    assert.equal(vm.toJSON('owner'), saved(sprite));
    await vm.loadProject({targets: [{}]});
    loaded.set('stored', 'stored');
    assert.equal(vm.toJSON('owner'), saved(sprite));
    await dispose();
});

test('supplementing an original keeps the VM’s own storage, ignoring clones and empty data', async () => {
    const {vm, native, dispose} = setup();
    const zip = new Zip().file('project.json', saved({targets: [{}],
        turboWarpPlus: {schemaVersion: 1, extensions: [spec('stored')]}})).file('extensions/stored.js', 'code');
    await vm.loadProject(await zip.generateAsync({type: 'uint8array'}));
    native.targets = [{extensionStorage: {native: 'keep'}}, {}];
    vm.runtime.targets = [
        {isOriginal: false, extensionStorage: {stored: 'clone'}},
        {isOriginal: true, extensionStorage: {stored: 0}},
        {isOriginal: true, extensionStorage: {stored: null}}
    ];
    assert.deepEqual(JSON.parse(vm.toJSON()).targets, [{extensionStorage: {native: 'keep', stored: 0}}, {}]);
    assert.deepEqual(native.targets, [{extensionStorage: {native: 'keep'}}, {}]);
    await dispose();
});
