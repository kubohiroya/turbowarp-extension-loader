import test from 'node:test';
import assert from 'node:assert/strict';
import Zip from '@turbowarp/jszip';
import {createProjectPackager} from '@kubohiroya/turbowarp-extension-loader/packager-handoff';
function fixture(readProject = async () => true) {
    const transfers: unknown[] = [];
    const popup = {closed: false, location: {href: ''}, close() {this.closed=true;}, postMessage(...args: unknown[]) {transfers.push(args);}};
    const bytes = new ArrayBuffer(3);
    const errors: unknown[]=[];
    const options = {enabled: true, zip: Zip, readProject, page: () => 'https://editor.test/plus-packager.html', origin: () => 'https://editor.test',
        serialize: async () => bytes, withBusy: async <T>(operation: () => Promise<T>) => operation(), reportError: (error: unknown) => {errors.push(error);}};
    return {popup,transfers,bytes,errors,options,packager:createProjectPackager(options)!};
}
test('handoff accepts only its own popup and origin, and transfers the project once', async () => {
    const f=fixture(); let title='First';
    await f.packager.open({popup:f.popup,vm:{},name:()=>title,fallbackURL:'https://packager.test'});
    const event={data:{twPlusPackage:{type:'ready'}},origin:'https://editor.test',source:f.popup};
    assert.equal(f.packager.handleMessage({...event,origin:'https://evil.test'}),false);
    assert.equal(f.packager.handleMessage({...event,source:{...f.popup}}),false);
    title='Latest'; assert.equal(f.packager.handleMessage(event),true);
    assert.deepEqual(f.transfers,[[{twPlusPackage:{type:'project',bytes:f.bytes,name:'Latest'}},'https://editor.test',[f.bytes]]]);
    assert.equal(f.packager.handleMessage(event),false);
});
test('ordinary projects retain the upstream route and a closed popup is never serialized', async () => {
    const f=fixture(async () => false);
    await f.packager.open({popup:f.popup,vm:{},name:()=>'',fallbackURL:'https://packager.test'});
    assert.equal(f.popup.location.href,'https://packager.test');
    f.popup.closed=true;
    const p=createProjectPackager({...f.options,serialize:async () => {assert.fail('closed popup was serialized');}})!;
    await p.open({popup:f.popup,vm:{},name:()=>'',fallbackURL:''});
    assert.equal(createProjectPackager({...f.options,enabled:false}),null);
});
test('claim cancels the upstream import before navigation; serialization errors close the popup', async () => {
    const f=fixture();
    assert.equal(await f.packager.claim({source:f.popup,buffer:f.bytes,name:()=>'',cancelImport:()=>assert.equal(f.popup.location.href,'')}),true);
    assert.equal(f.popup.location.href,f.options.page());
    const failure=new Error('save failed');
    const broken=createProjectPackager({...f.options,serialize:async()=>{throw failure;}})!;
    await broken.open({popup:f.popup,vm:{},name:()=>'',fallbackURL:''});
    assert.equal(f.popup.closed,true); assert.deepEqual(f.errors,[failure]);
});
test('a project without a manifest goes to the Plus Packager only when it uses a built-in of the host', async () => {
    const sb3 = async (project: Record<string, unknown>) => {
        const zip = new Zip();
        zip.file('project.json', JSON.stringify({targets: [], monitors: [], meta: {semver: '3.0.0'}, ...project}));
        return zip.generateAsync({type: 'arraybuffer'});
    };
    const route = async (bytes: ArrayBuffer, builtinExtensions?: string[]) => {
        const f = fixture();
        const {readProject: _, ...options} = f.options;
        const packager = createProjectPackager({...options, serialize: async () => bytes, builtinExtensions})!;
        await packager.open({popup: f.popup, vm: {}, name: () => '', fallbackURL: 'https://packager.test'});
        return f.popup.location.href;
    };
    const plus = 'https://editor.test/plus-packager.html';
    const builtin = await sb3({extensions: ['pen', 'twplusactorstate']});
    assert.equal(await route(builtin, ['twplusactorstate']), plus);
    assert.equal(await route(builtin), 'https://packager.test', 'without the option, the upstream route is kept');
    assert.equal(await route(await sb3({extensions: ['pen']}), ['twplusactorstate']), 'https://packager.test');
    // The standard Packager's HTML would not start with the custom extension beside the built-in one.
    const targets = [{blocks: {a: {opcode: 'twplusactorstate_save'}, b: [12, 'score', 'id', 0, 0]}}];
    for (const custom of ['https://example.test/x.js', 'data:application/javascript,1']) {
        const mixed = await sb3({targets, extensions: ['twplusactorstate', 'custom'], extensionURLs: {custom}});
        assert.equal(await route(mixed, ['twplusactorstate']), plus);
        assert.equal(await route(mixed), 'https://packager.test');
        const f = fixture();
        const {readProject: _, ...options} = f.options;
        let cancelled = 0;
        assert.equal(await createProjectPackager({...options, builtinExtensions: ['twplusactorstate']})!.claim(
            {source: f.popup, buffer: mixed, name: () => '', cancelImport: () => { cancelled++; }}), true);
        assert.deepEqual([f.popup.location.href, cancelled], [plus, 1]);
    }
    // Listing a built-in for a stage setting, with none of its blocks, does not stop the standard Packager.
    const listed = {extensions: ['twplusactorstate', 'custom'], extensionURLs: {custom: 'data:,'}};
    assert.equal(await route(await sb3(listed), ['twplusactorstate']), 'https://packager.test');
    assert.equal(await route(await sb3({...listed, monitors: [{opcode: 'twplusactorstate_value'}]}), ['twplusactorstate']), plus);
    // The standard Packager starts a project whose extensions all have a URL, even under a built-in's ID.
    assert.equal(await route(await sb3({extensions: ['pen', 'custom'], extensionURLs: {custom: 'data:,'}}), ['twplusactorstate']), 'https://packager.test');
    assert.equal(await route(await sb3({targets, extensions: ['twplusactorstate'], extensionURLs: {twplusactorstate: 'data:,'}}), ['twplusactorstate']), 'https://packager.test');
    assert.equal(await route(await sb3({extensions: [], turboWarpPlus: {schemaVersion: 1, extensions: []}}), ['twplusactorstate']), plus);
});
test('the page is told which extensions the editor runs in the sandbox', async () => {
    const vm = {extensionManager: {_loadedExtensions: new Map([['boxed', 'extension.0.boxed'], ['open', 'unsandboxed.1.open'], ['pen', 'extension_0_pen']])}};
    const sent = async (hand: (f: ReturnType<typeof fixture>) => Promise<unknown>) => {
        const f = fixture();
        await hand(f);
        f.packager.handleMessage({data: {twPlusPackage: {type: 'ready'}}, origin: 'https://editor.test', source: f.popup});
        return (f.transfers[0] as [{twPlusPackage: {sandboxed?: string[]}}])[0].twPlusPackage.sandboxed;
    };
    assert.deepEqual(await sent(f => f.packager.open({popup: f.popup, vm, name: () => '', fallbackURL: ''})), ['boxed']);
    assert.deepEqual(await sent(f => f.packager.claim({source: f.popup, buffer: f.bytes, name: () => '', cancelImport() {}, vm})), ['boxed']);
});
