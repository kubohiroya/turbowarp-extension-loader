# Changelog

## 0.23.1

- スプライトを単体で書き出すとき、別の拡張のブロックから参照するローカル定義を保持します。対象は書き出す原本の保存データのうち、作品のマニフェストに登録されていて読み込み済みの拡張に限ります（#105、kubohiroya/turbowarp-plus-packages#450）。
- 0.23.0 に戻す場合は元の SB3 を保管し、ローカル定義を持つスプライトを単体で移植しないでください。すでに失われた定義は元の作品から再度書き出してください。

## 0.23.0

- 保存設定がない旧作品で、ブロックを置かずに参照している拡張の定義を SB3 に保持します（#103）。明示した保存設定は引き続き尊重します。
- 同じ VM に読み込んだ拡張を ID から取得する `getExtensionServicePort().getById(id)` を追加します。Data Observer で Structured Data の操作を観察するときに利用します（kubohiroya/turbowarp-plus-packages#431）。
- 切り戻し時は元の SB3 を保管して 0.22.0 に固定します。保存設定のない作品を旧版で上書きしないでください。

## 0.22.0

- 書き出しページで、Webサーバーに置く zip を選べます（#97 の第3段階）。初めの値は、これまでと同じ1つのHTMLです。
- 通信を許可する接続先を、作者が1つずつ指定できます。指定しなければ、これまでどおり外部とは通信できません。開く人にも接続先を示して確認し、許可しなければ通信を禁止したまま始めます。指定した接続先からも、スクリプトは読み込めません。
- `./packager` に `packagePlusZIP` と `parseNetworkAddresses` を、`packagePlusHTML` に任意の `network` を加えます。`PackagerSettings` に `network` が加わります。
- Windows・macOS・Linux のアプリ出力には対応しません。
- `installHostServices` の任意の `indexedTargetMembership` で、`startScript` が実行個体の所属を配列位置から確かめるようにできます（#101）。初めは無効で、これまでと同じ動作です。
- 切り戻す場合は `@kubohiroya/turbowarp-extension-loader@0.21.0` に固定します。

## 0.21.0

- 単一HTML出力のページで、動作と見た目を選べます（#97 の第2段階）。
  - 動作: ステージの大きさ、フレームレート、ターボモード、動きの補間、高品質ペン、クローンの上限、ステージ外への移動、その他の制限。
  - 見た目: 緑の旗・停止・一時停止・全画面のボタン、すぐに始めるか、読み込み画面のバー・文字・画像、背景・文字・強調の色、アイコン。
- 動作の設定は、エディターの現在の値から始まります。これまでは、作品に保存していない値は標準に戻っていました。設定はHTMLだけに入れ、作品には書き込みません。ファイルを選んだ場合は、既存の作品が持つ設定から始めます。
- 作品が「ステージ」の設定を持つ場合、ステージの大きさはその設定に従います。
- 設定を変えると、前に生成したHTMLの保存リンクを消します。
- `./packager` に `applyPackagerSettings`、`defaultPackagerSettings`、`initialRuntimeSettings`、`editorRuntimeSettings` を、`packagePlusHTML` に任意の `runtime` を加えます。何も選ばない場合の見た目は変わりません。
- 切り戻す場合は `@kubohiroya/turbowarp-extension-loader@0.20.0` に固定します。

## 0.20.0

- 単一HTML出力で、カスタム拡張（`extensionURLs`）を、同梱の拡張や Plus Manifest の拡張と併用した作品を出力できます。生成時にカスタム拡張のコードを取得し、SHA-256 を固定して HTML に入れます。承認は、生成時と HTML を開いたときの両方で求めます（#97）。
- エディターから渡した作品では、カスタム拡張をエディターと同じ実行方法（サンドボックスの有無）で動かします。SB3 には実行方法が記録されないため、ファイルを選んだ場合は、標準の Packager と同じサンドボックスなしとして承認を求めます。
- 取得や同梱ができないカスタム拡張は、拡張の名前と URL を示して生成を止めます。
- `./packager` に `pinCustomExtensions` と `customExtensions` を加えます。`packagerPageMessages` の `builtinConflict` をなくし、`customUnavailable` を加えます。
- カスタム拡張だけの作品は、これまでどおり標準の Packager に渡します。
- 切り戻す場合は `@kubohiroya/turbowarp-extension-loader@0.19.22` に固定します。

