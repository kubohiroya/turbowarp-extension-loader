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
        assert.equal(await catalog.isTrustedURL(url), true);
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
        url + '#x', url.replace('1.2.3', '1.2.3-'), url.replace('dist/', 'tmp/../dist/'),
        url.replace('dist/', 'dist/%2e/'), url.replace('kubohiroya', 'other'), url.replace('turbowarp-test', 'turbowarp-unlisted'),
        url.replace('cdn.jsdelivr.net', 'cdn.jsdelivr.net.example.org')]) {
        assert.equal(await catalog.isTrustedCode({...code, source: {...spec.source, url: address}}), false);
    }
    assert.equal(await catalog.isTrustedCode({...code, id: 'other'}), false);
    assert.equal(await catalog.isTrustedCode({...code, execution: 'bad'}), false);
    assert.deepEqual(requests, []);
    // How the project runs an official release makes no difference to whether it is official.
    for (const unsandboxed of ['required', 'optional', 'unknown', 'not-needed']) {
        for (const execution of ['sandboxed', 'unsandboxed']) {
            assert.equal(await fixture({unsandboxed}).catalog.isTrustedCode({...code, execution}), true);
        }
    }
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
    }
});

test('embedded code can be traced to the address it was published at', async () => {
    const {catalog} = embeddedFixture();
    assert.equal(await catalog.publishedURL({id: spec.id, sha256}), url);
    // The catalog's own build is known without a search.
    const current = embeddedFixture();
    assert.equal(await current.catalog.publishedURL({id: spec.id, sha256: latest}), base + '1.3.0/dist/variant.js');
    assert.deepEqual(current.requests, []);
    // A claimed ID, a list that names other bytes, or code nobody published leads nowhere.
    assert.equal(await catalog.publishedURL({id: 'other', sha256}), undefined);
    assert.equal(await catalog.publishedURL({id: spec.id, sha256: 'e'.repeat(64)}), undefined);
    assert.equal(await embeddedFixture({served: new TextEncoder().encode('other')}).catalog.publishedURL({id: spec.id, sha256}), undefined);
    assert.equal(await embeddedFixture({fail: () => true}).catalog.publishedURL({id: spec.id, sha256}), undefined);
});

