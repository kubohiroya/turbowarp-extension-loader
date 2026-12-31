// SPDX-License-Identifier: MPL-2.0
// Original Plus Editor page markup and styles, relicensed by their rights holder.
import {parseNetworkAddresses} from './packager-network.js';
import {defaultPackagerSettings, type PackagerSettings, type RuntimeSettings} from './packager-settings.js';

export function createPackagerPageView(document: Document, editorURL: string) {
    const style = document.createElement('style');
    style.textContent = `
body{margin:0;background:#f1f5f9;color:#172033;font:16px/1.6 system-ui,sans-serif}main{max-width:760px;margin:48px auto;padding:32px;background:white;border-radius:18px;box-shadow:0 12px 40px #0f172a12}h1{font-size:28px;line-height:1.3;margin-top:0}label{display:block;margin:24px 0}input[type=file]{display:block;margin-top:8px}button,a.download{font:inherit;border:0;border-radius:8px;padding:12px 18px;background:#1d4ed8;color:white;cursor:pointer;text-decoration:none}button:disabled{opacity:.5;cursor:wait}button:focus-visible,a:focus-visible{outline:3px solid #60a5fa;outline-offset:3px}.note{padding:16px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px}p[role=status]{min-height:52px}[hidden]{display:none!important}fieldset{border:0;margin:0;padding:0;min-width:0}details{margin:24px 0;padding:12px 16px;border:1px solid #cbd5e1;border-radius:8px}summary{cursor:pointer;font-weight:600}summary:focus-visible{outline:3px solid #60a5fa;outline-offset:3px}h2{font-size:17px;margin:20px 0 4px}details label{margin:8px 0}input[type=text],input[type=number],textarea{font:inherit;box-sizing:border-box;width:100%;padding:8px;border:1px solid #94a3b8;border-radius:6px}input[type=color]{vertical-align:middle;margin-right:8px}@media(max-width:800px){main{margin:12px;padding:24px}}
`;
    const content = document.createElement('div');
    content.innerHTML = `<main>
<h1>TurboWarp Plus Editor 単一HTML出力</h1>
<p>作品が使う機能拡張を検証して同梱し、1つのHTMLファイルか、Webサーバーに置くzipにします。</p>
<p class="note">生成前に拡張ごとの実行内容を確認します。配布されたHTMLを開く人にも実行許可を確認します。外部API・モデル・画像などの依存資産は自動で同梱できません。拡張がそれらを使う場合は、「動作・見た目・通信の設定」で接続先を指定してください。</p>
<label>作品ファイル（SB3）<input type="file" accept=".sb3,application/x.scratch.sb3" data-testid="plus-package-file"></label>
<label>出力の形
<select data-testid="plus-package-format">
<option value="html">1つのHTMLファイル</option>
<option value="zip">Webサーバーに置くzip</option>
</select>
</label>
<p class="note" hidden data-testid="plus-package-zip-note">zipは、展開した中身をWebサイトに置いて使います。展開したHTMLを直接開いても動きません。手元で開いてもらう場合は、1つのHTMLファイルを選んでください。</p>
<label>書き出し時の作品データの格納方式
<select data-testid="plus-package-storage">
<option value="standard">SB3 の標準の格納方式</option>
<option value="embedded-data">台本・素材を作品 JSON 内に同梱</option>
</select>
</label>
<p class="note" hidden data-testid="plus-package-runtime"></p>
<details data-testid="plus-package-settings"><summary>動作・見た目・通信の設定</summary>
<fieldset>
<h2>動作</h2>
<label>ステージの幅<input type="number" name="width" min="1" max="4096" step="1" required></label>
<label>ステージの高さ<input type="number" name="height" min="1" max="4096" step="1" required></label>
<label>フレームレート<input type="number" name="framerate" min="0" max="240" step="any" required></label>
<label><input type="checkbox" name="turbo"> ターボモード</label>
<label><input type="checkbox" name="interpolation"> 動きの補間</label>
<label><input type="checkbox" name="highQualityPen"> 高品質ペン</label>
<label><input type="checkbox" name="unlimitedClones"> クローンの数を制限しない</label>
<label><input type="checkbox" name="unfenced"> ステージの外への移動を許可</label>
<label><input type="checkbox" name="unlimited"> その他の制限を解除</label>
<h2>操作</h2>
<label><input type="checkbox" name="autoplay"> 開いたらすぐに始める（ブラウザーの制限で、クリックするまで音が出ないことがあります）</label>
<label><input type="checkbox" name="greenFlag"> 緑の旗ボタンを表示</label>
<label><input type="checkbox" name="stopAll"> 停止ボタンを表示</label>
<label><input type="checkbox" name="pause"> 一時停止ボタンを表示</label>
<label><input type="checkbox" name="fullscreen"> 全画面ボタンを表示</label>
<h2>読み込み画面</h2>
<label><input type="checkbox" name="progressBar"> 進み具合のバーを表示</label>
<label>文字<input type="text" name="loadingText"></label>
<label>画像<input type="file" accept="image/*" name="loadingImage"></label>
<label>画像の大きさ
<select name="loadingImageMode"><option value="normal">元の大きさ</option><option value="stretch">画面に合わせる</option></select>
</label>
<h2>色</h2>
<label><input type="color" name="background">背景</label>
<label><input type="color" name="foreground">読み込み画面の文字とバー</label>
<label><input type="color" name="accent">操作ボタンと入力欄の強調</label>
<h2>アイコン</h2>
<label>ブラウザーのタブに出る画像<input type="file" accept="image/*" name="icon"></label>
<h2>通信</h2>
<label>通信を許可する接続先（1行に1つ）<textarea name="network" rows="3" spellcheck="false" placeholder="https://api.example.com"></textarea></label>
<p>何も書かなければ、外部とは通信できません。書いた場合は、作品を開く人にも接続先を示して確認します。通信しないことを選ばれても、作品は始まります。</p>
</fieldset>
<p>ここで選んだ設定は書き出すファイルだけに入り、作品は変わりません。見た目と通信の設定は、このページを閉じると標準に戻ります。</p>
<p>クラウド変数、独自のカーソル、独自のCSS・JavaScript、ゲームパッドとマウス固定の追加機能、コンパイラーの設定、変数表示の色、ユーザー名、Windows・macOS・Linuxのアプリ出力には対応していません。</p>
</details>
<label><input type="checkbox" data-testid="plus-package-resources"> カスタム拡張を含むすべての拡張が、「通信」で指定した接続先のほかに、外部API・モデル・画像・音声などを使わないことを確認しました。</label>
<button type="button" disabled data-testid="plus-package-generate">確認して生成</button>
<p role="status" aria-live="polite" data-testid="plus-package-status">Editorから作品を受け取るか、SB3を選んでください。</p>
<a class="download" hidden data-testid="plus-package-download">生成したファイルを保存</a>
<p><a href="editor.html">Editorへ戻る</a></p>
</main>`;
    document.title = 'TurboWarp Plus Editor 単一HTML出力';
    content.querySelector<HTMLAnchorElement>('a[href="editor.html"]')!.href = editorURL;
    document.head.append(style);
    document.body.append(content);
    const field = <T extends HTMLElement = HTMLInputElement>(name: string) => content.querySelector<T>(`[name="${name}"]`)!;
    const {runtime: standard, autoplay, loading, colors} = defaultPackagerSettings();
    field('autoplay').checked = autoplay;
    field('progressBar').checked = loading.progressBar;
    for (const [name, color] of Object.entries(colors)) field(name).value = color;
    let runtime = standard;
    const setRuntime = (next: RuntimeSettings, stageManaged: boolean) => {
        runtime = next;
        for (const name of ['width', 'height', 'framerate'] as const) field(name).value = String(next[name]);
        for (const name of ['width', 'height']) field(name).disabled = stageManaged;
        for (const name of ['turbo', 'interpolation', 'highQualityPen'] as const) field(name).checked = next[name];
        field('unlimitedClones').checked = next.maxClones === Infinity;
        field('unfenced').checked = !next.fencing;
        field('unlimited').checked = !next.miscLimits;
    };
    setRuntime(standard, false);
    const checked = (name: string) => field(name).checked;
    const readSettings = (): PackagerSettings => ({
        runtime: {
            width: field('width').valueAsNumber, height: field('height').valueAsNumber, framerate: field('framerate').valueAsNumber,
            turbo: checked('turbo'), interpolation: checked('interpolation'), highQualityPen: checked('highQualityPen'),
            // A project may carry another limit than the standard one; the box only lifts it.
            maxClones: checked('unlimitedClones') ? Infinity : runtime.maxClones === Infinity ? standard.maxClones : runtime.maxClones,
            fencing: !checked('unfenced'), miscLimits: !checked('unlimited')
        },
        autoplay: checked('autoplay'),
        controls: {greenFlag: checked('greenFlag'), stopAll: checked('stopAll'), pause: checked('pause'), fullscreen: checked('fullscreen')},
        loading: {progressBar: checked('progressBar'), text: field('loadingText').value.trim(), image: field('loadingImage').files?.[0] ?? null,
            imageMode: field<HTMLSelectElement>('loadingImageMode').value === 'stretch' ? 'stretch' : 'normal'},
        colors: {background: field('background').value, foreground: field('foreground').value, accent: field('accent').value},
        icon: field('icon').files?.[0] ?? null,
        network: parseNetworkAddresses(network.value)
    });
    const network = field<HTMLTextAreaElement>('network');
    const checkNetwork = () => {
        network.setCustomValidity('');
        try {
            parseNetworkAddresses(network.value);
        } catch (error) {
            network.setCustomValidity(`接続先は「https://api.example.com」のように、https:// か wss:// で始まる名前だけを書いてください。パスや「*」は使えません: ${(error as {address?: string}).address}`);
        }
    };
    network.addEventListener('input', () => network.setCustomValidity(''));
    /** Open the settings at a value the browser refuses; true when there is none. */
    const checkSettings = () => {
        checkNetwork();
        const invalid = [...content.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('fieldset input, fieldset textarea')].find(input => !input.checkValidity());
        if (invalid) {
            content.querySelector<HTMLDetailsElement>('[data-testid="plus-package-settings"]')!.open = true;
            invalid.reportValidity();
        }
        return !invalid;
    };
    return {readSettings, setRuntime, checkSettings, settings: content.querySelector('fieldset')!, dispose() {style.remove(); content.remove();}};
}