## 0.19.22

- エディター同梱の拡張のブロックとカスタム拡張を併用した作品を、標準の Packager に渡さないようにします。標準の Packager で出力した HTML は「Unknown extension」で起動しませんでした。Plus の出力ページが、原因の拡張と直し方を示します（#95）。同梱の拡張が、ステージの設定のために一覧に載っているだけの作品は起動するので、これまでどおり標準の Packager に渡します。
- `./packager` に `findBuiltinConflict` を加えます。ほかの作品の渡し先と、`builtinExtensions` を渡さない場合の動作は変わりません。
- 切り戻す場合は `@kubohiroya/turbowarp-extension-loader@0.19.21` に固定します。

## 0.19.21

- 同じ作品へのカタログ追加では、既存の拡張の版、配布物、権限、依存先が一致するときに登録を再利用します。同じ VM で重なった読み込みは、先行する処理が終わってから不足分だけ追加します。
- 切り戻す場合は `@kubohiroya/turbowarp-extension-loader@0.19.20` に固定します。

## 0.19.20

- 作品ごとの `includeUnusedExtensions` に応じて、パレットに追加しただけの機能拡張の保存と復元を切り替えられます。オフでも配置済みのブロック、表示中のモニター、保存データに必要な拡張と依存先を残します。未指定なら従来どおりです。
- 切り戻す場合は `@kubohiroya/turbowarp-extension-loader@0.19.19` に固定します。

## 0.19.19

- 作品を開き直すと「The editor ID or an opcode is already registered.」で失敗する不具合を直す。開き直すたびに拡張は作り直されるが、前の拡張も runtime の合図を受け取り続け、ブロックの編集画面をもう一度登録していた。登録器は、拡張が `Scratch.gui.blockEditors` に登録したものを、その拡張と一緒に終わらせる。その後の登録は何もしない。
- 拡張の側の変更は要らない。公開済みの版でも直る。公開 API は変わらない。切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.18` に固定する。

## 0.19.18

- `createTrustedCatalog` に `publishedURL({id, sha256})` を加える。作品が埋め込んでいるコードと同じバイト列が、公式パッケージのどの版として公開されたかをアドレスで返す。確認画面が、埋め込まれた古い版の版番号と公開元を示すために使う。許可の判断には使わない。判断はこれまでどおり `isTrustedCode` が行う。
- ほかの公開 API と動作は変わらない。切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.17` に固定する。

## 0.19.17

- `applyPlusCatalogSettings` が、作品にすでにある拡張を、作品に記録された版とアドレスのまま保つ。カタログに新しい版が載った後は、別の拡張を追加するだけで、古い版のコードを新しい版のアドレスと照合し、`DIGEST_MISMATCH` で失敗していた。実行方法と読み込み方が変わらない拡張は、変更の対象に含めない。読み込み方だけを変えるときも、版は変わらない。
- `prepareCatalogExtensionChanges` で、作品の中に `data:` アドレスとして書かれた拡張を選択に含めないと失敗していたのを直す。コードはそのまま残る。
- 作品にない拡張の追加と、`replace` による入れ替えは、これまでどおりカタログの版を使う。公開 API は変わらない。切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.16` に固定する。

## 0.19.16

- `readPlusCatalogSettings` の `decisions` に、作品に記録された提供元のアドレス `url` を加える。1つの版が同じ拡張を複数のビルドで配るとき、追加の画面は、作品が使っているビルドから始められる。これまでは、別の拡張を追加するだけで、カタログの既定のビルドに置き換わっていた。記録がなければ `url` は省く。
- `applyPlusCatalogSettings` の `ReviewDecision` と、`prepareCatalogExtensionChanges` の依頼に、`replace` を加える。作品がすでに持つ拡張を、同じ拡張の別のビルドに入れ替える。入れ替えるコードは、新しく追加する拡張と同じように、ホストに確認する。指定しなければ、これまでどおり作品のコードを保ち、中身の違うアドレスは `DIGEST_MISMATCH` で断る。
- ほかの公開 API と動作は変わらない。切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.15` に固定する。

## 0.19.15

