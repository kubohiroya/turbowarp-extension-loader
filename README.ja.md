# turbowarp-extension-loader

[English](README.md) | 日本語

[Editor Issue #4](https://github.com/kubohiroya/turbowarp-plus-editor/issues/4) の GUI 非依存コアです。独立Gitリポジトリで管理し、`@kubohiroya/turbowarp-extension-loader` として npm に MPL-2.0 で公開しています。既存の配布ライブラリや npm パッケージを置き換えません。

```sh
npm install @kubohiroya/turbowarp-extension-loader
```

## 実装範囲

- `project.json` の独自フィールド `turboWarpPlus` に版管理したManifestを配置します。通常作品はschema 1、ソースビルド記録を持つ作品はschema 2です。標準SB3仕様ではありません。[保存契約と切り戻し](docs/source-build-record.md)を参照してください。
- Manifest の厳格検証、未知フィールド拒否、重複・標準拡張 ID 拒否、依存順、循環・欠落依存拒否。
- 拡張ごとに4つの source 形式のいずれかで解決、SHA-256 必須固定、UTF-8 検証、コードごと・全体のサイズ上限。
- SHA-256 キーのキャッシュポート。読み出すたびに exact bytes を再検証し、キャッシュ利用時もホストの認可を要求します。
- 明示的なホスト認可後、全拡張の検証・認可が揃ってから登録を始めます。登録 ID 不一致・登録失敗はホスト transaction の rollback を要求します。
- キャンセル、取得・認可のタイムアウト、Remote の一時的な失敗の有限回の再試行、重複ロード拒否、unload、診断イベント。

標準拡張・汎用カスタム URL・従来の Data URL は読み替えません。Manifest がない作品ではホストポートを呼び出しません。作品内の `execution: "unsandboxed"` は要求値であり権限ではありません。`trusted` などの未知フィールドは拒否します。

### ソースの形式

`source` は拡張のバイト列の所在を示します。作者が決めるもので、4つの形式があります。この4つは SB3 の保存形式および選択画面と同じ名前なので、層の間で読み替えが起きません。

| 形式 | 構造 | バイト列の出どころ |
| --- | --- | --- |
| `remote-non-cacheable` | `{type, url}` | 毎回 `url` を HTTPS 取得 |
| `remote-cacheable` | `{type, url}` | cache port、無ければ `url` を HTTPS 取得 |
| `embedded-file` | `{type, path, url?}` | `path` のアーカイブ内エントリ、無ければ `url` |
| `embedded-data` | `{type, url?}` | 作品の文書の `data:` 運び手、無ければ `url` |

embedded の2つは兄弟です。どちらも「作品だけで、オフラインで、どこでも動く」を実現します。違いは運び手で、運び手が「ほかに誰が読めるか」を決めます。`embedded-data` は、標準 TurboWarp がこの Manifest を知らないまま作品を開けるようにする形です。標準ホストは作品の文書の中の URL を探すので、バイト列がその URL そのものになります。

持っている中身は弱いソースではありません。ManifestがSHA-256を固定しているため、固定されたコードそのものか、さもなくば `DIGEST_MISMATCH` で失敗します。運び手が欠けている場合は `retained-copy-unavailable` を診断として報告して `url` へ退避し、その URL は参照形と同じ redirect・最終URL方針のもとで固定バイト列を返さなければなりません。`path` は `extensions/*.js` 方針に従います。

キャッシュを読み書きするのは `remote-cacheable` だけです。embedded の作品は既に中身を持っているので、ブラウザーに2つ目の控えを置いても得るものがなく、作者もそれを求めていません。

古い版が使っていた3つの綴り（`remote`、`cached`、`embedded`）は**拒否します**。それぞれ、何が置き換えるかをメッセージで示します。対になった2つは読み替えもしません。古い名前は選択を暗黙にしていたので、それを決めるのは読む人です。

## ホスト側の接続

```js
import {createExtensionLoader, createFetchPort} from '@kubohiroya/turbowarp-extension-loader';

const loader = createExtensionLoader({
    embeddedReader: archiveReader,
    fetcher: createFetchPort(),
    trustProvider: {
        async authorize(resolved, {signal}) {
            const approved = await showHostPermissionDialog(resolved, signal);
            return {allowed: approved, scope: 'digest', sha256: resolved.sha256};
        }
    },
    registrar: hostTransactionalRegistrar,
    diagnostics: event => displayDiagnostic(event)
});

await loader.loadProject(parsedProjectJSON);
// A new project must unload the prior project first.
await loader.unload();
```

`trustProvider` はホストが所有します。要求 ID、バージョン、申告発行者、取得元、SHA-256、要求 capability を受け取り、承認 UI やホストの固定ポリシーを使って判断してください。作品内の名前・ドメイン・発行者文字列だけを承認の根拠にしません。SHA-256 は内容の一貫性を保証するだけで安全性や発行者の本人性は保証しません。ホストは承認履歴の保存・取消・有効期限を管理します。

登録ポートは `begin({signal})` → `register(authorizedCode,{signal})` → `commit({signal})` を実装し、どの登録が失敗しても `rollback()` で登録状態を復旧できる必要があります。`register()` は実際の `getInfo().id` と対応する登録結果 `{id}` を返します。ホストは既存 VM 内の ID 競合も拒否してください。`unload(ids)` は依存の逆順で呼ばれます。契約は TypeScript の型（`dist/*.d.ts` として公開）に記載しています。

scratch-vm 用のアダプターは `./scratch-vm` にあります（後述）。そこの registrar は、VMへ追加する `getExtensionServicePort()` と組み合わせ、同一VMの登録テーブル・dispatchサービスの所有権を追跡してrollback/unloadします。Editorと別バンドルのPackagerもVM内の同じサービスを利用します。標準VMを使用する同一バンドルではdispatch同一性を確認し、未対応の別バンドルでは拒否します。Loaderコア自身はVM private APIへ依存しません。

## セキュリティ境界と制約

- core は JS を評価しません。評価権限と VM 内部 API はホストに限定します。
- ロールバックはホストの拡張登録状態の保証です。一度評価した特権 JS の DOM / ネットワーク等の副作用を巻き戻すことはできません。安全なコードの承認は別途必要です。
- 初期版は Remote の HTTP、資格情報付き URL、フラグメント、リダイレクトをすべて拒否します。HTTPS URL の正常取得だけで認可しません。
- `createFetchPort()` はリダイレクト無効、credentials 不送信、referrer 不送信、ストリームの実サイズ制限を適用します。CORS / CSP / offline の fetch 拒否は `LOAD_FAILED` の `cause` に保持し、失敗した HTTP 応答はステータスも同じ `cause` に残します。ネットワーク層の詳細分類はcauseへ委ね、CORS/CSPはEditor側の実ブラウザーE2Eで検証します。
- injected fetch ポートは `finalURL` と明示的な空 `redirects` を返す必要があります。ポート自体は信頼済みホストが実装する境界であり、再試行もその境界に置いています（後述）。
- 取得・認可は応答しないポートでもタイムアウトします。登録処理はキャンセル後も完了を待ってから rollback します。遅れて完了する登録と rollback の競合を避けるため、登録ポートが `AbortSignal` に応答しない場合、登録中の有限時間終了は保証できません。
- キャッシュの容量・失効・永続化・出所ログはホストのポートが担当します。壊れたキャッシュを暗黙に無視して Remote へ切り替えません。
- `./packager` は source 形式の相互変換、明示承認付きData URL移行、lock/license metadata保持、offline SB3準備を提供します。外部依存資源がある拡張は同梱を推測せず拒否します。署名・発行者鍵のpinningはホスト側で追加できる設計で、初期実装は内容・取得元に束縛したセッション承認です。
- ZIP の実装は `createProjectIO({zip: JSZip})` に注入します。core の codec が ZIP central directory を直接検査し、重複・経路・宣言容量を検証してから、ストリーム展開の実容量と CRC32 を検査します。外部実装の archive port を使う場合も同等の検証が必要です。

既定値は最大64拡張、1拡張16 MiB、合計64 MiB、取得・認可30秒です。1拡張と合計の既定値は project codec の1 entry と全展開量の上限に揃えてあり、作品に格納できる拡張ファイルは Loader でも読めます。ホストは loader options で下げられます。データURLやHTTPの開発モード例外はありません。標準 TurboWarp / 非対応エディターが独自 Manifest と ZIP エントリを破棄する可能性があるため、保持対応のないホストでの再保存は移行手段になりません。

### Remote の一時的な失敗の再試行

再試行は fetch ポートに置いています。`createFetchPort()` は自身を `withFetchRetry()` で包むため、既定ポートを使うホストは変更不要です。独自ポートを注入するホストも `withFetchRetry(hostPort)` で同じように包めます。core 自身の解決ループに再試行を置かない理由は2つあります。再試行は転送層の方針である一方、同じループの他の失敗（digest 不一致、壊れたキャッシュ、認可の拒否）は決して繰り返してはならないこと。そして core は任意のポートが投げたものを分類できないため、ここで再試行すると推測するか、既存の全ポートに新しいエラー契約を強いることになること。**その帰結として、core は注入されたポートの挙動を強制できません。** 独自ポートを実装するホストが自分で決めることになり、`./project-catalog` と `./project-authoring` は渡されたポートと同じだけ再試行します。

| 失敗 | 再試行する | 再試行しない |
| --- | --- | --- |
| HTTP 応答があった | 408 / 425 / 429 と 5xx 全般 | それ以外の 4xx。404 は「無い」という答え |
| 応答が無かった | 接続できなかった場合 | `AbortSignal` による中止。タイムアウトも含む |
| 要求の前 | — | URL・HTTP・資格情報・フラグメントの拒否（`INVALID_SOURCE`） |
| 応答の後 | — | リダイレクトと最終 URL の不一致（`FETCH_FAILED` / `REDIRECT_DENIED`）、サイズ上限（`INVALID_BYTES`）、digest 不一致、壊れたキャッシュ、認可の拒否 |
| キャッシュヒット | — | ハッシュ固定のエントリは CDN に接触しないため対象外 |

分類は `isTransientFetchFailure(error)` として公開し、`createFetchPort()` が出す `FETCH_FAILED` は HTTP ステータスを `cause` に保持するので、包む側から読めます。ただし分類できない事象が1つあります。ブラウザーの `fetch()` は、接続できなかった場合・DNS 失敗・オフライン・CORS / CSP による拒否のいずれでも同一の `TypeError` を返します。仕様が意図して区別させていません。したがって CORS / CSP による拒否も、本来の対象である接続失敗と一緒に再試行されます。これが許容できるのは待ち時間の上限が小さいからであり、上限を小さくした理由でもあります。

**待ち時間は二重に制限されます。** `DEFAULT_FETCH_RETRY` は再試行2回、400 ms → 800 ms のバックオフで、最初の試行から5秒を超えて新しい試行を始めません。この上限はバックオフの待機も含むため、1回目が遅ければそれだけで使い切ります。その上に、取得・認可の既定タイムアウト30秒が操作全体を覆います。これは fetch 1件ごとのタイマーではなく、全拡張の取得・認可・登録を1つのタイマーで覆うものです。よって再試行でタイムアウトが倍になることはありません。30秒は本変更の前から最悪値であり、後も最悪値のままです。上限が決めるのは、その30秒のうち1つの URL が問い直しに使える分だけです。バックオフ待機は signal で中断され、待ち切ることはないので、キャンセルは即時のままです。`createFetchPort(fetchImpl, {retries: 0})` で従来の1回だけの挙動に戻せます。`onRetry` が各待機を通知するので、ホストは進捗を表示できます。

あきらめたら最後です。登録は全エントリの検証・認可が揃ってから始まるため、再試行を使い切ったエントリが1件あれば操作全体が失敗します。エントリは1件ずつ解決するので、その後のエントリは取得されません。操作の `AbortSignal` も中止するので、core がもう待っていないポートの処理は停止します。ホスト transaction は rollback し、元の作品が復元されます。そこから先は待っている人が再試行機構であり、ホストは作品を開き直すか拡張の追加をやり直すよう求めます。誰も見ていないため再試行で失敗を吸収しなければならないビルド時のカタログ生成とは、意図して方針を逆にしています。

**「やり直す」を勧めるかどうかは別の問いで、判定も別です。** `isTransientFetchFailure(error)` は fetch ポートが転送1件を見て、自分で再試行するかを決めるためのものです。操作全体の失敗（`load()`、`./project-catalog`、`./project-authoring` の拒否）を受け取ったホストは、代わりに `isWorthAskingAgain(error)` に問います。いちばん多い経路で両者の答えは逆になります。ブラウザーの `TypeError` は `LOAD_FAILED` に包まれてホストに届き、前者は false、後者は true を返します。`isWorthAskingAgain` が true を返すのは、中の失敗がすべて次の試行で避けられうるものだけのときです。fetch ポートから出た転送の失敗（オフライン・DNS・CORS・CSP）、HTTP 408 / 425 / 429 / 5xx、操作の `TIMEOUT` がそれにあたります。問い直しても同じ拒否が返るもの（`DIGEST_MISMATCH`、`CACHE_INTEGRITY`、`REDIRECT_DENIED`、`INVALID_SOURCE`、`TRUST_DENIED`、`UNSUPPORTED_SCHEMA`、それ以外の HTTP 4xx とその他すべてのコード）は false です。利用者が押したキャンセルである `CANCELLED` も、本人の答えなので false です。`ROLLBACK_FAILED` はホストの復旧が先なので false です。説明できないものも false で、ホスト自身が投げた素の `TypeError` もこれにあたります。Loader は出どころによって転送の失敗と区別します。`AggregateError` や `cause` の連鎖のどこかに恒久的な拒否が1つでもあれば false です。また `onRetry` は全体で何回まで試すかを `attempts` で渡すので、ホストは再試行設定を知らなくても「3回中2回目」と出せます。

## IndexedDB 永続キャッシュ（ブラウザホスト用）

`cache.readWithStatus(key, {signal})` は `{status: "hit", bytes}`、`{status: "missing"}`、`{status: "corrupt"}` を返します。レコード・gzip・展開後サイズの破損はキャッシュ所有先で診断し、ストレージ障害と取消は引き続きrejectします。hitでも呼出側のSHA-256照合は必要です。既存の `get` の挙動と保存スキーマは変更しません。


固定された npm `name@exact-version` のCDN配信を想定し、**cache first** とします。ハッシュで固定されたキャッシュがあればオンライン・オフラインを問わずCDNへ問い合わせません。キャッシュミス時のみ既存Remote Fetch Portが取得します。URLに `latest`、semver範囲、バージョン省略等の可変指定を使わないことをホスト側で保証してください。キャッシュの保持にはTTLを設けず、容量超過時のLRU、明示消去、ブラウザのストレージ削除のみで削除します。gzip展開後のSHA-256照合とunsandboxed実行認可は毎回必要です。


`./indexeddb-cache` はリモートで取得・SHA-256 検証済みの JS バイト列を、ブラウザ再起動をまたいで再利用するための **任意の Cache Port アダプター**です。Loader コア側には IndexedDB 依存を持たせません。

```js
import {createIndexedDBContentCache}
    from '@kubohiroya/turbowarp-extension-loader/indexeddb-cache';

const cache = createIndexedDBContentCache({
    databaseName: 'turbowarp-plus-extension-cache',
    maxBytes: 32 * 1024 * 1024, // compressed storage quota
    maxDecompressedBytes: 16 * 1024 * 1024
});
const loader = createExtensionLoader({...hostPorts, cache});
// 終了・ログアウトなどの明示操作で await cache.clear() / await cache.close()
```

- キーは lowercase SHA-256 hex。**保存する値は生JSではなく gzip 圧縮されたバイト列**（format: `gzip-v1`、元サイズを併記）。取得時に展開して Loader に返します。既定32 MiB は**圧縮後の総保存容量**、展開後の最大サイズは16 MiB（1拡張の既定値）、有効期限なし。容量超過時は最終アクセス順LRUで削除します。旧形式の非圧縮エントリは読み込まず削除します。
- 展開は出力サイズを制限し、改ざん・gzip破損や展開超過を拒否します。ブラウザの `CompressionStream` / `DecompressionStream` が必要です。非対応環境で生JSへ黙って切り替えて保存することはありません。
- キャッシュを利用した際にも Loader コアが **取得バイト列の SHA-256 を再検証** し、毎回 trustProvider の権限判定を適用します。キャッシュが信頼判断を代行することはありません。
- キャッシュは IndexedDB を使用できるブラウザ origin に紐付き、ブラウザのストレージ削除・プライベートモード・容量不足等で消える場合があります。ブラウザからの永続化保証はありません。
- IndexedDB が利用できない環境では生成時に明示的に失敗します。ホストは必要に応じて `createMemoryContentCache` にフォールバックできます。ただしキャッシュ障害を無条件に無視してコード実行するのではなく、ホスト側で失敗方針を決めてください。
- 新たな Remote バイト列を取得し保存した場合も、権限承認は毎回別途必要です。コード内から追加取得される依存リソースや外部サービスはこのキャッシュの対象外です。
- Web/Editor はこのポートを初期化して注入するだけとし、`scratch-gui` と `turbowarp-plus-editor` に別のキャッシュロジックを実装しないでください。

### そのバイト列が誰のものか、どう手放すか

キャッシュは内容アドレス方式です。キーが digest なので、2つの作品が同じ拡張を使っていても実体は
1つで、持っていないバイト列のキーに書き込むことはできません。だから共有が安全で、同時に
**エントリは誰のものでもありません**。もう1つのストアに「claim」を記録することで、作品ごとの
取り分を一覧し、手放せるようにしています。バイト列を二重に持つことはありません。

```js
const cache = createIndexedDBContentCache({appURI: manifest.uri, sharedDigests: catalogDigests});

await cache.listBuckets();                 // 何かを持っている作品すべてと、その量
await cache.listBucket(manifest.uri);      // この作品が持っているもの
await cache.listBucket(SHARED_BUCKET);     // どの作品のものでもないもの
await cache.deleteBucket(manifest.uri);    // 手放す。他が参照していないバイト列も回収する
```

カタログの拡張は版が固定で多くの作品が共有するので、`sharedDigests` でどれか1つの作品の下に
入らないようにします。そうしないと、最初に取得した作品が、他の全作品が使い回す容量の責任を
負っているように見え、その作品を手放すと他がまだ使いたいバイト列まで落ちます。この集合は書き込み
ごとに読むので、カタログの読み込みに合わせて埋めていけます。どの作品を開いているか言えないホスト
は、すべてを shared に入れます。名前を推測するのは、無いと認めるより悪いからです。

作品を開き直しても1つのキャッシュを使い続けるホスト（たとえば VM ごとに1つ）は、`appURI` に
関数を渡します。`sharedDigests` と同じく書き込みごと（`put` を呼んだとき）に読むので、各書き込みは
その時点で開いている作品の下に入り、関数が `undefined` を返した書き込みは shared に入ります。
文字列を渡せば、これまでどおりキャッシュの寿命の間ずっと1つの作品を指します。

```js
let openProject;                           // いま開いている作品の URI。無ければ undefined
const cache = createIndexedDBContentCache({appURI: () => openProject, sharedDigests: catalogDigests});
// 読み込むたびに: openProject = prepared.manifest?.uri;
```

バケットを手放すと claim が落ち、**他が参照していない**バイト列だけが回収されます。2回参照されて
いる1つの実体は残ります。もう一方の作品は失うことを求めていません。容量超過で追い出すときは
claim も一緒に落ちるので、バケットが「もう無いもの」を並べることはありません。

誰が入れたかの記録は無いので、作品を手放すとは「**その作品が名指す digest** を手放す」ことです。
別の作品が使い回したはずのバイト列を落とす可能性があります。代償は取得1回だけですが、人に見せる
一覧でそれ以上を約束しないようにしたいです。

### 管理画面のために、作品が実体を何と呼ぶか

digest だけでは人には分からないので、ホストは作品が claim するバイト列を何と呼ぶかを記録できます。作品内の参照、種類、表示名、取得元の URL、作品自身のタイトルです。ラベルは別のデータベース `<databaseName>-labels` に置くので、内容のデータベースの版は変わりません。古い Loader のタブもこれまでどおり開け、ラベルを足すために保存済みのバイト列を捨てることもありません。ラベルが入る前に保存された実体は、ラベル無しで一覧に出ます。

```js
await cache.put(digest, bytes, {label: {ref: 'costume:cat', kind: 'costume', name: 'cat.svg', url}});
await cache.describe(digest, [{ref: 'extension:alpha', kind: 'extension', name: 'Alpha'}]);

const entries = await cache.listEntries();  // 保存された実体ごとに1行。claim とラベルをすべて含む
await cache.releaseClaims([{bucket: uri, key: digest}, {bucket: other, key: digest}]);
```

- 1つの実体に複数のラベルが付きます。バケット・digest・`ref` ごとに1つで、同じ `ref` を記録し直すと置き換わります。そのバケットが digest を claim している間だけ記録します。
- `entry.bytes` は保存された1つの実体の容量です。キャッシュの使用量はこれを足し合わせます。claim ごとに足すと、共有された実体を作品の数だけ数えてしまいます。
- 記録する URL には資格情報・クエリ・フラグメントを残しません。どれかを取り除いたときは `urlRedacted: true` を付け、共有できる取得元としては扱いません。
- ラベルの内容はすべて作品の自己申告です。表示用のデータであり、2つの実体が同じ内容である根拠にも、実行・保持・削除の理由にもしません。並ぶ作品はこのブラウザープロファイルで観測したもので、そのバイト列を使う作品の全一覧ではありません。
- `releaseClaims` はバケットをまたぐ任意の claim を1つのトランザクションで、上と同じ規則で手放し、そのラベルも消します。既に無い claim は0件として数えるので、表示していた一覧が古くても、結果は実際に起きたことを返します。

## 機能拡張のバイト列がどこから来るか

このファミリーは、機能拡張に限らず何を保持するにも4つの形式で整理しています。どの形式かは
**作品の作者**が決めます。

| 形式 | ブラウザー（IndexedDB） | 作品（SB3） | 標準 TurboWarp |
| --- | --- | --- | --- |
| `remote-non-cacheable` | 残さない | 参照だけ | 開けない |
| `remote-cacheable` | 検証した控えを残してよい | 参照だけ | 開けない |
| `embedded-file` | 使わない | 作品が中身を持つ | 開けない |
| `embedded-data` | 使わない | 作品が中身を持つ | **開ける** |

### 作者が決めること、開く人が断れること

4つはすべて作者の決定で、既に Manifest に入っています。読み込み時に残る問いはもっと狭く、
**`remote-cacheable` の控えを、開く人が自分のブラウザーに残すかどうか**だけです。保存先は
その人の端末なので、作者が許した範囲の中でなら下げられます。範囲の中でだけです。

```js
await loader.load(manifest, {
    // 控えを残さない拡張の id。指定しなければ、作者が許したとおりになります。
    declineCaching: new Set(['someextension'])
});
```

Map ではなく Set なのは、これが**断ることしかできない**からです。`remote-non-cacheable` は
禁止であり、書ける反対がありません。作者には開く人から見えない理由があります——控えがあると、
URL が固定したバイト列を返さなくなったことを控えが尽きるまで隠してしまう。共用の機械に渡す
作品にコードを残したくない。断るのは常に安全で、代償はせいぜい取得1回です。他の形式を名指し
ても効果はありません。残り3つはどちらにしてもキャッシュの扱いが決まっています。

断る指定は両方向に効きます。その拡張についてキャッシュを読まず、書き込みもしません。
何も残したくないと言った人には、何も残りません。

### 参照形へ戻れるかどうか

embedded の `url` は、バイト列の取得元を記録します。

```json
{"type": "embedded-file", "path": "extensions/thing-<sha256>.js", "url": "https://example.test/thing.js"}
```

これは2つの働きをします。運び手が欠けたときに取得へ落ちられること、そして**参照形へ戻る道を
残す唯一の手がかり**であること。無ければ、その作品を `remote-cacheable` へ変換することは
二度とできません。指す先が存在しないからです。

`prepareCatalogExtensionChanges` の `distribution` も同じ4つの名前を取ります。カタログの拡張は
どこかから取得したものなので、embedded のどちらの形も、分かっている取得元を捨てずに中身の横へ
残します。URL は、どの形で保存されていても、固定したバイト列を返すか照合します。url が省略可能
なのは一般の場合のためで、どこからも取得していないバイト列 — コスチューム、音、エディター上で
書いた拡張 — には記録すべき取得元がありません。

## 作品を同定するもの

Manifest は `uri` を持てます。その作品をダウンロードできる住所で、同時にその作品を同定するもの
です。

```json
{"schemaVersion": 1, "uri": "https://example.test/editor/turbowarp-plus-projects/66/66aa/0193f0a1-2b3c-7d4e-8f01-2233445566aa.sb3", "extensions": []}
```

1つの作品に1つの URI。何度編集しても変わりません。拡張を足したり形式を変えたりすると Manifest は
組み直されますが、住所はその向こう側で保たれます。だから指紋ではなく住所なのです。指紋は保存
するたびに変わるので、ブラウザーのキャッシュも開く人の選択の記録も、触るたびに同じ作品を別名で
綴じてしまいます。住所は中身が変わっても変わりません。

`prepareCatalogExtensionChanges` と `prepareExtensionAddition` は `uri` を受け取ります。作品が
最初の住所を得るのも、作者が選んだ住所へ移るのも、この経路です。何も言わなければ作品が持って
いる住所がそのまま残り、`readProjectAuthoringState` がその住所を報告するので、ホストは初回保存
かどうかを決める前に見分けられます。`./project-codec` で開いた作品の Manifest に住所が
無ければ、保存のときに `assignProjectURI` で与えます（「SB3 codec」を参照）。割り当てるかどうかはホストの判断です。作者が住所を選んだ
のか、既定が必要な初回保存なのかを知っているのはホストだけだからです。

`./project-authoring` の `createProjectUUID` と `defaultProjectURI` が、作者が住所を選んで
いないときに与える住所を組みます。

```js
const uri = defaultProjectURI(location.origin, createProjectUUID());
```

オリジンはエディターをブラウザーで起動したドメインのもので、パスは付けません（`editor.html` の
パスを付けると、住所がその下にできてしまいます）。配信していない host を名乗ることはありません。
この住所は作品を人に渡すとき SB3 の中に入って一緒に移動するからです。識別子は UUID version 7 なので、初回保存
の時刻順に並びます。2段のディレクトリは UUID の**末尾**から取ります。version 7 の先頭はミリ秒
時計の上位で、ほとんど動かないので、先頭でシャーディングすると**作られた全作品が1つの
ディレクトリに入ります**。

この住所は意図的に不透明です。読みやすい住所はタイトル由来になり、タイトルを変えると変わるので、
1つの作品が2つ目の名前で綴じられます。読みやすさは「公開する」という意図的な操作のもので、その
ときは作者が自分で住所を名乗ります。人が読む一覧には、これと並べて作品のタイトルを出します。

作者がそこへ公開するまで、この住所は何も返しません。それが想定どおりです。**解決しない URI は
何も語りません。** 保存したが公開していない作品と、公開したが住所が腐った作品は、まったく同じに
見えます。解決するかどうかで何かを決めてはいけません。まして何を消すかを決めてはいけません。
URI は作品自身の申告で、検証していません。作品は他の住所も名乗れます。それで壊れるのは帳簿だけ
です。キャッシュは digest をキーにしていて、ヒットごとに照合するからです。

## ソースとビルド

ソースもテストも TypeScript で、`src/*.ts` と `test/*.test.ts` に置き、他の `@kubohiroya/turbowarp-*` パッケージと同じ構成にしています。`tsconfig.json` が出力なしの型検査、`tsconfig.build.json` がそれを継承して出力、`test/tsconfig.json` がテスト用の継承設定です。`npm run build`（`tsc -p tsconfig.build.json`）が ES2022 の ESM と型宣言を `dist/` に出力し、`exports`・`main`/`module`・webpack 4 用のルートファイル（`packager.js` など）はすべて `dist/` を指します。`dist/` は Git に含めず、Git 依存としてインストールされるときに `prepare` スクリプトがビルドします。npm パッケージにはビルド済みの `dist/` を含めます。webpack 4 では従来どおり `./webpack4` の Babel 設定が `dist/` を変換します。

型の厳しさはコアを書いたときの設定を保っています（`strict` と `noUnusedLocals`・`noUnusedParameters`・`noImplicitOverride`・`noImplicitReturns`・`noFallthroughCasesInSwitch`・`verbatimModuleSyntax`）。兄弟パッケージの一部が有効にしている `noUncheckedIndexedAccess` と `exactOptionalPropertyTypes` は、まだ有効にしていません。

## 検証

```sh
npm ci --ignore-scripts
npm run check
```

`npm run check` は `src` と `test` の型検査、テスト、パッケージの dry-run を順に実行します。`npm test` は `dist/` をビルドしてから、パッケージ名経由（`exports` 解決）で公開APIを検証します。テストは Node.js の型除去実行で TypeScript のまま動かし、不正値が拒否されることを確かめるケースでは、公開型をゆるめる代わりにその値をキャストで明示的に渡します。Node.js >=26 の組み込み test runner / Web Crypto を使い、Loader 本体を実行時依存パッケージなしで headless 検証します。ZIP codec の fixture 検証には開発依存の `@turbowarp/jszip` を使います。`test/fixtures/extension.js` はホストに渡すバイト列の fixture で、テスト中に評価しません。`test/scratch-vm/` の `./scratch-vm` の試験は、本物の scratch-vm を動かします。scratch-vm は、TurboWarp Plus Editor の scratch-gui と同じリビジョンを開発依存に固定しています。確かめるのは、本物の登録テーブルと dispatch の上での登録・rollback・unload と、その直列化を通した SB3 の保存と再読込です。これらの試験は型の付いていない VM の代役を作るので、strict なしで型検査します（`test/scratch-vm/tsconfig.json`）。アダプター自体は strict です。

ブラウザーテストでは最小 Editor ランタイムとローカルの HTTPS サーバーを使います。許可済みコードが実 VM で動くこと、CORS で許可されていない応答とリダイレクトを認可前に拒否すること、認可後も CSP が動的評価を阻止することを確かめます。テスト用の証明書の生成には OpenSSL が必要です。`npm run check` の後に実行します。

```sh
npx --no-install playwright install --only-shell chromium
npm run test:browser
```

## 導入と切戻し

ホストの起動時固定・既定 OFF のフィーチャーフラグの内側に接続します。フラグ OFF で Loader ポートを呼び出さず、従来の作品読込経路へ戻せる設計とします。未知の Manifest を保持できないホストでは有効化せず、公開前に SB3 保存→再読込の fixture を検証してください。


## SB3 codec

`./project-codec` は `createProjectIO({zip: JSZip, ...limits})` と `inspectZip(bytes, limits)` を提供します。GUI は Manifest を解釈せず、`prepare` → `activate(context)` と `restoreJSON` / `restoreFiles` / `restoreArchive` を接続します。`embeddedReader` は同じインスタンスを Loader ports に渡します。

`prepare` は JSON object / string / UTF-8 bytes / ArrayBuffer / Blob と SB3 ZIP を受け取り、`{manifest, input, context}` を返します。Manifest があれば core で検証し、legacy input の Plus ID に対する `extensionURLs` を除去して自動 URL 実行を防ぎます。ID 自体は GUI の登録 hook 用に残します。保存時は Manifest・元の Plus URL metadata・embedded bytes・未知の ZIP entry・未知の top-level metadata を復元します。`restoreArchive` は GUI の `toJSON` hook が `project.json` を復元済みであることを前提とします。

`prepare(input, {shareArchive: true})` は、対応する SB3 で `originalArchive` と `vmArchive` も返します。各ビューの `project` はその読み込み内で読み取り専用として扱い、独立した ZIP が必要な場合は `openZip()` を呼びます。VM 側で互換処理を行う場合は `parserText` を既存のパーサーに渡します。ビューが返らない場合は従来の入力経路を使います。大きい DEFLATE 項目はブラウザー標準 API で展開でき、展開後のサイズと CRC は同じ条件で検証します。

`assignProjectURI(context, uri, {replace})` は、Manifest が `uri` を持つ新しい context を返し、
以後の restore に使います。Manifest に住所の無い作品は、これで最初の保存のときに住所を得ます。
ホストが返された context を保てば、その後の保存でも同じ住所が入ります。住所は `prepare*` の
`uri` と同じ規則で検証し（HTTPS で、資格情報もフラグメントも無いこと。違えば
`INVALID_PROJECT_URI`）、正規化した形で記録します。**作品が既に持っている住所は、
`replace: true` と言わない限り置き換えません**。違う住所は `PROJECT_URI_CONFLICT` で拒否し、
同じ住所なら context をそのまま返します。渡した context は変わらず有効で、`null` の context
（Manifest が無い）は住所を載せる先が無いので拒否します。

```js
let saved = prepared.context;
// 保存のとき、prepared.manifest が uri を持たない場合だけ:
if (saved && !prepared.manifest.uri) saved = io.assignProjectURI(saved, defaultProjectURI(location.origin, createProjectUUID()));
io.restoreJSON(json, saved);
```

未対応形式は ZIP64、multidisk、暗号化、STORE/DEFLATE 以外、UTF-8 以外の非 ASCII entry 名、Unicode path extra field です。既定上限は archive と全展開量64 MiB、1 entry16 MiB、project.json 32 MiB、4096 entry、圧縮比1000です。上限はホスト起動設定で変更できます。Manifest のない ZIP もこの安全検査を受け、通過後は元 input をそのまま返します。このため、従来 VM が許していた未対応 ZIP もフラグ有効時には拒否されます。フラグ OFF では codec 自体を呼びません。

## 追加のホスト向けAPI

- `isAuthorizedCode(value)` はコアが発行し現在登録中の認可証跡だけを識別します。コピー・作品データによる偽造を拒否し、transaction終了時に失効します。
- `./session-trust` の `createSessionTrustProvider` はid/digest/source/version/publisher/capabilities/dependenciesへ束縛した承認を保持します。明示された外部ホストのURL/execution方針をUI前に毎回適用し、判定できないEmbedded要求は拒否します。
- `./memory-cache` の `createMemoryContentCache` はコピー・容量（既定32 MiB、既定最大サイズの拡張2件分）・TTL・LRUを提供し、コアはヒット時にも内容を再検証します。
- `withFetchRetry(port, options)` は任意の fetch ポートを上記の有限回の再試行で包み、`isTransientFetchFailure(error)` はその分類器、`isWorthAskingAgain(error)` は失敗した操作を受け取ったホストにやり直しを勧めるべきかを答える判定、`DEFAULT_FETCH_RETRY` は既定値（再試行2回、400 ms から倍々で上限2秒、合計5秒）です。
- `./webpack4` はGUI/Packager用の同一コアをwebpack 4でビルドするための構成補助です。
- `./scratch-vm` は、Loader を scratch-vm に載せます。VM の内部に意図して触れるので、VM をバンドルする側が導入し、VM 自身のモジュールのインスタンスを渡します。
  - `createVMExtensionRegistrar(vm, {vmModules})` は登録のポートです。`vmModules` は、VM 自身の `ScratchCommon`・`createTranslate`・`staticFetch`・central `dispatch` です。ほかから解決した複製は、VM のシングルトンになりません。
  - `installExtensionLoader(host, loader)` は、VM の作品の読み込みと保存の前に Loader を置きます。VM が拡張機能を読む前に作品の Manifest を検証し、保存をまたいで保ちます。`editProjectURI(vm)` は、開いている作品のアドレスを編集します。
  - `createExtensionAuthoringController(vm, {zip, ports, ...})` は、作品の拡張機能の追加・設定・削除を VM と直列に行い、変更が失敗したときは元の作品に戻します。`setExtensionAuthoringHost` と `getExtensionAuthoringHost` で、これを使う画面に渡します。
  - `controller.holdExtensionUpdates()` はテスト等の読取り開始前に取得し、結果の確定後に `release()` します。最後の保留が解放されるまで開発buildの適用を順番待ちにし、作品切替・破棄時は `signal` で読取りの中止を知らせ、待機中の更新を拒否します。手動の追加・設定は保留中 `PROJECT_BUSY` になります。[契約・結線順・受け入れ基準](docs/test-run-update-hold.ja.md)を参照してください。製品側のテスト実行への接続は別工程です。
  - `createProjectAddresser(origin)` は、HTTPS の origin のもとで新しい作品の既定のアドレスを作ります。`withProjectSerialization` は、直列化をプレビューとして印付けます。プレビューにはアドレスを付けません。
  - `./scratch-vm/runtime` は、作品を再生するだけの host に要るもの（registrar・`installExtensionLoader`・`editProjectURI`・直列化の印）だけを出します。配布用の単一 HTML は、これを使うことで authoring とアドレス付けを含みません。

実GUI、実Packager 3.14.0の生成HTML、Desktop 1.17.0の互換性はEditor側のE2Eが担当します。標準Desktopや標準WebへLoaderを無断インストールしません。標準Desktopの保存は独自Manifest/ZIPエントリを破棄することを実測しているため、保持対応エディターで保存してください。

## JSファイル・URLからの作品追加API

`./project-authoring` の `prepareExtensionAddition` は、[Editor Issue #11](https://github.com/kubohiroya/turbowarp-plus-editor/issues/11) の専用UI（カスタム拡張画面）のために作りました。TurboWarp-Plus-Editor は2026-11-01にこの画面をやめ、拡張の入口を TurboWarp Plus の一覧（下の `./project-catalog`）だけにしたため、今は Editor から使っていません。UIはIDとファイルまたはURLを渡すだけで、Manifest編集・URLポリシー・SHA-256計算はこのコアが担当します。

```js
import JSZip from '@turbowarp/jszip';
import {prepareExtensionAddition} from '@kubohiroya/turbowarp-extension-loader/project-authoring';

const candidate = await prepareExtensionAddition(currentSB3, {
    id: 'myextension',
    source: {type: 'embedded'},
    bytes: selectedFile
}, {fetcher, trustProvider, cache, diagnostics}, {zip: JSZip, signal});
// For a Remote extension, use {id, source: {type: 'remote', url: httpsURL}}.
// Apply candidate.projectBytes only after the host checks that the project is still current.
```

- JSファイルはEmbedded、HTTPS URLはRemoteとして追加します。Embeddedの既定パスは `extensions/<id>.js` です。RemoteはURLから実際に取得し、呼出側が渡したバイト列による代用を拒否します。
- IDは拡張作者の `getInfo().id` に合わせて入力します。取り込み時にJSを評価してIDを抽出しません。実行時のregistrarが最終的なID一致を検査します。
- 空・過大・非UTF-8のJS、予約済みID、既存ID、既存ZIPエントリへの上書きを拒否します。HTTPS・最終URL・リダイレクトは既存Loaderと同じ検証を適用します。
- SHA-256は取得したexact bytesから自動計算します。Remoteでは、その取得結果をスナップショットとして候補検証に使います。作品保存後の再取得時にも固定ハッシュを照合するため、サーバー側の差替えを自動で信頼しません。
- 候補作品の全拡張を既存Loaderで検証し、ホストの明示的承認を確認してから `{projectBytes, spec, manifest}` を返します。このAPIはJSを実行せず、元の作品・入力バイト列・実VMを変更しません。承認済みのセッションtrustProviderを実VMへの適用時にも共有すると、同じ内容・取得元への重複確認を避けられます。
- 標準拡張、通常のcustom URL、既存Plus Manifest、埋め込みコード、画像等のZIPエントリ、未知metadata、配布lockを保持します。生成候補は通常ロードと同じZIP制限で再検査します。
- VM適用はホストが所有します。プロジェクト切替・キャンセル・登録失敗の扱いと元作品の復元を実装し、UIを閉じた後や別作品に古い結果を適用しないでください。
- 返却したSB3は通常保存と `prepareOfflinePackage` にそのまま渡せます。Remoteの同梱・外部依存の宣言・受取人の承認境界は従来のPackager APIを再利用します。起動時フラグは引き続き既定OFFです。

## 一覧からの一括設定API

`./project-catalog` の `prepareCatalogExtensionChanges(currentSB3, requests, ports, options)` は、カタログの選択をまとめてSB3候補へ反映します。requestは `{id, url, distribution: 'remote-non-cacheable' | 'remote-cacheable' | 'embedded-file' | 'embedded-data', execution: 'sandboxed' | 'unsandboxed', dependencies?, version?}` です。JS取得・SHA-256計算・依存順・全件検証・ホスト承認を共通Loaderで行い、全件承認後に `{projectBytes, manifest}` を返します。実VMには触りません。

既存Plus拡張の配布方式・実行モードを変える場合は、検証済みコードとSHA-256・発行者・バージョン・lockを保持します。Remote出力先が現在のコードを返さない場合、更新として勝手に追従せず拒否します。`readProjectAuthoringState(input, options)` は検証済みManifestを返し、UIの状態復元に使えます。これらの作品情報は実行許可ではありません。

Manifestの実行要求は `sandboxed` と `unsandboxed` の両方を扱います。ホストは要求された実行モードを守るregistrarを注入してください。ローカルで検証したEditor/Packager統合ではVM所有の隔離iframeまたは承認済みホスト実行へ分岐し、サンドボックスありをサンドボックスなしへ昇格しません。認可キーは実行モードも含み、外部host policyと一致しない要求は拒否します。`prepareExtensionAddition` でも任意の `execution` を渡せ、省略時だけ従来の `unsandboxed` です。

複数パッケージの候補適用、実行中拡張の所有権移行、登録失敗時の元SB3復元はGUI/VMの責務です。既存legacy拡張の移行は、VMが一時detach/commit/rollbackの所有境界を提供する場合に限ります。元サービスのdispose後に復旧できない場合も、元SB3を回復用に保持してください。

## 公開範囲

Loaderコアと型・ドキュメントは、このGitHubリポジトリと npm パッケージ `@kubohiroya/turbowarp-extension-loader` から提供します。ホストは exact version を固定して依存してください。0.x の間は minor でも契約が変わりえます。Editor・GUI・VM・Packagerの統合実装は別のリポジトリで管理され、このコアの公開によってそれらが更新・配信されることはありません。導入時はホスト側の互換性検証と、起動時固定・既定OFFのフラグが必要です。

タグ `v<version>` を push すると、`release.yml` が検証・pack・GitHub Releaseへの添付・npmへの公開（Trusted Publisher、provenance付き）を行い、`latest` と `next` をその版に向けます。初回の版だけは、npm にパッケージがまだないため Trusted Publisher を設定できません。手作業で公開してから、npmjs.com で `release.yml` を Trusted Publisher に設定します。

npm への公開は、検証済みコードをホストへ配布する手段にすぎません。パッケージの入手自体が拡張コードの実行認可を与えることはなく、認可はホストの `trustProvider` が毎回判断します。

`test/editor-project-size-gate.test.ts` は Editor #741 の作品サイズ計測・圧縮率による拒否・読み込みごとの同意の2件を引き継ぎます。既存の `npm test` と CI が GUI checkout・VM なしで実行します。この移管と workbench の確認画面の移管がともに CI 成功・マージするまでは、Editor の元テストを保持します。テストの型検査用の型専用記法を加える以外は、検証本体と fixture データを維持します。元の GPL-3.0-or-later は `test/LICENSE.GPL-3.0` とともに保持し、テストとそのライセンスは npm 配布対象外です。ライブラリ本体は MPL-2.0 のままです。切り戻しは追加テスト・テスト用ライセンス・文書を revert し、Editor で削除済みなら元テストを先に復元します。

`test/scratch-vm/editor-project-uri.test.ts` は Editor #741 の URI 付与5件を引き継ぎます。HTTPS だけでの生成、UUID を含むパス、既存 URI の保持、空のカタログ変更を、ビルド済みの authoring controller の公開 API と EventEmitter による VM の代役で確認します。GUI checkout と実 VM は不要で、検証本体と fixture は変更しません。既存の `npm test` と CI から実行します。Editor には実 VM と URI・開く際のレビューをつなぐ1件を残し、上流 CI 成功とマージまでは元テストも保持します。元の GPL-3.0-or-later と `test/LICENSE.GPL-3.0` を保持し、テストは npm 配布対象外です。切り戻しは追加テストと文書を revert し、Editor で削除済みなら元テストを先に復元します。

`test/scratch-vm/editor-save-address.test.ts` は Editor #741 の保存時 URI 付与5件を引き継ぎます。初回保存での付与と再利用、ZIP/ファイル保存と sprite 書き出しの区別、既存 URI の保持、manifest/付与ポートがない場合、再読込での状態リセットを、公開 `createProjectIO`・`installExtensionLoader` と VM の代役で検証します。検証本体・fixture と元の GPL-3.0-or-later（`test/LICENSE.GPL-3.0`）を保持し、GUI checkout と実 VM は不要です。既存の `npm test` と CI が実行し、テストは npm 配布対象外です。Editor には実 VM・HTTPS・キャッシュ・単一 HTML の接続確認5件を保持し、上流の CI 成功とマージ後に重複を除去します。切り戻しは Editor の元テストを先に復元してから、追加テストと文書を revert します。

`test/scratch-vm/editor-retry-classification.test.ts` は Editor #741 の再試行判定を引き継ぎます。1件のテストで成功時と9種類の失敗（offline・timeout・404・503・429・redirect・拒否・cancel・登録 ID 不一致）を実際の VM と公開 host/authoring API で検証します。検証本体と SB3 fixture は保持し、生成先を `createScratchVMExtensionHost` と `createExtensionAuthoringController` へ接続します。UI と review のポートだけを注入し、製品の Editor モジュールは読みません。VM は既存のテスト固定 `e623546` を使い、Storage `2.0.0` をテスト専用依存として追加します。Editor には現在の固定 VM で authoring と再試行通知を接続する既存テストを残します。既存の `npm test` と CI が実行します。移管テストは元の GPL-3.0-or-later（`test/LICENSE.GPL-3.0`）を保持し、npm 配布対象外です。切り戻しは Editor の元テストを復元してから、追加テスト・devDependency・lockfile・文書を revert します。

`test/scratch-vm/editor-babel-rollback.test.ts` は Editor #741 の native/webpack4 変換後の rollback 検証6件を引き継ぎます。登録拒否後の再利用、cleanup 失敗時の原因保持と復旧要求、実 VM の sandboxed/unsandboxed 登録失敗からの再試行を検証します。検証本体・fixture・変換設定（IE11、modules:false）は維持し、Babel と VM の解決先だけを GUI checkout からテスト用依存へ変更します。Babel core `7.29.7` と preset-env `7.14.8` は Editor `9c4d28d` の固定 GUI lockfile と同じ版です。VM は移管先の既存固定を利用し、公開 core と registrar は同じ built entry から解決して認可の単一インスタンスを維持します。既存の `npm test` と CI が GUI checkout なしで実行します。元の GPL-3.0-or-later（`test/LICENSE.GPL-3.0`）を保持し、テストは npm 配布対象外です。Editor の実 VM/authoring 接続確認は保持し、上流 CI 成功とマージ後に重複を削除します。切り戻しは Editor の元テストを復元してから、追加テスト・Babel devDependencies・lockfile・文書を revert します。

## ライセンス

MPL-2.0。全文は [LICENSE](LICENSE) を参照してください。

## Editor の実装との責務分担

Editor 独自実装の移管元とライセンス確認は [EDITOR-MIGRATION.md](EDITOR-MIGRATION.md) に記録しています。
追加した公開 API は GUI モジュールを import せず、ホストから必要な値・データ・コールバックを受け取ります。

`./scratch-vm/extension-host` は UI とレビューの接続を受け取り、承認状態・信頼・VM ホストのライフサイクルを所有します。
`./scratch-vm/project-size-gate` は通常上限と許可後の上限の間にある作品を判定し、呼び出しごとに同意を確認します。上限値と確認 UI はホストが渡します。


`./scratch-vm/project-size-gate` の `gateProjectSize(io, {standard, ceiling, confirm})` は、project IO の前に確認を置きます。`standard` の上限内の作品は確認なしで開きます。`standard` を超え `ceiling` 以内の作品は、展開せずに大きさを測り（ZIP は central directory、JSON は長さ）、開くたびに `confirm({bytes, limit}, signal)` で確認します。`ceiling` も超える作品（圧縮率超過を含む）は `prepare` に任せ、そこで拒否されます。測る部分だけは `measureOversizedProject` です。

`./scratch-vm/catalog-settings` の `readPlusCatalogSettings(vm, entries)` は、作品がすでに名指ししているカタログの項目ごとに、確認画面の初期値 `{execution, loading}` を `{decisions}` で返します（実行方法は VM から、読み込み方は作品の Manifest から読みます）。`applyPlusCatalogSettings(vm, {entries, decisions}, {signal})` は、依存順の選択を 1 回のホスト transaction で適用します。実行方法（`MISSING_EXECUTION`）や読み込み形式（`MISSING_LOADING`）が欠けていれば既定値で補わず拒否し、VM に Loader が入っていなければ `LOADER_DISABLED` を投げます。

`./scratch-vm/catalog-load` の default export は、確認済みで依存が先に並んだカタログの項目を、信頼を保存せずに VM 経由で読み込みます：`(vm, entries, choices, {beginReview, canLoad})` は、利用可能になった ID を返します。`choices` は項目の URL から `deny`・`sandboxed`・`unsandboxed` への対応で、欠けていればエラーです。拒否された、または許可されなかった拡張機能に依存するものは読み込まれません。

`./catalog-trust` の `createTrustedCatalog({readCatalog, parseCatalog, timeoutMs})` はカタログをキャッシュし（読み込みの既定のタイムアウトは 15 秒）、`isTrustedURL(url)`・`isTrustedURLDigest(url, digest)`・`isTrustedCode(code)`（カタログに載った URL と、載っていればその SHA-256）に答えます。`ready()` は最初の読み込みを待ち、`listedDigests` はカタログが載せるダイジェストの生きた集合で、IndexedDB キャッシュの `sharedDigests` に渡せます。読み込みに失敗した間は何も信頼せず、次の確認でもう一度読みます。`listTrustedDigests(catalog, manifest)` は、Manifest の拡張機能のうちカタログに載るもののダイジェストを返します。

`./packager-page` の `mountPackagerPage(options)` は単一HTML出力ページ（ファイル入力・生成・ダウンロードリンク・承認と処理中の状態）を載せます。`./packager-handoff` の `createProjectPackager(options)`（`enabled` でなければ `null`）は、Editor が Packager ボタンのために開いたウィンドウを引き継ぎ、直列化した作品を同一の origin とウィンドウにだけ一度渡し、このパッケージの作品でなければ元の Packager へ回します。`connectProjectPackager(packager, getVM, getTitle)` はそれを実行中の VM と作品の題名につなぎます。

### HTML出力とカタログ信頼（0.16.3）

`./packager-page・./packager-handoff・./catalog-trust` が画面のDOM/CSS/文言、入力・生成・ダウンロードURL、同一origin/sourceの一回限り転送、カタログのキャッシュとダイジェスト照合を担当します。配布元の値とnativeコールバックを渡して使用します。由来・依存順・切り戻しは [移管記録](EDITOR-MIGRATION.md) を参照してください。

ホストが VM に組み込む拡張機能は、`builtinExtensions` に ID を渡します（0.19.0）。Plus Manifest がない作品でも、渡した ID の拡張機能を使い、独自の拡張機能の URL を持たなければ、標準の Packager ではなく単一HTML出力ページに渡します。ページは作品の SB3 をそのまま HTML に入れます。組み込みの拡張機能は、ホストの実行時バンドルが作品の読み込み前に登録します。判定は `./packager` の `usesBuiltinExtensions`、出力の準備は `prepareBuiltinPackage` です。
