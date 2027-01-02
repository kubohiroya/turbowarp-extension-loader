import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {serveEditorRuntime} from '@kubohiroya/turbowarp-plus-editor-test-runtime';
import {chromium} from 'playwright';

test('the native VM can register an extension after an extension-free preview', async t => {
    const server = await serveEditorRuntime({script: fileURLToPath(new URL('./preview-page.ts', import.meta.url))});
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(server.url);
    const {registration, ...checks} = await page.evaluate(() => window.checkPreview());
    assert.match(registration, /_afterpreview$/);
    assert.deepEqual(checks, {isolated: true, restored: true, canLoad: false, canLoadBuiltin: false, canLoadUrl: false});
});
