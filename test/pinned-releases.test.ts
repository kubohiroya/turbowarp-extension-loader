import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createTrustedCatalog, listTrustedDigests} from '@kubohiroya/turbowarp-extension-loader/catalog-trust';

const pkg = '@kubohiroya/turbowarp-test';
const base = 'https://cdn.jsdelivr.net/npm/' + pkg + '@';
const url = base + '1.2.3/dist/variant.js';
const bytes = new TextEncoder().encode('published');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const spec = {id: 'example', execution: 'unsandboxed', sha256, source: {type: 'remote-cacheable', url}};
const code = {...spec, actualSHA256: sha256};
const latest = 'c'.repeat(64);
function fixture({revoked = [] as string[], unsandboxed = 'required', version = '1.3.0', redirect = false} = {}) {
    const requests: string[] = [];
    const catalog = createTrustedCatalog({
        readCatalog: async () => ({revoked}),
        parseCatalog: () => [{id: spec.id, metadata: {package: pkg, unsandboxed}, sha256: 'd'.repeat(64),
            url: base + version + '/dist/main.js', variants: [{url: base + version + '/dist/variant.js', sha256: latest}]}],
        releases: {scope: '@kubohiroya', fetcher: {async fetch (address) {
            requests.push(address);
            return {bytes, finalURL: address, redirects: redirect ? [address] : []};
        }}}
    });
    return {catalog, requests};
}

test('a catalog update leaves an exact release verifiable in review, Loader and packaging', async () => {
    for (const version of ['1.3.0', '2.0.0']) {
        const {catalog, requests} = fixture({version});
        assert.equal(await catalog.isTrustedURL(url), false);
        const review = {source: spec.source, actualSHA256: sha256};
        assert.equal(await catalog.isTrustedCode(review), false);
        catalog.bindReview(spec);
        assert.equal(await catalog.isTrustedCode(review), true);
        assert.equal(await catalog.isTrustedCode(code), true);
        assert.deepEqual(await listTrustedDigests(catalog, {extensions: [spec]}), [sha256]);
        assert.deepEqual(requests, [url]);
        assert.equal(await catalog.isTrustedCode({...code, sha256: latest, actualSHA256: latest}), false);
        assert.equal(await catalog.isTrustedCode({...code, source: {type: 'embedded-data'}}), false);
    }
});

test('unapproved identities, execution, paths, aliases and origins never start a release fetch', async () => {
    const {catalog, requests} = fixture();
    for (const address of [base + 'latest/dist/variant.js', url.replace('1.2.3', '01.2.3'), url + '?v=1',
        url + '#x', url.replace('1.2.3', '1.2.3-alpha'), url.replace('dist/', 'tmp/../dist/'),
        url.replace('dist/', 'dist/%2e/'), url.replace('variant', 'other'), url.replace('kubohiroya', 'other'),
        url.replace('cdn.jsdelivr.net', 'cdn.jsdelivr.net.example.org')]) {
        assert.equal(await catalog.isTrustedCode({...code, source: {...spec.source, url: address}}), false);
    }
    assert.equal(await catalog.isTrustedCode({...code, id: 'other'}), false);
    assert.equal(await catalog.isTrustedCode({...code, execution: 'bad'}), false);
    assert.deepEqual(requests, []);
    // Only a declaration that the extension needs no such privilege makes one a question.
    for (const unsandboxed of ['unknown', 'optional']) {
        assert.equal(await fixture({unsandboxed}).catalog.isTrustedCode(code), true);
    }
    const restricted = fixture({unsandboxed: 'not-needed'});
    assert.equal(await restricted.catalog.isTrustedCode(code), false);
    assert.deepEqual(restricted.requests, []);
    assert.equal(await restricted.catalog.isTrustedCode({...code, execution: 'sandboxed'}), true);
});

test('deny revoked digests, cache substitutions, redirects and current release conflicts', async () => {
    const {catalog, requests} = fixture({revoked: [sha256]});
    assert.equal(await catalog.isRevoked(sha256), true);
    assert.equal(await catalog.isTrustedCode(code), false);
    assert.deepEqual(requests, []);
    assert.equal(await fixture({redirect: true}).catalog.isTrustedCode(code), false);
    const current = fixture({version: '1.2.3'});
    assert.equal(await current.catalog.isTrustedCode(code), false);
    assert.equal(await current.catalog.isTrustedCode({...code, sha256: latest, actualSHA256: latest}), true);
    assert.deepEqual(current.requests, []);
    const cached = fixture();
    assert.equal(await cached.catalog.isTrustedCode({...code, actualSHA256: latest, sha256: latest}), false);
    assert.deepEqual(cached.requests, [url]);
});

test('a transient release verification failure does not poison a later attempt', async () => {
    let attempts = 0;
    const trusted = createTrustedCatalog({
        readCatalog: async () => ({}),
        parseCatalog: () => [{id: spec.id, metadata: {package: pkg, unsandboxed: 'required'},
            url: base + '2.0.0/dist/variant.js', sha256: latest}],
        releases: {scope: '@kubohiroya', fetcher: {async fetch (address) {
            if (++attempts === 1) throw new Error('offline');
            return {bytes, finalURL: address, redirects: []};
        }}}
    });
    assert.equal(await trusted.isTrustedCode(code), false);
    assert.equal(await trusted.isTrustedCode(code), true);
    assert.equal(attempts, 2);
});

