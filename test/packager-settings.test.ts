import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {applyPackagerSettings, defaultPackagerSettings, editorRuntimeSettings, initialRuntimeSettings, packagerPageMessages} from '@kubohiroya/turbowarp-extension-loader/packager';
const {Packager} = createRequire(import.meta.url)('@turbowarp/packager');

const project = (json: string) => ({targets: [{isStage: true, comments: {a: {text: 'note'}, b: {text: `Configuration\n${json} // _twconfig_`}}}]});

test('the defaults are the standard Packager\'s', () => {
    const plain = new Packager().options;
    assert.deepEqual(applyPackagerSettings(new Packager(), defaultPackagerSettings()).options, plain);
});

test('chosen settings reach the Packager options, and unusable ones are refused', () => {
    const settings = defaultPackagerSettings();
    settings.runtime = {...settings.runtime, width: 640, height: 400, framerate: 60, turbo: true, maxClones: Infinity};
    settings.controls.pause = true;
    settings.controls.fullscreen = true;
    settings.colors.accent = '#123456';
    settings.loading.text = 'Loading';
    const {options} = applyPackagerSettings(new Packager(), settings);
    assert.deepEqual([options.stageWidth, options.stageHeight, options.framerate, options.turbo, options.maxClones], [640, 400, 60, true, Infinity]);
    assert.deepEqual([options.controls.pause.enabled, options.controls.greenFlag.enabled], [true, false]);
    assert.deepEqual([options.appearance.accent, options.loadingScreen.text], ['#123456', 'Loading']);
    assert.match(options.custom.css, /tw-plus-diagnostics/);
    const refused = (change: (value: typeof settings) => void) => {
        const value = defaultPackagerSettings();
        change(value);
        assert.throws(() => applyPackagerSettings(new Packager(), value), {code: 'INVALID_PACKAGE_SETTINGS'});
    };
    refused(value => {value.colors.background = 'red;} body{';});
    refused(value => {value.icon = new Blob(['x'], {type: 'text/html'});});
    refused(value => {value.runtime.framerate = NaN;});
    refused(value => {value.runtime.width = 0;});
});

test('the editor\'s settings come before those an existing project carries', () => {
    const carried = project('{"framerate":60,"runtimeOptions":{"maxClones":Infinity,"fencing":false},"hq":true,"width":640,"height":"bad"}');
    const {runtime, stageManaged} = initialRuntimeSettings(carried);
    assert.equal(stageManaged, false);
    assert.deepEqual(runtime, {...defaultPackagerSettings().runtime, framerate: 60, maxClones: Infinity, fencing: false, highQualityPen: true, width: 640});
    const editor = editorRuntimeSettings({runtime: {stageWidth: 800, stageHeight: 600, frameLoop: {framerate: 24}, turboMode: true,
        interpolationEnabled: false, runtimeOptions: {maxClones: 300, fencing: true, miscLimits: true}}});
    assert.deepEqual(initialRuntimeSettings(carried, editor).runtime, {width: 800, height: 600, framerate: 24, turbo: true,
        interpolation: false, highQualityPen: true, maxClones: 300, fencing: true, miscLimits: true});
    assert.equal(editorRuntimeSettings({}), null);
    for (const other of [undefined, {targets: []}, project('{broken'), project('[1]')]) {
        assert.deepEqual(initialRuntimeSettings(other), {runtime: defaultPackagerSettings().runtime, stageManaged: false});
    }
    assert.equal(initialRuntimeSettings(project('{"plusStage":{"mode":"fluid"}}')).stageManaged, true);
    assert.equal(initialRuntimeSettings({targets: [], extensionStorage: {plusstage: {settings: {mode: 'short'}}}}).stageManaged, true);
});

test('the page says which settings go into the HTML', () => {
    const runtime = {...defaultPackagerSettings().runtime, turbo: true, maxClones: Infinity};
    const ja = packagerPageMessages('ja');
    assert.match(ja.runtimeSettings(runtime, false, true), /^エディターの現在の設定: ステージの大きさ 480×360、フレームレート 30、ターボモード、クローンの上限 なし。/);
    assert.match(ja.runtimeSettings(runtime, true, false), /^作品の設定: ステージの大きさは作品の「ステージ」の設定に従う、/);
    assert.match(packagerPageMessages('en').runtimeSettings(runtime, false, false), /stage size 480×360, frame rate 30, turbo mode, clone limit none/);
});
