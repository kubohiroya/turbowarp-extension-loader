// One-off: the published lookup, from the Editor's own origin, over the real network.
import {chromium} from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const origin = 'https://kubohiroya.github.io';
const browser = await chromium.launch();
const page = await browser.newPage();
await page.route(origin + '/live/**', route => {
    const p = new URL(route.request().url()).pathname.slice('/live/'.length);
    if (!p) return route.fulfill({contentType: 'text/html', body: '<!doctype html><title>x</title>'});
    return route.fulfill({contentType: 'text/javascript', body: fs.readFileSync(path.join('dist', p))});
});
page.on('console', m => console.log('console', m.type(), m.text().slice(0, 300)));
page.on('response', r => /jsdelivr/.test(r.url()) && console.log(r.status(), r.url()));
page.on('requestfailed', r => console.log('FAILED', r.url(), r.failure()?.errorText));
await page.goto(origin + '/live/');
const result = await page.evaluate(async () => {
    const {createTrustedCatalog} = await import('/live/catalog-trust.js');
    const read = async signal => (await fetch('https://kubohiroya.github.io/turbowarp-plus-packages/extensions-v1.json', {signal})).json();
    const make = extra => createTrustedCatalog({
        readCatalog: async signal => ({...await read(signal), ...extra}),
        parseCatalog: data => data.extensions.map(({id, package: pkg, unsandboxed, url, sha256, variants}) =>
            ({id, url, sha256, variants, metadata: {package: pkg, unsandboxed}})),
        releases: {scope: '@kubohiroya'}
    });
    const digest = '3a74d6bc50e5ac972bec742647c11fa12b4cbc16cb4aba7d7756f83664075fee';
    const code = {id: 'kubohiroyastructureddata', execution: 'unsandboxed', actualSHA256: digest, source: {type: 'embedded-data'}};
    const timed = async run => { const t = performance.now(); return {answer: await run(), ms: Math.round(performance.now() - t)}; };
    const trusted = make({});
    return {
        official0141: await timed(() => trusted.isTrustedCode(code)),
        revoked: await timed(() => make({revoked: [digest]}).isTrustedCode(code)),
        unknown: await timed(() => trusted.isTrustedCode({...code, actualSHA256: 'a'.repeat(64)}))
    };
});
console.log('RESULT', JSON.stringify(result));
await browser.close();
if (!result.official0141.answer || result.revoked.answer || result.unknown.answer) process.exit(1);
