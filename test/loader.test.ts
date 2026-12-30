import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createExtensionLoader, createFetchPort, validateManifest, discoverManifest, LoaderError,
    type AuthorizedCode, type LoaderOptions, type LoaderPorts, type ResolvedCode} from '@kubohiroya/turbowarp-extension-loader';

const fixture = new Uint8Array(await readFile(new URL('./fixtures/extension.js', import.meta.url)));
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** Manifest fixtures are rewritten into shapes the public types reject, which is what most cases check. */
interface SourceFixture {type: string; path?: string; url?: string}
interface SpecFixture {
    id: string;
    source: SourceFixture;
    execution: string;
    sha256: string;
    dependencies?: string[];
    capabilities?: string[];
}
const spec = (id = 'fixture', source: SourceFixture = {type: 'embedded-file', path: 'extensions/fixture.js'}): SpecFixture =>
    ({id, source, execution: 'unsandboxed', sha256: hash(fixture)});
const manifest = (...extensions: SpecFixture[]) => ({schemaVersion: 1, extensions: extensions.length ? extensions : [spec()]});
const codeIs = (code: string) => (error: unknown) => error instanceof LoaderError && error.code === code;

type Call = unknown[];
/** Overrides stand in broken ports as well as working ones, so they are merged in untyped. */
function host(overrides: Record<string, unknown> = {}, options?: LoaderOptions) {
    const calls: Call[] = [];
    const base: LoaderPorts = {
        embeddedReader: {async read(path) { calls.push(['read', path]); return fixture; }},
        fetcher: {async fetch(url) { calls.push(['fetch', url]); return {bytes: fixture, finalURL: url, redirects: []}; }},
        trustProvider: {async authorize(code) { calls.push(['authorize', code.id]); return {allowed: true, scope: 'digest', sha256: code.sha256}; }},
        registrar: {
            async begin() {
                calls.push(['begin']);
                return {
                    async register(code) { calls.push(['register', code.id, code.code]); return {id: code.id}; },
                    async commit() { calls.push(['commit']); },
                    async rollback() { calls.push(['rollback']); }
                };
            },
            async unload(ids) { calls.push(['unload', ids]); }
        },
        diagnostics(event) { calls.push(['diagnostic', event]); }
    };
    const ports = {...base, ...overrides} as unknown as LoaderPorts;
    return {loader: createExtensionLoader(ports, options), calls, ports};
}

test('missing manifest does not touch host ports or legacy extension URLs', async () => {
    const {loader, calls} = host();
    assert.equal(discoverManifest({extensions: ['pen'], extensionURLs: {custom: 'data:text/javascript,alert(1)'}}), null);
    assert.deepEqual(await loader.loadProject({}), {ids: [], manifest: null});
    assert.deepEqual(calls, []);
});

test('embedded and remote exact bytes both require explicit host digest approval', async () => {
    for (const source of [{type: 'embedded-file', path: 'extensions/fixture.js'}, {type: 'remote-cacheable', url: 'https://example.org/fixture.js'}]) {
        const {loader, calls} = host();
        assert.deepEqual((await loader.load(manifest(spec('fixture', source)))).ids, ['fixture']);
        const register = calls.find(call => call[0] === 'register')!;
        assert.equal(register[2], new TextDecoder().decode(fixture));
        assert.ok(calls.findIndex(call => call[0] === 'authorize') < calls.findIndex(call => call[0] === 'begin'));
        assert.equal(loader.getState().status, 'loaded');
        await assert.rejects(loader.load(manifest()), codeIs('BUSY'));
        await assert.rejects(loader.loadProject({}), codeIs('BUSY'));
        await loader.unload();
        assert.equal(loader.getState().status, 'idle');
    }
});

test('all extensions are verified and authorized before any registration, in dependency order', async () => {
    const a = spec('a'); a.dependencies = ['b'];
    const {loader, calls} = host();
    await loader.load(manifest(a, spec('b')));
    assert.deepEqual(calls.filter(call => call[0] === 'authorize').map(call => call[1]), ['b', 'a']);
    assert.ok(calls.findLastIndex(call => call[0] === 'authorize') < calls.findIndex(call => call[0] === 'begin'));
    await loader.unload();
    assert.deepEqual(calls.find(call => call[0] === 'unload')![1], ['a', 'b']);
});

