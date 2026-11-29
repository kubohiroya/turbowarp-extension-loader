# ソースビルド記録の保存契約

Desktop #67／sb3-toolchain #103の保存要件を扱う。Loaderはビルド・ソース取得を行わず、ホストが渡したバイト列と記録を検証する。

## 形式と互換性

通常の作品は引き続き`turboWarpPlus.schemaVersion: 1`で保存する。`prepareExtensionAddition`へ`build: {receipt, files}`を渡すと、sandboxed・embedded-fileの追加に限りschema 2となる。既存schema 2作品への通常追加も2を保つ。ホストは`supportsSourceBuildRecords === true`を確認してから送る。

`spec.build`は`{formatVersion: 1, receipt, artifacts}`。receiptは固定profile、compilerの版・SRI、snapshotとlockfileのSHA-256、4出力のSHA-256、固定GitHub commitまたはpathを含まないlocal-snapshotを持つ。artifactsはbundle JS、source map、API manifest、development markerの4ファイルと作品内path・SHA-256を結ぶ。JSは既存の`spec.source.path`、残る3ファイルは`extensions/<id>.build/<file>`へ保存する。

旧Loader 0.17.0はschema 2を`UNSUPPORTED_SCHEMA`で停止する。schema 1へbuildフィールドを混ぜること、未知の記録形式、欠損・改変された成果物は拒否する。旧readerが記録を捨てて再保存する互換性は設けない。通常schema 1は旧readerでも読める。

## 検証と保存

- 追加requestのreceiptとバイト列を非同期処理の前にコピーし、4ファイルをそれぞれ4MiB以下に限定する。
- source commit、JS digest、markerの相互参照、APIのID、相対source mapを検証する。通常のLoaderでもside artifactを読み、全体容量の上限へ算入する。
- SB3の読み込み、保存、作品アドレス変更、別拡張追加、offline Packager、変更なしのcatalog選択は記録と4成果物を保持する。offline出力のbundle path変更では記録のpathも更新する。
- 出所・実行方式・配布方式を変更して記録が無効になるcatalog操作は`BUILD_RECORD_CONVERSION`で止める。記録を除去する移行や再buildは別の明示操作として設計する。
- 既存のlocal開発セッション置換でも、保存済みのbuild記録を黙って除去する更新は拒否する。

receiptは出所の申告であり、署名や安全性の証明ではない。検証済みでも実行には既存のホスト承認が必要。ソース取得やビルド成功から承認を作らない。ローカル絶対path、token、開発セッション承認を共有記録へ含めない。

## 受け入れと切り戻し

関連テストでは全4ファイルの欠損・改変、未知形式、TOCTOU、容量超過、拒否、通常schema 1互換、保存往復、Packager/catalog保持を確認する。実compilerの4成果物とreceiptもSB3へ保存し、同じSHA-256で読み直す。

切り戻しはホストの新規build記録作成を停止する。既存schema 2作品は対応Loaderで開き、旧Loaderへ書き戻さない。保存済み作品・source・成果物・記録は削除しない。Desktopの取得UIは`TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD=0`で停止する。

依存順はLoaderの検証・公開→EditorのLoader固定更新→DesktopのEditor固定更新・製品CI。2026-11-29 JSTの実装準備時点では0.18.0はローカル候補。公開・製品統合の結果は両Issueの運用ログで確認する。