test('embedded code is not trusted on a file list, an ID or a path alone', async () => {
    // The list names a match, but the published bytes are different.
    assert.equal(await embeddedFixture({served: new TextEncoder().encode('other')}).catalog.isTrustedCode(embedded), false);
    // A file the catalog does not list must state in its own leading comment that it is this extension.
    assert.equal(await embeddedFixture({files: {'1.2.3': '/dist/other.js'}}).catalog.isTrustedCode(embedded), false);
    assert.equal(await embeddedFixture({files: {}}).catalog.isTrustedCode(embedded), false);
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

const build = (id: string) => new TextEncoder().encode(`// Name: Example\n// ID: ${id}\n(function () {})();`);
const digestOf = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
/** A registry of published files, `{'package@version': {path: bytes}}`, and what the catalog says. */
function registry({published, official, extensions = [] as {id: string; url: string; sha256: string; metadata: {package: string}}[], revoked = [] as string[]}:
    {published: Record<string, Record<string, Uint8Array>>; official?: unknown; extensions?: {id: string; url: string; sha256: string; metadata: {package: string}}[]; revoked?: string[]}) {
    const requests: string[] = [];
    const answer = (address: string) => {
        const list = /^https:\/\/data\.jsdelivr\.com\/v1\/packages\/npm\/(@[^@]+?)(?:@([^?]+)\?structure=flat)?$/u.exec(address);
        if (list && !list[2]) return JSON.stringify({versions: Object.keys(published).filter(key => key.startsWith(list[1] + '@'))
            .map(key => ({version: key.slice(list[1].length + 1)}))});
        if (list) return JSON.stringify({files: Object.entries(published[`${list[1]}@${list[2]}`])
            .map(([name, value]) => ({name: '/' + name, hash: listed(digestOf(value))}))});
        const file = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[^/]+\/[^/]+)\/(.+)$/u.exec(address);
        return file && published[file[1]]?.[file[2]];
    };
    const catalog = createTrustedCatalog({
        readCatalog: async () => ({revoked, ...(official === undefined ? {} : {official})}),
        parseCatalog: () => extensions,
        releases: {scope: '@kubohiroya', fetcher: {async fetch (address) {
            requests.push(address);
            const body = answer(address);
            if (!body) throw new Error('404');
            return {bytes: typeof body === 'string' ? new TextEncoder().encode(body) : body, finalURL: address, redirects: []};
        }}}
    });
    return {catalog, requests};
}
const forms = (id: string, value: Uint8Array, address: string) => {
    const actualSHA256 = digestOf(value);
    return [{type: 'embedded-data'}, {type: 'embedded-file'}, {type: 'remote-cacheable', url: address},
        {type: 'remote-non-cacheable', url: address}].map(source => ({id, execution: 'unsandboxed', actualSHA256, source}));
};

test('the family rule: an official release needs no approval in any form unless it was revoked', async () => {
    const value = build('example');
    const cases = {
        'an earlier version at the listed path': ['1.0.0', 'dist/main.js'],
        'an earlier version from a path since retired': ['0.9.0', 'dist/old/embedded-yaml.js'],
        'a prerelease': ['2.0.0-beta.1', 'dist/main.js']
    };
    for (const [name, [version, file]] of Object.entries(cases)) {
        const address = `${base}${version}/${file}`;
        const extensions = [{id: 'example', url: base + '2.0.0/dist/main.js', sha256: latest, metadata: {package: pkg}}];
        const published = {[`${pkg}@${version}`]: {[file]: value}};
        for (const form of forms('example', value, address)) {
            assert.equal(await registry({published, extensions}).catalog.isTrustedCode(form), true, `${name}: ${form.source.type}`);
            const revoked = registry({published, extensions, revoked: [digestOf(value)]});
            assert.equal(await revoked.catalog.isTrustedCode(form), false, `revoked ${name}: ${form.source.type}`);
        }
        // An ordinary custom extension is only an address.
        assert.equal(await registry({published, extensions}).catalog.isTrustedURL(address), true, name);
        assert.equal(await registry({published, extensions, revoked: [digestOf(value)]}).catalog.isTrustedURL(address), false, name);
    }
});

test('an official extension left out of the installable list is still official', async () => {
    const value = build('held');
    const address = base + '1.0.0/dist/held.js';
    const published = {[`${pkg}@1.0.0`]: {'dist/held.js': value}};
    const official = [{id: 'held', package: pkg}];
    for (const form of forms('held', value, address)) {
        assert.equal(await registry({published, official}).catalog.isTrustedCode(form), true);
        assert.equal(await registry({published}).catalog.isTrustedCode(form), false);
    }
    assert.equal(await registry({published, official}).catalog.isTrustedURL(address), true);
});

test('revoking the current version leaves the other versions official', async () => {
    const value = build('example');
    const extensions = [{id: 'example', url: base + '2.0.0/dist/main.js', sha256: latest, metadata: {package: pkg}}];
    const {catalog} = registry({published: {[`${pkg}@1.0.0`]: {'dist/main.js': value}}, extensions, revoked: [latest]});
    for (const form of forms('example', value, base + '1.0.0/dist/main.js')) assert.equal(await catalog.isTrustedCode(form), true);
    assert.equal(await catalog.isTrustedURL(base + '2.0.0/dist/main.js'), false);
});

test('nothing but the catalog makes a package official', async () => {
    const value = build('other');
    const outside = '@someone/turbowarp-test';
    const published = {[`${pkg}@1.0.0`]: {'dist/other.js': value, 'dist/plain.js': new TextEncoder().encode('helper()')}, [`${outside}@1.0.0`]: {'dist/other.js': value}};
    // Another extension's ID, a package outside the scope, and a file that names no extension.
    const wrong = registry({published, official: [{id: 'example', package: pkg}]});
    for (const form of forms('example', value, base + '1.0.0/dist/other.js')) assert.equal(await wrong.catalog.isTrustedCode(form), false);
    assert.equal(await wrong.catalog.isTrustedURL(base + '1.0.0/dist/plain.js'), false);
    const scoped = registry({published, official: [{id: 'other', package: outside}]});
    for (const form of forms('other', value, `https://cdn.jsdelivr.net/npm/${outside}@1.0.0/dist/other.js`)) {
        assert.equal(await scoped.catalog.isTrustedCode(form), false);
    }
    assert.deepEqual(scoped.requests, []);
    // A malformed list trusts nothing rather than part of itself.
    const malformed = registry({published, official: [{id: 'other', package: pkg}, {id: 1}]});
    assert.equal(await malformed.catalog.isTrustedURL(base + '1.0.0/dist/other.js'), false);
});

test('a withdrawn official address is told apart from an unofficial one', async () => {
    const withdrawn = fixture({revoked: [sha256]});
    assert.equal(await withdrawn.catalog.isTrustedURL(url), false);
    assert.equal(await withdrawn.catalog.isRevokedURL(url), true);
    const requests = withdrawn.requests.length;
    for (const address of ['https://example.test/variant.js', 'data:text/javascript,1', base + 'latest/dist/variant.js']) {
        assert.equal(await withdrawn.catalog.isRevokedURL(address), false, address);
    }
    assert.equal(withdrawn.requests.length, requests, 'an unofficial address is never fetched');
    const other = fixture({revoked: [latest]});
    assert.equal(await other.catalog.isRevokedURL(url), false);
    const none = fixture();
    assert.equal(await none.catalog.isRevokedURL(url), false);
    assert.deepEqual(none.requests, [], 'an empty withdrawal list needs no request');
});