test('an explicit catalog approval does not grant its origin or a different ID', async () => {
    const address = 'https://example.org/fixture.js';
    const catalog = createTrustedCatalog({
        readCatalog: async () => ({}),
        parseCatalog: () => [{id: spec.id, url: address, sha256}],
        releases: {scope: '@kubohiroya'}
    });
    const listed = {...code, source: {...code.source, url: address}};
    assert.equal(await catalog.isTrustedCode(listed), true);
    assert.equal(await catalog.isTrustedCode({...listed, id: 'other'}), false);
    assert.equal(await catalog.isTrustedCode({...listed, source: {...listed.source, url: address + '?other'}}), false);
});

const lists = 'https://data.jsdelivr.com/v1/packages/npm/' + pkg;
const listed = (digest: string) => Buffer.from(digest, 'hex').toString('base64');
function embeddedFixture({revoked = [] as string[], unsandboxed = 'unknown', served = bytes, versions = ['1.3.0', '1.2.4-beta.1', '1.2.3', '1.2.2'],
    files = {'1.2.3': '/dist/variant.js'} as Record<string, string>, fail = (_: string): boolean => false} = {}) {
    const requests: string[] = [];
    const catalog = createTrustedCatalog({
        readCatalog: async () => ({revoked}),
        parseCatalog: () => [{id: spec.id, metadata: {package: pkg, unsandboxed}, sha256: 'd'.repeat(64),
            url: base + '1.3.0/dist/main.js', variants: [{url: base + '1.3.0/dist/variant.js', sha256: latest}]}],
        releases: {scope: '@kubohiroya', fetcher: {async fetch (address) {
            requests.push(address);
            if (fail(address)) throw new Error('offline');
            const version = /@([^@/]+)\?structure=flat$/u.exec(address)?.[1];
            const body = address === lists ? {versions: versions.map(item => ({version: item}))} :
                version ? {files: files[version] ? [{name: files[version], hash: listed(sha256)}] : []} : null;
            return {bytes: body ? new TextEncoder().encode(JSON.stringify(body)) : served, finalURL: address, redirects: []};
        }}}
    });
    return {catalog, requests};
}
const embedded = {id: spec.id, execution: 'unsandboxed', actualSHA256: sha256, sha256, source: {type: 'embedded-data'}};

test('an earlier official release embedded in a project needs no approval', async () => {
    for (const type of ['embedded-data', 'embedded-file']) {
        const {catalog, requests} = embeddedFixture();
        const source = {type};
        // The review passes no identity until it is bound to the manifest's own row.
        assert.equal(await catalog.isTrustedCode({source, actualSHA256: sha256}), false);
        assert.equal(requests.length, 0);
        catalog.bindReview({source, id: spec.id, execution: 'unsandboxed', sha256});
        assert.equal(await catalog.isTrustedCode({source, actualSHA256: sha256}), true);
        assert.equal(await catalog.isTrustedCode({...embedded, source}), true);
        assert.equal(requests.filter(address => address === url).length, 1);
        assert.equal(new Set(requests).size, requests.length);
        assert.equal(requests.some(address => address.includes('beta')), false);
    }
});

test('embedded code is not trusted on a file list, an ID or a path alone', async () => {
    // The list names a match, but the published bytes are different.
    assert.equal(await embeddedFixture({served: new TextEncoder().encode('other')}).catalog.isTrustedCode(embedded), false);
    // The same bytes under a file the catalog does not list as this extension's entry point.
    assert.equal(await embeddedFixture({files: {'1.2.3': '/dist/other.js'}}).catalog.isTrustedCode(embedded), false);
    assert.equal(await embeddedFixture({files: {}}).catalog.isTrustedCode(embedded), false);
    assert.equal(await embeddedFixture({files: {'1.2.4-beta.1': '/dist/variant.js'}}).catalog.isTrustedCode(embedded), false);
    assert.equal(await embeddedFixture({unsandboxed: 'not-needed'}).catalog.isTrustedCode(embedded), false);
    const other = embeddedFixture();
    assert.equal(await other.catalog.isTrustedCode({...embedded, id: 'other'}), false);
    const revoked = embeddedFixture({revoked: [sha256]});
    assert.equal(await revoked.catalog.isTrustedCode(embedded), false);
    assert.deepEqual([...other.requests, ...revoked.requests], []);
});

test('an unreadable release list asks, and is read again next time', async () => {
    let offline = true;
    const {catalog} = embeddedFixture({fail: () => offline});
    assert.equal(await catalog.isTrustedCode(embedded), false);
    offline = false;
    assert.equal(await catalog.isTrustedCode(embedded), true);
    // One version's missing list does not hide a match in another.
    assert.equal(await embeddedFixture({fail: address => address.includes('@1.3.0?')}).catalog.isTrustedCode(embedded), true);
});

test('the lookup stops at the first batch of versions that holds a match', async () => {
    const versions = Array.from({length: 40}, (_, index) => `1.2.${39 - index}`);
    const {catalog, requests} = embeddedFixture({versions, files: {'1.2.38': '/dist/variant.js'}});
    assert.equal(await catalog.isTrustedCode(embedded), true);
    assert.equal(requests.filter(address => address.endsWith('?structure=flat')).length, 8);
});
