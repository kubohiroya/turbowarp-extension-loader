# テスト実行中の開発更新を保留する契約

関連: [Editor #788](https://github.com/kubohiroya/turbowarp-plus-editor/issues/788)、
[Editor #774](https://github.com/kubohiroya/turbowarp-plus-editor/issues/774)、
[Editor #784](https://github.com/kubohiroya/turbowarp-plus-editor/issues/784)、
[Loader #42](https://github.com/kubohiroya/turbowarp-extension-loader/issues/42)。

所有先は既存の Loader。新規パッケージ・実行権限・依存の追加はない。
これは製品結線に先立つ追加APIであり、テスト中の製品live reloadを完成扱いにしない。

## API

`createExtensionAuthoringController` の `holdExtensionUpdates()` は同期的に
`ExtensionUpdateHold`（`./scratch-vm` から型をexport）を返す。

- `release()` は冪等。複数の読取りがある場合は最後の解放後に更新を再開する。
- `signal` は作品の外部読込で `PROJECT_CHANGED`、host破棄で `LOADER_DISPOSED` をreasonとしてabortする。
  通常の作品編集はabortせず、解放時にもabortしない。
- 既にauthoring操作が実行中、または開発更新が待機中なら取得は `PROJECT_BUSY`。
  後から来た読取りが更新を無期限に追い越さないようにする。破棄後は `LOADER_DISPOSED`。
- 保留中の `applyDevelopmentBuild()` は入力bytesとoptionsを受理時にコピーし、FIFOで待機する。
  snapshot・session承認・digest信頼確認・VM登録は再開後に行う。複数の更新は直列に適用し、
  先行する正常更新を後続のsnapshotに含める。先行更新の拒否は後続更新を妨げない。
  `previousSHA256` は再開時にも既存の検証を受ける。古いSHAを指す要求を新しい世代へ自動で付け替えない。
- 待機中のcallerのsignalは、その1件を直ちに `CANCELLED` として除去する。
  再開した要求は従来のauthoringの取消・復旧処理を使う。完了・取消・破棄後に待機listenerを残さない。
- 作品切替・破棄では待機中の全更新を拒否し、古い `release()` から別作品の更新を再開しない。
- 手動の `add()` / `configure()` / `apply()` は保留中 `PROJECT_BUSY`。
  `inspect()` と通常の編集は可能。Controllerを通らない任意のVM変更を封じるAPIではない。

再開時のsnapshotは最新の未保存編集を含む。待機時点のsnapshotを後から復元しない。
sessionの承認が得られても通常のdigest信頼確認は省略しない。
保留を取得しない既存hostの開発更新は従来どおりに動く。

## 後続の結線と依存順

1. Loader APIをレビュー・公開する。
2. Test所有パッケージが、作品・対象buildのsnapshotを採る**前**から、結果の対象buildを確定するまでの
   実行寿命へ外部holdを接続する。作品切替・破棄のsignalでrunを中止し、成功・失敗・取消の全経路で
   `finally` からholdを解放する。`RunnerPort.run()` の中だけで取得すると、viewが先に採るsnapshotとの
   間に更新が入るため不十分。結果通知に対象build世代を固定してから更新を再開する。
3. EditorがTestの公開接続口にLoader hostを渡す。寿命管理・キューをEditorやScratch GUIへ実装しない。
4. 同じTypeScript拡張fixtureで、旧版のテスト中に新buildを到着させ、結果の旧版記録と完了後の新build反映を
   ヘッドレス統合で検証する。公開依存を固定し、Desktopの固定renderer・build-infoも揃える。

Test 0.6.3の状態分離を製品へ取り込む作業は独立して進められる。
CLIのlegacy extension実行許可profile、Desktopのtool配信・cache・追加OS対応は本差分に含まない。

## 受け入れ基準

- [x] 複数holdの解放までsnapshot・承認・VM適用が始まらず、入力の後書換えを取り込まない。
- [x] 順番待ちの更新は直列で、先行の追加・保留中の未保存編集を保持する。
- [x] 取消・作品切替・host破棄後に遅れて承認や適用が走らず、listenerとbusy状態を残さない。
- [x] 拒否後も次の更新が進み、session承認とdigest信頼確認の両方が必要。
- [x] 実VMのsandboxed拡張で、保留中は未登録、解放後は値42のprimitive実行とSB3内bytes保存を確認する。
- [x] 実VMで待機取消した拡張は登録もSB3保存も行わない。
- [ ] 製品Testの実行寿命へ接続し、結果世代とlive reloadの統合を確認する（後続PR）。

変更範囲の検証は `npm run build`、`npm run typecheck`、`npm run typecheck:scratch-vm`、
`node --test test/scratch-vm/authoring-controller.test.ts test/project-authoring.test.ts test/scratch-vm/editor-project-uri.test.ts`、
`node --test test/browser/loader-security.browser.ts`。ブラウザーはheadlessで実行する。
VMは既存test-runtime 0.3.2の固定を利用し、製品rendererを使った検証とは区別する。

## 切り戻し

後続hostは実行を停止し、保持しているholdを解放し、開発sessionを停止してから接続を戻す。
LoaderのAPI・テスト・文書をrevertすれば従来の即時更新経路に戻る。
作品形式・manifest・保存bytes形式に追加はなく、保存済み作品の変換は不要。
既に外部コードが生じさせた副作用をこのAPIが巻き戻すことは保証しない。
