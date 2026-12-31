/**
 * The words of a page that packages a Plus project into one HTML file with this module.
 * The page's controls, state and wording belong to the packager; hosts supply execution ports.
 */

import type {RuntimeSettings} from './packager-settings.js';

const ja = (locale: string | undefined) => /^ja(?:-|$)/i.test(locale || '');

type Failure = {code?: string; message: string};
type CustomFailure = {extensionId?: string; url: string; message: string};
/** A `data:` address is the code itself, not something to read. */
const address = (url: string, inline: string) => url.startsWith('data:') ? inline : url;
const runtimeList = (runtime: RuntimeSettings, stageManaged: boolean, words: {size: string; managed: string; framerate: string; turbo: string;
    interpolation: string; hq: string; clones: string; unlimited: string; fencing: string; limits: string}) => [
    stageManaged ? words.managed : `${words.size} ${runtime.width}×${runtime.height}`,
    `${words.framerate} ${runtime.framerate}`,
    runtime.turbo && words.turbo, runtime.interpolation && words.interpolation, runtime.highQualityPen && words.hq,
    runtime.maxClones !== 300 && `${words.clones} ${runtime.maxClones === Infinity ? words.unlimited : runtime.maxClones}`,
    !runtime.fencing && words.fencing, !runtime.miscLimits && words.limits
].filter(Boolean) as string[];
const reason = ({code, message}: Failure) => `${code || ''} ${message}`;

export function packagerPageMessages(locale: string | undefined) {
    return ja(locale) ? {
        selected: (title: string) => `${title}: 外部依存がないことを確認してからHTMLを生成してください。`,
        readFailed: (error: Failure) => `作品を読み込めませんでした: ${reason(error)}`,
        chooseProject: '作品を選び、外部依存がないことを確認してください。',
        verifying: '作品と拡張のバイト列を検証しています…',
        runtimeSettings: (runtime: RuntimeSettings, stageManaged: boolean, fromEditor: boolean) =>
            `${fromEditor ? 'エディターの現在の設定' : '作品の設定'}: ${runtimeList(runtime, stageManaged, {size: 'ステージの大きさ',
                managed: 'ステージの大きさは作品の「ステージ」の設定に従う', framerate: 'フレームレート', turbo: 'ターボモード',
                interpolation: '動きの補間', hq: '高品質ペン', clones: 'クローンの上限', unlimited: 'なし',
                fencing: 'ステージ外への移動を許可', limits: 'その他の制限を解除'}).join('、')}。このままHTMLに入れます。「動作・見た目・通信の設定」で変えられます。`,
        settingsChanged: '設定を変えました。HTMLに反映するには、もう一度生成してください。',
        noManifest: 'Plus Manifestがありません。通常の作品には標準Packagerを使用してください。',
        customUnavailable: (error: CustomFailure) =>
            `生成を拒否しました: カスタム拡張「${error.extensionId}」をHTMLに同梱できませんでした（${address(error.url, '作品内のデータ')}）。${error.message}`,
        retrying: (url: string, attempt: number, attempts: number) =>
            `接続できませんでした。再試行しています（${attempt}/${attempts}）: ${url}`,
        generated: (allTrusted: boolean) => allTrusted ?
            'HTMLを生成しました。拡張はすべてカタログに載っているので、このHTMLを開いても許可の確認は出ません。' :
            'HTMLを生成しました。カタログにない拡張があるので、このHTMLを開くたびに、その拡張を許可するか確認します。',
        zipGenerated: 'zipを生成しました。展開した中身をWebサイトに置いてください。',
        refused: (error: Failure) => `生成を拒否しました: ${reason(error)}`,
        handoffFailed: (error: Failure) => `Plus HTML出力を開始できませんでした: ${error.message}`
    } : {
        selected: (title: string) => `${title}: Confirm that it has no external dependencies, then generate the HTML.`,
        readFailed: (error: Failure) => `Could not read the project: ${reason(error)}`,
        chooseProject: 'Choose a project and confirm that it has no external dependencies.',
        verifying: 'Verifying the bytes of the project and its extensions…',
        runtimeSettings: (runtime: RuntimeSettings, stageManaged: boolean, fromEditor: boolean) =>
            `${fromEditor ? 'The editor’s current settings' : 'The project’s settings'}: ${runtimeList(runtime, stageManaged, {size: 'stage size',
                managed: 'the project’s own stage settings decide the stage size', framerate: 'frame rate', turbo: 'turbo mode',
                interpolation: 'interpolation', hq: 'high quality pen', clones: 'clone limit', unlimited: 'none',
                fencing: 'sprites may leave the stage', limits: 'other limits removed'}).join(', ')}. They go into the HTML; change them in the settings.`,
        settingsChanged: 'The settings changed. Generate the HTML again to apply them.',
        noManifest: 'This project has no Plus Manifest. Use the standard Packager for other projects.',
        customUnavailable: (error: CustomFailure) =>
            `Refused to generate: the custom extension “${error.extensionId}” cannot be included in the HTML (${address(error.url, 'data in the project')}). ${error.message}`,
        retrying: (url: string, attempt: number, attempts: number) =>
            `Could not connect. Retrying (${attempt}/${attempts}): ${url}`,
        generated: (allTrusted: boolean) => allTrusted ?
            'Generated the HTML. Every extension is in the catalog, so opening it asks for no permission.' :
            'Generated the HTML. Some extensions are not in the catalog, so opening it asks each time whether to allow them.',
        zipGenerated: 'Generated the ZIP. Put its extracted files on a website.',
        refused: (error: Failure) => `Refused to generate: ${reason(error)}`,
        handoffFailed: (error: Failure) => `Could not start the Plus HTML export: ${error.message}`
    };
}