test('loaded identities come from committed, verified code and disappear as soon as unload starts', async () => {
    let startedCommit!: () => void;
    let finishCommit!: () => void;
    let finishUnload!: () => void;
    const committing = new Promise<void>(resolve => { startedCommit = resolve; });
    const canCommit = new Promise<void>(resolve => { finishCommit = resolve; });
    const canUnload = new Promise<void>(resolve => { finishUnload = resolve; });
    let bytes = fixture;
    const {loader} = host({embeddedReader: {async read() { return bytes; }}, registrar: {
        async begin() {
            return {
                async register(code: AuthorizedCode) { return {id: code.id}; },
                async commit() { startedCommit(); await canCommit; },
                async rollback() {}
            };
        },
        async unload() { await canUnload; }
    }});
    const candidate = {...spec(), execution: 'sandboxed'};
    const loading = loader.load(manifest(candidate));
    await committing;
    assert.deepEqual(loader.getLoadedExtensionIdentities(), []);
    finishCommit();
    await loading;
    const snapshot = loader.getLoadedExtensionIdentities();
    assert.deepEqual(snapshot, [{id: 'fixture', sha256: hash(fixture), execution: 'sandboxed'}]);
    assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot[0]));

    const unloading = loader.unload();
    assert.deepEqual(loader.getLoadedExtensionIdentities(), []);
    finishUnload();
    await unloading;
    assert.deepEqual(loader.getLoadedExtensionIdentities(), []);

    bytes = new TextEncoder().encode('// Rebuilt fixture');
    const updatedDigest = hash(bytes);
    await loader.load(manifest({...candidate, sha256: updatedDigest}));
    assert.deepEqual(loader.getLoadedExtensionIdentities(), [{id: 'fixture', sha256: updatedDigest, execution: 'sandboxed'}]);
    assert.equal(snapshot[0]?.sha256, hash(fixture));
});

test('execution mode remains exact across Embedded and Remote validation, approval and registration', async () => {
    for (const execution of ['sandboxed', 'unsandboxed']) {
        for (const source of [{type: 'embedded-file', path: 'extensions/fixture.js'},
            {type: 'remote-cacheable', url: 'https://example.org/fixture.js'}]) {
            let reviewed = 0;
            let registered = 0;
            const {loader} = host({trustProvider: {async authorize(code: ResolvedCode) {
                assert.equal(code.execution, execution);
                assert.deepEqual(code.source, source);
                reviewed++;
                return {allowed: true, scope: 'digest', sha256: code.sha256};
            }}, registrar: {async begin() { return {
                async register(code: AuthorizedCode) {
                    assert.equal(code.execution, execution);
                    assert.equal(reviewed, 1);
                    registered++;
                    return {id: code.id};
                }, async commit() {}, async rollback() {}
            }; }, async unload() {}}});
            await loader.load(manifest({...spec('fixture', source), execution}));
            assert.equal(registered, 1);
            await loader.unload();
        }
    }
});

test('manifest is copied and deeply frozen before asynchronous host calls', async () => {
    const input = manifest();
    const {loader} = host({trustProvider: {async authorize(code: ResolvedCode) {
        assert.ok(Object.isFrozen(code));
        assert.ok(Object.isFrozen(code.source));
        assert.throws(() => { (code.source as {path: string}).path = 'evil'; }, TypeError);
        input.extensions[0].id = 'evil';
        return {allowed: true, scope: 'digest', sha256: code.sha256};
    }}});
    assert.deepEqual((await loader.load(input)).ids, ['fixture']);
});

test('malformed manifests cannot claim trust, alternate source, fallback or execution', () => {
    const cases: [unknown, string][] = [
        [{...manifest(), schemaVersion: 3}, 'UNSUPPORTED_SCHEMA'],
        [{...manifest(), trusted: true}, 'INVALID_MANIFEST'],
        [manifest({...spec(), source: {type: 'embedded-file', path: 'extensions/../fixture.js'}}), 'INVALID_SOURCE'],
        [manifest({...spec(), source: {type: 'embedded-file', path: 'extensions//fixture.js'}}), 'INVALID_SOURCE'],
        [manifest({...spec(), source: {type: 'embedded-file', path: 'extensions/%2e%2e/fixture.js'}}), 'INVALID_SOURCE'],
        [manifest({...spec(), source: {type: 'remote-cacheable', url: 'http://example.org/a.js'}}), 'INVALID_SOURCE'],
        [manifest({...spec(), source: {type: 'remote-cacheable', url: 'data:text/javascript,alert(1)'}}), 'INVALID_SOURCE'],
        [manifest({...spec(), source: {type: 'remote-cacheable', url: 'https://user:pass@example.org/a.js'}}), 'INVALID_SOURCE'],
        [manifest({...spec(), source: {type: 'remote-cacheable', url: 'https://example.org/a.js', path: 'extensions/a.js'}}), 'INVALID_MANIFEST'],
        [manifest({...spec(), execution: 'automatic'}), 'INVALID_EXECUTION'],
        [manifest({...spec(), sha256: 'x'.repeat(64)}), 'INVALID_DIGEST'],
        [manifest(spec('pen')), 'INVALID_ID'],
        [manifest(spec(), spec()), 'INVALID_ID'],
        [manifest({...spec(), dependencies: ['absent']}), 'MISSING_DEPENDENCY'],
        [manifest({...spec('a'), dependencies: ['b']}, {...spec('b'), dependencies: ['a']}), 'DEPENDENCY_CYCLE']
    ];
    for (const [input, code] of cases) assert.throws(() => validateManifest(input), codeIs(code));
});

