# 登録済みマップ（プリセット）の追加方法

このフォルダに置いて `manifest.json` に登録した地図は、

- 初期画面の「登録済みマップを開く」に一覧表示され、
- `https://<公開先>/?map=<id>` の URL で直接開けます。

## 手順

1. `public/maps/<id>/` フォルダを作り、地図 PNG を置きます。
   - 正距円筒図法（横:縦 = 2:1）、アンチエイリアスなしのベタ塗り PNG
   - 任意で `palette.json`（色ごとの名前・役割。アプリの「ファイル → palette.json を書き出す」で作れます）、
     `measurements.json`（計測。「measurements.json を書き出す」）、海域区分 PNG も置けます。
   - 一覧カード用の縮小画像は `node scripts/make-thumbnail.mjs public/maps/<id>/<地図>.png public/maps/<id>/thumbnail.png 800`
     で作れます（横 800px に面積平均で縮小）。
2. `manifest.json` の `maps` に 1 件追加します（パスは manifest.json からの相対パス）。

```json
{
  "id": "my-world",
  "title": "わたしの世界",
  "description": "簡単な説明",
  "author": "作者名",
  "license": "CC BY 4.0",
  "planetRadiusKm": 6371.0088,
  "mapUrl": "my-world/map.png",
  "thumbnailUrl": "my-world/thumb.png",
  "paletteUrl": "my-world/palette.json",
  "measurementsUrl": "my-world/measurements.json",
  "seaZonesUrl": "my-world/sea-zones.png",
  "defaultView": { "mode": "projection", "projection": "ortho", "lat": 30, "lon": 135, "fov": 90 }
}
```

| 項目 | 必須 | 内容 |
|---|---|---|
| `id` | ✔ | URL の `?map=` に使う英数字（`a-z 0-9 - _`、64 文字まで）。重複不可 |
| `title` | ✔ | 表示名 |
| `mapUrl` | ✔ | ベースマップ PNG（面積・陸塊・海岸線・領海/EEZ・クリック判定に使う測定用データ） |
| `measureUrl` |  | 測定用 PNG を明示するとき（`mapUrl` の別名。どちらか一方があれば可） |
| `displayVariants` |  | 画面と図法書き出しに描く画像（表）の候補。`[{ "id", "label", "title", "url" }]`（2 つ以上で地図の右下に切替が出る）。`url` が測定用 PNG と同じ候補は追加のダウンロードなしで測定データをそのまま描き、それ以外（PNG / WebP / JPEG、正距円筒 2:1）は選ばれたときに初めて取得します |
| `defaultVariant` |  | 最初に表示する候補の `id`（省略時は先頭。軽い候補を選ぶと初回表示が速い） |
| `attribution` |  | 出典 `[{ "text", "url" }]`。開いている間、画面下端と情報欄に小さく表示 |
| `description` / `author` / `license` |  | 一覧カードと画面上部の情報欄に表示 |
| `planetRadiusKm` |  | 惑星半径（km）。省略時は地球（6371.0088） |
| `thumbnailUrl` |  | 一覧カードの縮小画像（小さめの PNG/JPEG。省略時は画像なし） |
| `paletteUrl` / `measurementsUrl` / `seaZonesUrl` |  | 初期のパレット・計測・海域区分マップ |
| `listed` |  | `true` にすると初期画面の「登録済みマップを開く」一覧に出します。省略（または `false`）すると一覧には出さず、共有リンク（`?map=<id>`）からだけ開けます |
| `defaultView` |  | 初期表示。`mode`: `2d` / `projection`、`projection`: `laea`（正積方位）/ `aeqd`（正距方位）/ `ortho`（地球儀）、`lat` / `lon`（中心・度）、`fov`（図法ビューで画面の短辺の半分に収める中心角・度、0〜180）、2D は `zoom`（1 = 全体、2 = 2 倍） |

3. `npm run build`（または GitHub に push）で公開されます。

## 補足

- 一覧に出さないマップ（`listed` なし）も `manifest.json` には載っているので、このファイルを直接開けば ID と表示名は分かります。
  公開リポジトリの場合はリポジトリからも見えます。「初期画面に出さない」だけの仕組みです。
- 利用者がプリセット上で変えた国名や計測は、その利用者のブラウザにだけ保存されます（プリセットごとに別の保存先）。
  「プリセットの初期設定に戻す」でこのフォルダの内容に戻せます。
- 大きな PNG（数十 MB）はダウンロードに時間がかかります。進捗は画面に表示されます。GitHub Pages は 1 ファイル 100 MB まで、
  サイト全体で 1 GB までが目安です。
- 外部サイトの URL（`https://…`）も指定できますが、そのサイトが CORS を許可している必要があります。
- 表示用の画像（`displayVariants`）は見た目だけを変えます。選択・計測線・領海の重ね描き・視点・図法は切り替えても維持され、
  面積や陸塊の判定は常に測定用 PNG で行います。表示用の画像は GPU の上限（多くの PC で 16384px）を超えると縮小して表示します。
- `earth/`（現実の地球）は `scripts/generate_earth_assets.py` で作っています（NASA Visible Earth の Blue Marble と Natural Earth 10m。
  NASA の画像は出典表示が必要なので、`attribution` に書いています）。
