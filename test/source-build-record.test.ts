import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import Zip from '@turbowarp/jszip';
import {validateManifest as legacyManifest} from 'legacy-source-reader';
import {createExtensionLoader, validateManifest, type SourceBuildReceipt} from '@kubohiroya/turbowarp-extension-loader';
import {prepareExtensionAddition} from '@kubohiroya/turbowarp-extension-loader/project-authoring';
import {createProjectIO} from '@kubohiroya/turbowarp-extension-loader/project-codec';
import {prepareOfflinePackage} from '@kubohiroya/turbowarp-extension-loader/packager';
import {prepareCatalogExtensionChanges} from '@kubohiroya/turbowarp-extension-loader/project-catalog';

const encode = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const source = {type: 'embedded-file' as const, url: 'https://github.com/owner/repository/tree/' + 'a'.repeat(40)};
const original = JSON.stringify({targets: [], extensions: [], unknown: {preserve: true}, meta: {semver: '3.0.0'}});
function fixture() {
    const bytes = encode('globalThis.__sourceReceiptExecuted = true;');
    const api = encode({formatVersion: 1, id: 'receiptfixture', blocks: [], menus: []});
    const map = encode({version: 3, sources: ['[external]', 'src/index.ts'], names: [], mappings: ''});
    const marker = encode({formatVersion: 1, id: 'receiptfixture', bundle: {file: 'fixture.js', sha256: sha(bytes)},
        api: {file: 'extension-manifest.json', sha256: sha(api)}, sourceMap: {file: 'fixture.js.map', sha256: sha(map)}});
    const files: [string, Uint8Array][] = [['fixture.js', bytes], ['fixture.js.map', map],
        ['extension-manifest.json', api], ['extension-development.json', marker]];
    const receipt: SourceBuildReceipt = {formatVersion: 1, profile: 'turbowarp-typescript-v1', execution: 'sandboxed',
        compiler: {name: 'rolldown', version: '1.3.4', integrity: 'sha512-' + 'A'.repeat(86) + '=='},
        snapshotSHA256: 'b'.repeat(64), lockfileSHA256: 'c'.repeat(64),
        source: {kind: 'github', repository: 'owner/repository', commit: 'a'.repeat(40)},
        outputs: Object.fromEntries(files.map(([name, value]) => [name, sha(value)]))};
    return {bytes, files, receipt, request: {id: 'receiptfixture', execution: 'sandboxed' as const, source,
        bytes, build: {receipt, files}}};
}
const host = (allowed = true) => {
    let reviews = 0;
    return {get reviews() { return reviews; }, ports: {trustProvider: {
        authorize: async (code: {sha256: string}) => { reviews++; return {allowed, scope: 'digest' as const, sha256: code.sha256}; }
    }}};
};
const invalid = (error: unknown) => ['INVALID_BUILD_RECORD', 'INVALID_MANIFEST', 'INVALID_ARCHIVE'].includes((error as {code?: string}).code ?? '');

test('source receipt and all four artifacts survive verified SB3 reads, saves and address changes', async () => {
    const f = fixture(), h = host();
    const result = await prepareExtensionAddition(original, f.request, h.ports, {zip: Zip});
    assert.equal(h.reviews, 1);
    assert.equal(result.manifest.schemaVersion, 2);
    assert.deepEqual(result.spec.build!.receipt, f.receipt);
    assert.ok(Object.isFrozen(result.spec.build!.receipt.compiler));
    assert.equal((globalThis as {__sourceReceiptExecuted?: boolean}).__sourceReceiptExecuted, undefined);
    const io = createProjectIO({zip: Zip});
    const prepared = await io.prepare(result.projectBytes);
    const context = io.assignProjectURI(prepared.context!, 'https://example.test/project.sb3');
    assert.ok(prepared.input instanceof Uint8Array);
    const archive = await Zip.loadAsync(prepared.input);
    archive.file('project.json', io.restoreJSON(JSON.stringify({targets: [], extensions: []}), context));
    io.restoreArchive(archive, context);
    const saved = await archive.generateAsync({type: 'uint8array'});
    const reopened = await createProjectIO({zip: Zip}).prepare(saved);
    assert.equal(reopened.manifest!.schemaVersion, 2);
    assert.equal(reopened.manifest!.uri, 'https://example.test/project.sb3');
    assert.deepEqual(reopened.manifest!.extensions[0]!.build, result.spec.build);
    for (const artifact of result.spec.build!.artifacts) {
        assert.equal(sha(await archive.file(artifact.path)!.async('uint8array')), f.receipt.outputs[artifact.file]);
    }
    assert.throws(() => legacyManifest(result.manifest), {code: 'UNSUPPORTED_SCHEMA'});
});

