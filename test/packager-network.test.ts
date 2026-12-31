import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {JSDOM} from 'jsdom';
import Zip from '@turbowarp/jszip';
import {configurePlusPackager, packagePlusHTML, packagePlusZIP, parseNetworkAddresses, prepareBuiltinPackage, restrictOfflineHTML} from '@kubohiroya/turbowarp-extension-loader/packager';
const {Packager} = createRequire(import.meta.url)('@turbowarp/packager');
const archiveOptions = {maxProjectBytes: 64 * 1024 * 1024, maxEntryBytes: 64 * 1024 * 1024};
const runtimeBundle = 'globalThis.TurboWarpPlusExtensionHost={installPlusExtensionHost:()=>({enabled:true})};';
const stage = {isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {}, currentCostume: 0, costumes: [], sounds: [],
    volume: 100, layerOrder: 0, tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null};
const prepare = async () => {
    const zip = new Zip();
    zip.file('project.json', JSON.stringify({targets: [stage], monitors: [], extensions: ['builtin'], meta: {semver: '3.0.0', vm: '2.0.0', agent: 'fixture'}}));
    // `prepareBuiltinPackage` reads only projects that use a built-in of the host.
    return prepareBuiltinPackage(await zip.generateAsync({type: 'uint8array'}), {zip: Zip, archiveOptions, builtinExtensions: ['builtin']});
};
const policies = (html: string) => [...html.matchAll(/http-equiv="Content-Security-Policy" content="([^"]*)"/g)].map(match => match[1]!);

test('only single encrypted origins are network addresses', () => {
    assert.deepEqual(parseNetworkAddresses('  api.example.com\nhttps://API.example.com/\nwss://live.example.com:8443\n\n'),
        ['https://api.example.com', 'wss://live.example.com:8443']);
    assert.deepEqual(parseNetworkAddresses(''), []);
    for (const address of ['http://a.test', 'https://*.a.test', '*', 'https://a.test/path', 'https://a.test/?q', 'https://u:p@a.test', 'data:,x',
        "https://a.test;script-src", "'self'", 'https:']) {
        assert.throws(() => parseNetworkAddresses(address), (error: {code?: string; address?: string}) =>
            error.code === 'INVALID_NETWORK_ADDRESS' && error.address === address, address);
    }
});

test('named addresses open connections and media, never scripts, and nothing else', async () => {
    const network = ['https://api.example.com'];
    const result = await packagePlusHTML(new Packager(), await prepare(), {archiveOptions, runtimeBundle, network});
    const policy = policies(new TextDecoder().decode(result.data))[0]!;
    assert.match(policy, /connect-src https:\/\/api\.example\.com;/);
    assert.match(policy, /img-src data: blob: https:\/\/api\.example\.com;/);
    assert.match(policy, /script-src 'unsafe-inline' 'unsafe-eval' blob: data:;/);
    for (const refused of [['https://*.example.com'], ['https://a.test', 'https://a.test'], ["https://a.test; script-src *"]]) {
        assert.throws(() => configurePlusPackager(new Packager(), {offline: true, projectBytes: new Uint8Array(1), manifest: {extensions: []}},
            {archiveOptions, runtimeBundle, network: refused}), {code: 'INVALID_NETWORK_ADDRESS'});
    }
    assert.match(policies(restrictOfflineHTML('<html><head></head></html>'))[0]!, /connect-src 'none';/);
});

test('without addresses the HTML neither asks nor changes', async () => {
    const packager = new Packager();
    configurePlusPackager(packager, await prepare(), {archiveOptions, runtimeBundle});
    assert.ok(!packager.options.custom.js.includes('askNetwork'));
    assert.equal(packager.options.target, 'html');
});

test('the ZIP holds the page, its script and the unchanged project, and may read only its own site', async () => {
    const prepared = await prepare();
    const result = await packagePlusZIP(new Packager(), prepared, {archiveOptions, runtimeBundle, zip: Zip,
        scaffoldingAssets: {scaffolding: '/* s */', 'scaffolding-min': '/* s */', addons: '/* a */'}});
    assert.equal(result.type, 'application/zip');
    const archive = await Zip.loadAsync(result.data);
    assert.deepEqual(Object.keys(archive.files).sort(), ['index.html', 'project.zip', 'script.js']);
    assert.deepEqual(await archive.file('project.zip')!.async('uint8array'), prepared!.projectBytes);
    const policy = policies(await archive.file('index.html')!.async('string'))[0]!;
    assert.match(policy, /script-src 'self' /);
    assert.match(policy, /connect-src 'self';/);
});

for (const [choice, expected] of [['allow', 'https://api.example.com'], ['deny', "'none'"]] as const) {
    test(`the project waits for the recipient, who can ${choice} the addresses`, async t => {
        const packager = new Packager();
        configurePlusPackager(packager, await prepare(), {archiveOptions, runtimeBundle, network: ['https://api.example.com']});
        const dom = new JSDOM('<head></head><body></body>', {runScripts: 'outside-only'});
        t.after(() => dom.window.close());
        const {document} = dom.window;
        // jsdom has no modal dialogs.
        (dom.window as any).HTMLDialogElement.prototype.showModal = function(this: HTMLElement) { this.setAttribute('open', ''); };
        let policy: string | undefined;
        const vm = (dom.window as any).vm = {loadProject: async (value: string) => {
            policy = document.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]')?.content;
            return value;
        }};
        dom.window.eval(packager.options.custom.js);
        const loaded = vm.loadProject('project');
        await new Promise(resolve => setTimeout(resolve));
        const dialog = document.querySelector('[data-testid="tw-plus-network"]')!;
        assert.match(dialog.textContent!, /https:\/\/api\.example\.com/);
        assert.equal(policy, undefined);
        dialog.querySelector<HTMLButtonElement>(`[data-testid="tw-plus-network-${choice}"]`)!.click();
        assert.equal(await loaded, 'project');
        assert.ok(policy!.includes(`connect-src ${expected}`), policy);
        assert.equal(document.querySelector('dialog'), null);
    });
}
