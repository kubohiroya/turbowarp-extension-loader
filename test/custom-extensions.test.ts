import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import Zip from '@turbowarp/jszip';
import {customExtensions, pinCustomExtensions, prepareOfflinePackage} from '@kubohiroya/turbowarp-extension-loader/packager';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const files: Record<string, string> = {'https://example.test/a.js': 'register("a")', 'http://localhost:8000/b.js': 'register("b")', 'https://example.test/plus.js': 'register("plus")'};
const fetchImpl = (async (url: string) => url.startsWith('data:') ? fetch(url) :
    Object.hasOwn(files, url) ? new Response(files[url]) : new Response('', {status: 404})) as typeof fetch;
const project = (extensionURLs: Record<string, unknown>, more = {}) => ({targets: [], monitors: [], meta: {semver: '3.0.0'},
    extensions: Object.keys(extensionURLs), extensionURLs, ...more});
const pin = (input: unknown, options = {}) => pinCustomExtensions(input, {zip: Zip, fetchImpl, ...options});
const read = async (bytes: Uint8Array) => {
    const zip = await Zip.loadAsync(bytes);
    return {zip, json: JSON.parse(await zip.file('project.json')!.async('string'))};
};

test('custom extensions become embedded Plus extensions, pinned by the bytes their address serves', async () => {
    const {zip, json} = await read(await pin(project({a: 'https://example.test/a.js', b: 'http://localhost:8000/b.js',
        c: `data:text/javascript,${encodeURIComponent('register("c")')}`}), {execution: (id: string) => id === 'b' ? 'sandboxed' : 'unsandboxed'}));
    assert.deepEqual(json.extensionURLs, {});
    assert.deepEqual(json.turboWarpPlus.extensions.map(({id, execution, sha256, source}: Record<string, any>) => [id, execution, sha256, source.url]), [
        ['a', 'unsandboxed', hash('register("a")'), 'https://example.test/a.js'],
        // An address the Manifest cannot record is left out; the bytes are pinned all the same.
        ['b', 'sandboxed', hash('register("b")'), undefined],
        ['c', 'unsandboxed', hash('register("c")'), undefined]
    ]);
    for (const {source, sha256} of json.turboWarpPlus.extensions) assert.equal(hash(await zip.file(source.path)!.async('string')), sha256);
});

test('a project with a Plus Manifest keeps it, and packages offline after the Loader approves every extension', async () => {
    const plus = {id: 'plus', execution: 'unsandboxed', sha256: hash(files['https://example.test/plus.js']!), source: {type: 'remote-cacheable', url: 'https://example.test/plus.js'}};
    const mixed = project({a: 'https://example.test/a.js', plus: 'https://example.test/gone.js'},
        {turboWarpPlus: {schemaVersion: 1, uri: 'https://example.test/work.sb3', extensions: [plus]}});
    assert.deepEqual(customExtensions(mixed), ['a']);
    const approved: string[] = [];
    const prepared = await prepareOfflinePackage(await pin(mixed), {
        fetcher: {async fetch(url) { return {bytes: new TextEncoder().encode(files[url]), finalURL: url, redirects: []}; }},
        trustProvider: {async authorize(code) { approved.push(code.id); return {allowed: true, scope: 'digest', sha256: code.sha256}; }}
    }, {zip: Zip, resourceDependencies: {a: [], plus: []}});
    assert.deepEqual([approved, prepared.manifest.uri, prepared.manifest.extensions.map(({id}) => id)],
        [['plus', 'a'], 'https://example.test/work.sb3', ['plus', 'a']]);
});

test('an extension that cannot be packaged is named with its address', async () => {
    const refused = (urls: Record<string, unknown>, message: RegExp, extensionId: string) =>
        assert.rejects(pin(project(urls)), (error: Error & {code: string; extensionId: string; url: string}) => {
            assert.deepEqual([error.code, error.extensionId], ['CUSTOM_EXTENSION_UNAVAILABLE', extensionId]);
            assert.match(error.message, message);
            assert.equal(error.url, typeof urls[extensionId] === 'string' ? urls[extensionId] : '');
            return true;
        });
    await refused({a: 'https://example.test/missing.js'}, /404/, 'a');
    await refused({a: 'data:text/javascript,with(x){}'}, /strict/i, 'a');
    await refused({a: 'data:text/javascript,'}, /empty/, 'a');
    await refused({'a-b': 'https://example.test/a.js'}, /ID/, 'a-b');
    await refused({a: 3}, /address/, 'a');
    await refused({a: 'https://example.test/a.js', b: 'https://example.test/a.js'}, /a and b/, 'b');
});