test('build records require schema 2 and cannot change code mode, origin, paths or format silently', async () => {
    const f = fixture();
    const result = await prepareExtensionAddition(original, f.request, host().ports, {zip: Zip});
    assert.throws(() => validateManifest({...result.manifest, schemaVersion: 1}), invalid);
    for (const edit of [
        (spec: any) => { spec.build.formatVersion = 9; },
        (spec: any) => { spec.execution = 'unsandboxed'; },
        (spec: any) => { spec.build.receipt.source.commit = 'd'.repeat(40); },
        (spec: any) => { spec.build.receipt.compiler.path = '/private/compiler'; },
        (spec: any) => { spec.build.artifacts[1].path = '../outside.map'; },
        (spec: any) => { spec.build.artifacts[1].sha256 = '0'.repeat(64); }
    ]) {
        const changed = structuredClone(result.manifest);
        edit(changed.extensions[0]);
        assert.throws(() => validateManifest(changed), invalid);
    }
});

test('every changed or missing artifact is rejected before a source project can be activated', async () => {
    const f = fixture();
    const result = await prepareExtensionAddition(original, f.request, host().ports, {zip: Zip});
    for (const artifact of result.spec.build!.artifacts) {
        const archive = await Zip.loadAsync(result.projectBytes);
        archive.file(artifact.path, new Uint8Array([1, 2, 3]));
        const io = createProjectIO({zip: Zip});
        await assert.rejects(io.prepare(await archive.generateAsync({type: 'uint8array'})), invalid);
        archive.remove(artifact.path);
        await assert.rejects(io.prepare(await archive.generateAsync({type: 'uint8array'})), invalid);
    }
});

test('source additions copy caller bytes and receipt before yielding and still require explicit trust', async () => {
    const f = fixture(), h = host();
    const expected = sha(f.bytes);
    const adding = prepareExtensionAddition(original, f.request, h.ports, {zip: Zip});
    f.bytes.fill(0);
    (f.receipt.outputs as Record<string, string>)['fixture.js'] = '0'.repeat(64);
    const result = await adding;
    assert.equal(result.spec.sha256, expected);
    assert.equal(result.spec.build!.receipt.outputs['fixture.js'], expected);
    const denied = host(false);
    await assert.rejects(prepareExtensionAddition(original, fixture().request, denied.ports, {zip: Zip}), {code: 'TRUST_DENIED'});
    assert.equal(denied.reviews, 1);
    assert.equal(original, JSON.stringify({targets: [], extensions: [], unknown: {preserve: true}, meta: {semver: '3.0.0'}}));
});

test('ordinary additions preserve existing provenance and old ordinary schema 1 projects stay readable', async () => {
    const first = await prepareExtensionAddition(original, fixture().request, host().ports, {zip: Zip});
    const ordinary = {id: 'ordinary', execution: 'sandboxed' as const, source: {type: 'embedded-file' as const}, bytes: encode('ordinary')};
    const second = await prepareExtensionAddition(first.projectBytes, ordinary, host().ports, {zip: Zip});
    assert.equal(second.manifest.schemaVersion, 2);
    assert.deepEqual(second.manifest.extensions.find(spec => spec.id === 'receiptfixture')!.build, first.spec.build);
    const old = await prepareExtensionAddition(original, ordinary, host().ports, {zip: Zip});
    assert.equal(old.manifest.schemaVersion, 1);
    assert.equal(legacyManifest(old.manifest).schemaVersion, 1);
});