test('unapproved or wrong-scope digest never reaches registration', async () => {
    for (const decision of [undefined, false, {allowed: true}, {allowed: true, scope: 'origin'}, {allowed: true, scope: 'digest', sha256: '0'.repeat(64)}, {allowed: false}]) {
        const {loader, calls} = host({trustProvider: {async authorize() { return decision; }}});
        await assert.rejects(loader.load(manifest()), codeIs('TRUST_DENIED'));
        assert.equal(calls.some(call => call[0] === 'begin'), false);
    }
});

test('late trust refusal prevents earlier approved code from being registered', async () => {
    const {loader, calls} = host({trustProvider: {async authorize(code: ResolvedCode) { return {allowed: code.id === 'a', scope: 'digest', sha256: code.sha256}; }}});
    await assert.rejects(loader.load(manifest(spec('a'), spec('b'))), codeIs('TRUST_DENIED'));
    assert.equal(calls.some(call => call[0] === 'begin'), false);
});

test('tampered bytes, invalid UTF-8, excessive size, and missing embedded input fail closed', async () => {
    const cases: [Uint8Array, string, LoaderOptions?][] = [
        [new Uint8Array([1]), 'DIGEST_MISMATCH'],
        [fixture, 'INVALID_BYTES', {maxBytes: 2}],
        [new Uint8Array(), 'INVALID_BYTES']
    ];
    for (const [bytes, code, options] of cases) {
        const {loader, calls} = host({embeddedReader: {async read() { return bytes; }}}, options);
        await assert.rejects(loader.load(manifest()), codeIs(code));
        assert.equal(calls.some(call => call[0] === 'authorize'), false);
    }
    const bad = new Uint8Array([0xc0, 0xaf]);
    const {loader} = host({embeddedReader: {async read() { return bad; }}});
    await assert.rejects(loader.load(manifest({...spec(), sha256: hash(bad)})), codeIs('INVALID_ENCODING'));
});

/** The fixture followed by a comment, so the bytes stay a valid extension of exactly `size` bytes. */
const padded = (size: number) => {
    const bytes = new Uint8Array(size).fill(0x78);
    bytes.set(fixture);
    bytes.set(new TextEncoder().encode('\n//'), fixture.length);
    return bytes;
};

test('default limits read a several-MiB extension from every source and stop past 16 MiB', async () => {
    // A bundled story runtime is about 7 MiB; it must load in a Plus form as it does from a Data URL.
    const large = padded(7.5 * 1024 * 1024);
    for (const source of [{type: 'embedded-file', path: 'extensions/fixture.js'}, {type: 'remote-cacheable', url: 'https://example.org/fixture.js'},
        {type: 'embedded-file', url: 'https://example.org/fixture.js', path: 'extensions/fixture.js'}]) {
        const {loader, calls} = host({embeddedReader: {async read() { return large; }},
            fetcher: {async fetch(url: string) { return {bytes: large, finalURL: url, redirects: []}; }}});
        assert.deepEqual((await loader.load(manifest({...spec('fixture', source), sha256: hash(large)}))).ids, ['fixture']);
        assert.equal((calls.find(call => call[0] === 'register')![2] as string).length, large.length);
    }
    const oversized = padded(16 * 1024 * 1024 + 1);
    const {loader, calls} = host({embeddedReader: {async read() { return oversized; }}});
    await assert.rejects(loader.load(manifest({...spec(), sha256: hash(oversized)})), codeIs('INVALID_BYTES'));
    assert.equal(calls.some(call => call[0] === 'authorize'), false);
});