- 中にスクリプトを入れられる値ブロックを置いたスクリプトを、コンパイルできるようにする。これまでは、中のスクリプトを値の入力として読もうとして失敗し、結果は正しくても、エディターに「IR: Unknown input」と表示していた。`installHostServices(vm)` が、VM の `getHostParts()` の `ScriptTreeGenerator` を使って直す。これを返さない VM の動作は変わらない。
- 公開 API は変わらない。切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.14` に固定する。

## 0.19.14

- 拡張を隔離する iframe の後片付けと、メッセージの送信元の確認を、VM の外から行う。VM の iframe の実装に `terminate()` や送信元の確認を足した scratch-vm は、必要なくなる。それらを持つ VM でも動く。
- `installHostServices(vm)` は、拡張の iframe を名乗り、実際にはその iframe から来ていない `message` を、VM に届く前に止める。拡張を読み込む前に呼ぶ。`vmIframeId` を持たないメッセージには何もしない。
- 公開 API は変わらない。切り戻しは、iframe を片付けられる scratch-vm と組み合わせて `@kubohiroya/turbowarp-extension-loader@0.19.13` に固定する。

## 0.19.13

- 作品が変わっていないときの `restoreJSON` は、作品全体をもう一度解析せず、前回の結果を返す。台本の表示を切り替えると、変更がないことを確かめるために同じ作品が十数回続けて書き出される。約3 MBの作品では、そのたびに同じ JSON を解析し直していた。文字列が1文字でも違えば従来どおり解析する。16,000,000 文字を超える作品の結果は、メモリに残さない。出力と公開 API は変わらない。
- 切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.12` に固定する。

## 0.19.12

- 開発中の拡張の、失敗した行と桁を、VM の変更なしに調べるようにする。開発中だけ、拡張のコードより先に小さなスクリプトを枠の中で動かし、呼び出しが失敗したときのスタックを受け取る。これまでは、スタックを返すように変えた scratch-vm が必要だった。変更の有無にかかわらず、どちらの VM でも動く。
- 開発中の拡張のコードは `eval` で動く。いちばん外側の `const`、`let`、`class` は、枠の中のほかのスクリプトからは見えない。開発中でない拡張の動作と、公開 API は変わらない。
- 切り戻しは、スタックを返す scratch-vm と組み合わせて `@kubohiroya/turbowarp-extension-loader@0.19.11` に固定する。

## 0.19.11

- `installHostServices(vm)` が、VM の `getHostParts()` の `Thread`、`Sequencer`、`Timer` を使わないようにする。それぞれの実行中のものから、その runtime 自身のクラスを得る。これらを返す VM でも返さない VM でも動く。公開 API と動作は変わらない。
- 切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.10` に固定する。

## 0.19.10

- `createTrustedCatalog` は、カタログの取得に失敗したとき、400 ms 待って1回だけ取り直す。これまでは通信が一度途切れただけでカタログを空とみなし、公式の拡張にも確認画面を出していた。取り直しは既存の制限時間（既定15秒）に含まれる。取り直しにも失敗した場合と、カタログの内容が不正な場合は、従来どおり何も信頼せず、次の判定で読み直す。
- 切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.9` に固定する。

## 0.19.9

- `./scratch-vm/runtime` に `installHostServices(vm)` を追加する。VM の `getHostParts()` が返す部品から、拡張のサービス（`extensionManager.getExtensionServicePort`）とスレッドの実行（`runtime.getThreadExecutionPort`）を組み立てて VM に取り付ける。これまで scratch-vm のフォークにあった実装で、呼び出し側の API は変わらない。サービスを自分で持つ VM と、`getHostParts()` のない VM には何もしない。
- 切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.8` に固定する。

## 0.19.8

- `./shared-project-archive` に `createSharedProjectParser(parse, validate)` を追加する。検証済みの読み込みを使い回す解析関数を作り、VM が作品をもう一度展開・解析しないようにする。スプライトと、共有した読み込みがない入力は、渡された VM の解析関数がそのまま扱う。TurboWarp Plus Editor がビルド時の書き換えで行っていた処理の置き換え。既存の公開 API は変わらない。
- 切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.7` に固定する。

## 0.19.7