test('a development replacement cannot silently discard an existing local source receipt', async () => {
    const f = fixture();
    const request = {...f.request, source: {type: 'embedded-file' as const},
        build: {...f.request.build, receipt: {...f.receipt, source: {kind: 'local-snapshot' as const}}}};
    const first = await prepareExtensionAddition(original, request, host().ports, {zip: Zip});
    const h = host();
    await assert.rejects(prepareExtensionAddition(first.projectBytes,
        {id: request.id, source: request.source, execution: 'sandboxed', bytes: f.bytes}, h.ports,
        {zip: Zip, developmentBuild: {sha256: sha(f.bytes), previousSHA256: first.spec.sha256}}), {code: 'BUILD_RECORD_CONVERSION'});
    assert.equal(h.reviews, 0);
    assert.deepEqual((await createProjectIO({zip: Zip}).prepare(first.projectBytes)).manifest!.extensions[0]!.build, first.spec.build);
});

test('direct runtime loading also verifies side artifacts and accounts for their byte budget before trust', async () => {
    const result = await prepareExtensionAddition(original, fixture().request, host().ports, {zip: Zip});
    const archive = await Zip.loadAsync(result.projectBytes);
    let reviews = 0;
    const ports = {embeddedReader: {read: async (path: string) => archive.file(path)!.async('uint8array')},
        trustProvider: {authorize: async (code: {sha256: string}) => { reviews++; return {allowed: true, scope: 'digest' as const, sha256: code.sha256}; }},
        registrar: {begin: async () => assert.fail('Invalid artifacts must precede registration'), unload: async () => {}}};
    await assert.rejects(createExtensionLoader(ports, {maxTotalBytes: 1}).load(result.manifest), {code: 'TOTAL_SIZE_LIMIT'});
    assert.equal(reviews, 0);
    archive.file(result.spec.build!.artifacts.find(entry => entry.file === 'extension-manifest.json')!.path, encode('tampered'));
    await assert.rejects(createExtensionLoader(ports).load(result.manifest), invalid);
    assert.equal(reviews, 0);
});

test('packaging and unchanged catalog choices preserve provenance instead of downgrading or dropping it', async () => {
    const first = await prepareExtensionAddition(original, fixture().request, host().ports, {zip: Zip});
    const packaged = await prepareOfflinePackage(first.projectBytes, host().ports, {zip: Zip, resourceDependencies: {receiptfixture: []}});
    assert.equal(packaged.manifest.schemaVersion, 2);
    assert.deepEqual(packaged.manifest.extensions[0]!.build!.receipt, first.spec.build!.receipt);
    assert.equal(packaged.manifest.extensions[0]!.source.url, source.url);
    assert.deepEqual(packaged.manifest.extensions[0]!.build!.artifacts.map(({file, sha256}) => ({file, sha256})),
        first.spec.build!.artifacts.map(({file, sha256}) => ({file, sha256})));
    await createProjectIO({zip: Zip}).prepare(packaged.projectBytes);
    const unchanged = {id: 'receiptfixture', distribution: 'embedded-file' as const, execution: 'sandboxed' as const, url: source.url};
    const catalog = await prepareCatalogExtensionChanges(packaged.projectBytes, [unchanged], host().ports, {zip: Zip});
    assert.deepEqual(catalog.manifest.extensions[0]!.build, packaged.manifest.extensions[0]!.build);
    await assert.rejects(prepareCatalogExtensionChanges(first.projectBytes, [{...unchanged, distribution: 'remote-cacheable'}],
        host().ports, {zip: Zip}), {code: 'BUILD_RECORD_CONVERSION'});
});