test('remote response requires exact final URL and no redirects', async () => {
    const remote = spec('fixture', {type: 'remote-cacheable', url: 'https://example.org/fixture.js'});
    for (const response of [{bytes: fixture}, {bytes: fixture, finalURL: remote.source.url, redirects: ['https://evil.test/']}, {bytes: fixture, finalURL: 'https://evil.test/', redirects: []}]) {
        const {loader, calls} = host({fetcher: {async fetch() { return response; }}});
        await assert.rejects(loader.load(manifest(remote)), codeIs('REDIRECT_DENIED'));
        assert.equal(calls.some(call => call[0] === 'authorize'), false);
    }
});

test('verified cache works offline but still needs trust; corrupted cache fails closed', async () => {
    let fetches = 0;
    const remote = spec('fixture', {type: 'remote-cacheable', url: 'https://example.org/fixture.js'});
    const {loader, calls} = host({cache: {async get() { return fixture; }, async put() { assert.fail('cache hit should not be rewritten'); }}, fetcher: {async fetch() { fetches++; throw Error('offline'); }}});
    await loader.load(manifest(remote));
    assert.equal(fetches, 0);
    assert.equal(calls.filter(call => call[0] === 'authorize').length, 1);
    const bad = host({cache: {async get() { return new Uint8Array([1]); }, async put() {}}});
    await assert.rejects(bad.loader.load(manifest(remote)), codeIs('CACHE_INTEGRITY'));
});

test('offline cache miss preserves cause and never registers', async () => {
    const failure = new TypeError('Network unavailable');
    const {loader, calls} = host({cache: {async get() { return null; }, async put() {}}, fetcher: {async fetch() { throw failure; }}});
    await assert.rejects(loader.load(manifest(spec('fixture', {type: 'remote-cacheable', url: 'https://example.org/fixture.js'}))),
        (error: unknown) => error instanceof LoaderError && error.code === 'LOAD_FAILED' && error.cause === failure);
    assert.equal(calls.some(call => call[0] === 'begin'), false);
});

test('cache receives a private verified byte copy', async () => {
    let put = 0;
    const {loader, calls} = host({cache: {async get() { return undefined; }, async put(digest: string, bytes: Uint8Array) { put++; assert.equal(digest, hash(fixture)); bytes.fill(0); }}});
    // Only a cacheable source is written, so the copy has to be one this reaches.
    await loader.load(manifest(spec('fixture', {type: 'remote-cacheable', url: 'https://example.org/fixture.js'})));
    assert.equal(put, 1);
    assert.equal(calls.find(call => call[0] === 'register')![2], new TextDecoder().decode(fixture));
});

test('ID mismatch causes host rollback and no successful commit', async () => {
    const calls: string[] = [];
    const {loader} = host({registrar: {async begin() { return {async register() { return {id: 'spoof'}; }, async commit() { calls.push('commit'); }, async rollback() { calls.push('rollback'); }}; }, async unload() {}}});
    await assert.rejects(loader.load(manifest()), codeIs('REGISTRATION_ID_MISMATCH'));
    assert.deepEqual(calls, ['rollback']);
    assert.equal(loader.getState().status, 'idle');
});

test('rollback failure poisons loader until host recovery', async () => {
    const {loader} = host({registrar: {async begin() { return {async register() { throw Error('register failed'); }, async commit() {}, async rollback() { throw Error('cannot rollback'); }}; }, async unload() {}}});
    await assert.rejects(loader.load(manifest()), codeIs('ROLLBACK_FAILED'));
    assert.equal(loader.getState().status, 'failed');
    await assert.rejects(loader.unload(), codeIs('HOST_RECOVERY_REQUIRED'));
    await assert.rejects(loader.load(manifest()), codeIs('BUSY'));
});

test('commit failure rolls back and unload failure requires host recovery', async () => {
    let rollbacks = 0;
    const {loader} = host({registrar: {async begin() { return {async register(code: AuthorizedCode) { return {id: code.id}; }, async commit() { throw Error('commit failed'); }, async rollback() { rollbacks++; }}; }, async unload() {}}});
    await assert.rejects(loader.load(manifest()), codeIs('LOAD_FAILED'));
    assert.equal(rollbacks, 1);
    assert.deepEqual(loader.getLoadedExtensionIdentities(), []);
    const failed = host({registrar: {async begin() { return {async register(code: AuthorizedCode) { return {id: code.id}; }, async commit() {}, async rollback() {}}; }, async unload() { throw Error('unload failed'); }}});
    await failed.loader.load(manifest());
    await assert.rejects(failed.loader.unload(), codeIs('UNLOAD_FAILED'));
    assert.equal(failed.loader.getState().status, 'failed');
    assert.deepEqual(failed.loader.getLoadedExtensionIdentities(), []);
    await assert.rejects(failed.loader.load(manifest()), codeIs('BUSY'));
});