- `createTrustedCatalog` に `isRevokedURL(url)` を追加する。通常のカスタム拡張の URL が、取り下げられた公式の版を指すかを答える。`isTrustedURL` は「取り下げ」と「公式ではない」をどちらも `false` で返すため、確認画面が両者を区別できなかった。取り下げが 0 件なら通信しない。既存の判定は変わらない。
- 切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.6` に固定する。

## 0.19.6

- TurboWarp Plus 共通の規則「公式の拡張で、その版が取り下げられていなければ、確認画面を出さない」に判定をそろえる。公式とは、カタログが拡張 ID の配布元として挙げる npm パッケージで公開されたものを指す。次の場合にも確認なしで開く。
  - カタログの導入対象から一時的に外れている公式拡張（カタログの `official` に ID とパッケージがあるもの）
  - ファイルの置き場所が変わる前の版。現行カタログにないファイルは、先頭のコメントの `// ID:` が一致する場合に限る
  - プレリリース版
  - 通常のカスタム拡張として、版を固定した公式 URL で参照する作品（`isTrustedURL`）
  - `unsandboxed` が `not-needed` の拡張をサンドボックスなしで使う作品
- 現行版を取り下げても、取り下げていない他の版は引き続き許可する。取り下げた版、内容の異なるコード、公式以外のパッケージは自動許可しない。
- 切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.5` に固定する。

## 0.19.5

- 埋め込まれた公式拡張の版を探すとき、本体と派生ビルドを1回でまとめて調べる。派生ビルドを埋め込んだ作品で、全版のファイル一覧を読んでから探し直していた待ち時間をなくす。許可の条件は変わらない。切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.4` に固定する。

## 0.19.4

