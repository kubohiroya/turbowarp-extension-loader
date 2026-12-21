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
    const restricted = fixture({unsandboxed: 'unknown'});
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