test('cancellation and timeout before authorization prevent registration', async () => {
    const controller = new AbortController(); controller.abort();
    const cancelled = host();
    await assert.rejects(cancelled.loader.load(manifest(), {signal: controller.signal}), codeIs('CANCELLED'));
    assert.equal(cancelled.calls.some(call => call[0] === 'begin'), false);
    const hanging = host({embeddedReader: {async read() { return new Promise(() => {}); }}}, {timeoutMs: 10});
    await assert.rejects(hanging.loader.load(manifest()), codeIs('TIMEOUT'));
    assert.equal(hanging.calls.some(call => call[0] === 'begin'), false);
});

test('registration is awaited before cancellation rollback, preventing late registration race', async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const {loader} = host({registrar: {async begin() { return {async register(code: AuthorizedCode) { calls.push('start'); controller.abort(); await new Promise(resolve => setTimeout(resolve, 5)); calls.push('end'); return {id: code.id}; }, async commit() {}, async rollback() { calls.push('rollback'); }}; }, async unload() {}}});
    await assert.rejects(loader.load(manifest(), {signal: controller.signal}), codeIs('CANCELLED'));
    assert.deepEqual(calls, ['start', 'end', 'rollback']);
});

test('parallel project loads are rejected before host invocation', async () => {
    let resume: ((bytes: Uint8Array) => void) | undefined;
    const {loader} = host({embeddedReader: {read() { return new Promise(resolve => { resume = resolve; }); }}});
    const first = loader.load(manifest());
    await assert.rejects(loader.load(manifest()), codeIs('BUSY'));
    resume!(fixture);
    await first;
});

test('aggregate extension size limit applies across cache and source', async () => {
    const {loader, calls} = host({}, {maxTotalBytes: fixture.length});
    await assert.rejects(loader.load(manifest(spec('a'), spec('b'))), codeIs('TOTAL_SIZE_LIMIT'));
    assert.equal(calls.some(call => call[0] === 'begin'), false);
});

test('diagnostic callback exceptions do not bypass verification', async () => {
    const {loader} = host({diagnostics() { throw Error('UI failure'); }});
    await loader.load(manifest());
});

test('fetch port disables redirects/credentials and streams a bounded response', async () => {
    let request: {url: unknown; options: RequestInit | undefined} | undefined;
    const fetcher = createFetchPort((async (url: string, options: RequestInit) => {
        request = {url, options};
        return {ok: true, url, redirected: false, headers: new Headers(), body: new Response(fixture).body};
    }) as unknown as typeof fetch);
    const controller = new AbortController();
    const result = await fetcher.fetch('https://example.org/fixture.js', {signal: controller.signal, maxBytes: 1024});
    assert.deepEqual(result.bytes, fixture);
    assert.equal(request!.options!.redirect, 'error');
    assert.equal(request!.options!.credentials, 'omit');
    assert.equal(request!.options!.referrerPolicy, 'no-referrer');
    await assert.rejects(fetcher.fetch('https://example.org/fixture.js', {signal: controller.signal, maxBytes: 2}), codeIs('INVALID_BYTES'));
});

test('an additive catalog update verifies and registers only new specs, retaining the total limit', async () => {
    const first = spec('first');
    const next = {...spec('second',{type:'embedded-file',path:'extensions/second.js'}),dependencies:['first']};
    const both = manifest(first,next);
    const {loader,calls} = host();
    await loader.load(manifest(first));
    assert.equal(loader.canAppend(both),true);
    assert.equal(loader.canAppend(manifest({...first,execution:'sandboxed'},next)),false);
    assert.equal(loader.canAppend(manifest(spec('other'))),false);
    await assert.rejects(loader.load(both),codeIs('BUSY'));
    await loader.load(both,{append:true});
    await loader.load(both,{append:true});
    assert.deepEqual(calls.filter(c=>c[0]==='register').map(c=>c[1]),['first','second']);
    await loader.unload();
    assert.deepEqual(calls.at(-1),['unload',['second','first']]);
    const limited = host({},{maxTotalBytes:fixture.length}).loader;
    await limited.load(manifest(first));
    await assert.rejects(limited.load(both,{append:true}),codeIs('TOTAL_SIZE_LIMIT'));
    assert.deepEqual(limited.getState(),{status:'loaded',ids:['first']});
});