- 公式拡張の過去の版を埋め込んだ作品を、失効していなければ確認なしで開く。これまでは現行カタログの版と一致する埋め込みだけを自動許可していたため、拡張の新版を公開すると既存の作品に確認画面が出ていた。jsDelivr の版別ファイル一覧から候補の版を探し、その URL のバイト列と照合する。一致しない場合や取得できない場合は従来どおり確認する。
- 過去の版をサンドボックスなしで自動許可する条件を、カタログの `unsandboxed` が `required` の場合から `not-needed` 以外の場合に変更する。URL で固定した版にも適用する。
- `releases` を渡さないホストの動作は変わらない。切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.3` に固定する。

## 0.19.3

- ホストが公式 npm スコープを指定すると、作品に固定した版の配布物を拡張 ID・配布パス・実行権限・SHA-256 で照合する。現行カタログの版が変わっても旧版の内容を検証できる。失効したコードは拒否する。
- 一括確認、VM、単一 HTML の生成で同じ判定を使用する。設定を省略したホストでは従来のカタログ照合を維持する。切り戻す場合はホストの結線と配信設定を戻し、0.19.2 に固定する。

## 0.19.2

- Node.js 22.18.0 以降で使えるようにした（`engines.node` を `^22.18.0 || >=24` に広げ、CI に Node.js 22.18.0 のジョブを追加）。API と実行時の動作は変わらない。切り戻しは `@kubohiroya/turbowarp-extension-loader@0.19.1` に固定。

## 0.19.0

- 単一HTML出力に、ホストが VM に組み込む拡張機能だけを使う作品を通す。`./packager-page` の `mountPackagerPage` と `./packager-handoff` の `createProjectPackager` に `builtinExtensions` を追加した。Plus Manifest がなくても、渡した ID の拡張機能を使い、独自の拡張機能の URL を持たない作品は、単一HTML出力ページで SB3 をそのまま HTML にする。`./packager` に `usesBuiltinExtensions` と `prepareBuiltinPackage` を追加した。`builtinExtensions` を渡さないホストの動作は変わらない（turbowarp-plus-editor#987）。

## 0.18.4

- 単一HTML出力ページの見出しを「TurboWarp Plus Editor 単一HTML出力」に、作品名がないときの既定タイトルを「TurboWarp Plus」にする（旧表記 TurboWarp-Plus）。

## 0.18.3

- authoring controllerに `holdExtensionUpdates()` を追加。テスト等の読取り中は開発buildをsnapshot・承認・VM適用の前で保留し、最後の解放後に最新の未保存編集を含むsnapshotから直列に適用する。取消・作品切替・host破棄後の遅れた適用を防ぎ、session承認と通常のdigest信頼確認を維持する（[#61](https://github.com/kubohiroya/turbowarp-extension-loader/pull/61)）。
- 製品のTest実行寿命への接続は後続。API・制約・切り戻しは[更新保留契約](docs/test-run-update-hold.ja.md)を参照。

## Unreleased

- 機能拡張の更新後に元の作品を再読込できなくても、その間に別作品を開いていれば旧作品の復旧エラーを報告しない。復旧対象が同じ作品の場合は、更新直前の SB3 と復旧対象を確認する関数をエラーに保持する（turbowarp-plus-editor#901）。

- ソースビルドのreceiptと4成果物をschema 2で検証・保存する。通常作品はschema 1を維持し、旧readerはschema 2を明示して停止する。保存、作品アドレス変更、offline Packager、変更なしのcatalog操作で記録を保持する。詳細と切り戻しは[保存契約](docs/source-build-record.md)。

- `./indexeddb-cache` records what each project calls the bytes it claims, for a cache management
  screen (#902 of turbowarp-plus-editor). `put` takes an optional `label`, `describe` records labels
  on an existing claim, `listEntries` lists each stored copy once with every claim and label, and
  `releaseClaims` releases any set of claims across buckets in one transaction. Labels live in a
  separate `<databaseName>-labels` database: the content database stays at version 2, so an older
  Loader still opens it and no stored bytes are discarded. URLs are kept without credentials, query
  or fragment.

- `./packager` adds `configurePlusPackager` and `packagePlusHTML`, which write a project as one offline HTML with the actual TurboWarp Packager. They moved from the TurboWarp Plus Editor with their tests. The archive limits are now a required `archiveOptions` option; the Editor passed its own 64 MiB limits implicitly.
- `./shared-project-archive` lets a Loader build share its verified SB3 read with the host. It moved from the Editor with its test.

## 0.11.1

- The registrar accepts an extension that publishes itself at `runtime.ext_<id>` from its constructor (as Camera Source does). The check after evaluation treats that slot as a conflict only when it holds another object, and a failed registration removes it only while it still holds the extension being registered.

## 0.11.0

- `./scratch-vm/runtime` is the part of `./scratch-vm` a host that only plays projects needs: the registrar, the project lifecycle bridge and the preview serialization mark. A built single HTML imports it, so its bundle carries neither the authoring controller nor the default project address. `./scratch-vm` re-exports it, so both entries share one copy of each module and its state.

## 0.10.0

- `./scratch-vm` puts the Loader on a scratch-vm: the registration port (`createVMExtensionRegistrar`), the bridge in front of the VM's project loading and saving (`installExtensionLoader`, `editProjectURI`), the extension authoring controller (`createExtensionAuthoringController` and its host map), the default project address (`addressingOrigin`, `createProjectAddresser`) and the preview serialization mark (`withProjectSerialization`, `projectSerializationOptions`). They moved here from the TurboWarp Plus Editor unchanged in behavior, with their tests, which now run against the pinned scratch-vm in this repository.
- `createExtensionAuthoringController` takes `zip` as a required option. In the Editor it defaulted to the JSZip the Editor bundles; the Loader has no runtime dependency on JSZip, so the host passes the one it bundles.

## 0.9.0

- `ProjectIO.prepare(input, {shareArchive: true})` can expose verified archive views for the original project and the VM input. Hosts can reuse the parsed document and open independent ZIP readers for the current load.
- The shared preparation path can use `DecompressionStream('deflate-raw')` for large entries. The codec checks the expanded size and CRC and uses JSZip for unsupported streams and environments.

## 0.8.0

Released on 2026-11-03. Two additions a host needs to give a project an address at save time and to keep one cache across
projects. Both are additive: the string form of `appURI`, every existing method and every default
behave as before.

- `createIndexedDBContentCache({appURI})` also accepts `() => string | undefined`, read at each
  write like `sharedDigests`, so a host that keeps one cache while projects are reopened files each
  write under the project open at that moment. `undefined` files the write as shared, as a missing
  `appURI` always has. An `appURI` that is neither a string nor a function is now refused with
  `Invalid IndexedDB cache options` instead of being used as a bucket name.
- `ProjectIO.assignProjectURI(context, uri, {replace})` in `./project-codec` returns a new context
  whose Manifest carries `uri`, so a project whose Manifest has no address can be given one at its
  first save and keep it on later saves. The address is checked like the `uri` option of `prepare*`
  (`INVALID_PROJECT_URI`). An existing different address is refused with the new code
  `PROJECT_URI_CONFLICT` unless `replace: true`; the same address returns the context unchanged.

## 0.7.0

Released on 2026-11-03. A classifier a host needs before offering "try again" after a failed
operation, and the attempt total in retry reports. Both are additions: no error code, message or
default changes, so a host on 0.6.0 needs nothing but the version bump to keep working.

- `isWorthAskingAgain(error)` answers, for the rejection of a whole `load()`, `./project-catalog` or
  `./project-authoring` operation, whether asking again could answer differently — the question a
  host has before offering "try again". Unlike `isTransientFetchFailure`, which judges one transfer
  inside a fetch port, it says yes to the browser `TypeError` an operation wraps in `LOAD_FAILED`
  and to `TIMEOUT`, and no to `CANCELLED`, `ROLLBACK_FAILED`, any permanent refusal anywhere in an
  `AggregateError` or `cause` chain, and a bare `TypeError` that did not come out of a fetch port.
  The Loader now records which rejections a fetch port produced so it can tell them apart.
- `onRetry` also reports `attempts`, the most attempts the fetch can make in all, so a host can say
  "attempt 2 of 3" without knowing the retry settings.

## 0.3.1

Released on 2026-11-02. One fix, the one 0.3.0 said would follow here: `./project-catalog` no
longer leaves behind the archive copy a replaced Embedded or Cached entry kept. No exported API
and no default changes, so a host needs nothing but the version bump.

- `./project-catalog` releases the archive copy a replaced Embedded or Cached entry kept. Switching
  an extension to Remote left the old `extensions/…` file in the SB3 although no Manifest entry named
  it any more. A copy the new entry still uses (Cached ↔ Embedded) stays.

## 0.3.0

Released on 2026-11-02. A bounded retry for Remote fetching, so one transient failure no longer
ends a whole load. The only change is the retry below; the fix for the copy a replaced Embedded or
Cached entry keeps is **not** in this release, because that work is still open — it follows in
0.3.1. New exported API and a changed default make this a minor release: a host that wants the
previous single attempt passes `{retries: 0}`.

- The fetch port retries a transient Remote failure a bounded number of times instead of failing on
  the first one. `createFetchPort()` now wraps itself in the new `withFetchRetry(port, options)`, so
  a host on the default port needs no change; a host that injects its own port can wrap it the same
  way, and the core cannot impose the behaviour on it. Only a connection that could not be made and
  an HTTP 408, 425, 429 or 5xx are repeated — `isTransientFetchFailure(error)` is the exported
  classifier, and a `FETCH_FAILED` carries the HTTP status in its `cause`. `DEFAULT_FETCH_RETRY`
  allows 2 retries, 400 ms of backoff doubling to a 2 s cap, and a 5 s budget measured from the
  first attempt; the 30-second fetch and authorization deadline still covers the whole operation, so
  the worst-case wait does not grow. A backoff wait is interrupted by the `AbortSignal` rather than
  waited out, and `{retries: 0}` restores the previous single attempt.
- A load or a catalog preparation that finally fails now aborts its own `AbortSignal` before
  reporting, so port work the core has stopped waiting for does not keep running unobserved. Every
  entry is still verified and authorized before registration starts, and a failure still rolls the
  host transaction back.

## 0.2.1

Default size limits that fit real extensions. A bundled story runtime of about 7 MiB was rejected in
every Plus form (`INVALID_ARCHIVE` for embedded, `INVALID_BYTES` for remote and cached) although
the same project loaded from a Data URL, because the loader read at most 1 MiB per extension while
the project codec stored entries up to 16 MiB.

- The loader, `./project-catalog` and `./project-authoring` default to 16 MiB per extension and
  64 MiB in total, the codec's per-entry and expansion limits. All defaults now come from one module,
  so an entry the codec accepts is one the loader reads. Hosts can still lower them.
- `./project-codec` accepts a `project.json` of up to 32 MiB by default (it was 4 MiB), the value
  the TurboWarp Plus editor already passed; the same project's `project.json` is 6.8 MB once its
  runtime moves out to an archive entry, so a host using the defaults, such as the packager page,
  rejected it before any extension was read.
- `createMemoryContentCache` defaults to 32 MiB and the IndexedDB cache to a 16 MiB decompressed
  maximum, so a cache holds an extension of the largest default size.
- `migrateLegacyDataURL` accepts a Data URL long enough for a 16 MiB extension (it stopped at
  4,194,304 characters), and its base64 check is linear: the previous pattern overflowed the regex
  stack on a payload of a few MiB and reported `INVALID_ENCODING`.

## 0.2.0

A third source form for extensions whose bytes should be reachable both from a canonical published
location and offline.

- `source` accepts `{type: 'cached', url, path}` beside `embedded` and `remote`. It names both
  locations at once: `url` stays canonical and a verified copy is retained at `path` inside the
  project. Resolution reads the retained copy first and falls back to the URL, reporting a
  `retained-copy-unavailable` diagnostic when the entry is absent. The copy is not a weaker source —
  the Manifest pins the SHA-256, so it either is exactly the pinned code or the load fails with
  `DIGEST_MISMATCH`, which is why it may be read before the network. `url` follows the same HTTPS,
  redirect and final-URL policy as `remote`, `path` the same `extensions/*.js` policy as `embedded`,
  and the cache port still takes precedence over both locations.
- `./project-catalog` accepts `distribution: 'cached'`, and `./project-codec` and `./packager`
  require and write the retained entry for a cached source as they do for an embedded one.
- This keeps `schemaVersion: 1`. A Manifest that does not use `cached` stays loadable by 0.1.0; one
  that does needs 0.2.0 or newer, and older versions reject it with `INVALID_SOURCE` rather than
  loading it in a weaker form.

The rest of this release was already on `main` but not in 0.1.0: the `v0.1.0` tag was cut before
these merged, and a published npm version cannot be replaced, so the archive on npm still carries
the Japanese `README.md` and these reach the registry here.

- `README.md` is the English document and the Japanese one is `README.ja.md`, each linking to the
  other. Both state that hosts should pin an exact version, that a 0.x minor may change the
  contract, and that obtaining the package never authorizes extension code to execute — the host's
  `trustProvider` decides that every time.
- `files` also carries `README.ja.md` and `CHANGELOG.md`, and the package declares `keywords`,
  `author` and `publishConfig.registry`.
- The TypeScript layout now matches the other `@kubohiroya/turbowarp-*` packages: the tests are
  TypeScript too (`test/*.test.ts`, run on the Node.js type-stripping runtime), `tsconfig.json`
  typechecks without emitting while `tsconfig.build.json` emits, `test/tsconfig.json` covers the
  tests, and `npm run check` runs typecheck, tests and a pack dry run — which is what CI runs.
  `npm run build` is `tsc -p tsconfig.build.json`, and `@types/node` is a dev dependency.
- The core keeps the strictness it was written with. `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`, which some sibling packages enable, would need non-null assertions
  and option-spread rewrites inside verified loading paths, so they stay off.

## 0.1.0

First npm release of the GUI-independent extension loading core, published under MPL-2.0. The
package was previously `private: true` and `UNLICENSED`, consumable only as a pinned Git
dependency.

- Verified project extension loading: schema v1 Manifest validation in the `turboWarpPlus` field of
  `project.json`, Embedded / Remote resolution with a mandatory pinned SHA-256, UTF-8 validation,
  per-code and total size limits, dependency ordering, and transactional registration that rolls
  back on an ID mismatch or a registration failure.
- `./project-codec`: SB3 ZIP inspection and round-tripping that preserves the Manifest, the original
  Plus URL metadata, embedded bytes and unknown ZIP entries.
- `./project-authoring` and `./project-catalog`: adding one extension from a JS file or an HTTPS URL,
  and applying a catalog selection to an SB3 candidate in one pass, without executing any JS.
- `./packager`: Embedded / Remote conversion, Data URL migration with explicit approval, and offline
  SB3 preparation.
- `./session-trust`, `./memory-cache` and `./indexeddb-cache`: host ports for session approval bound
  to content and source, an in-memory content cache, and a cache-first persistent browser cache that
  stores gzip-compressed bytes with bounded decompression and LRU eviction.
- `./webpack4`: configuration helper for building the same core under webpack 4.
- The core is TypeScript; `npm run build` emits ES2022 ESM and `dist/*.d.ts` declarations.
- `release.yml` is the family's tag-triggered release: a pushed `v<version>` tag verifies, packs,
  attaches the archive to the GitHub Release, publishes through a trusted publisher with
  provenance, and points `latest` and `next` at the release. This first version is published by
  hand, because npm cannot be given a trusted publisher for a package that does not exist yet.
