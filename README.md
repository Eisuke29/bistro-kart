# BISTRO KART

インストールなしでブラウザだけで動く、街まるごとの3Dレース。Three.js・Rapier。

[作品を見る](https://eisuke29.github.io/portfolio/work12.html) · [ポートフォリオ](https://eisuke29.github.io/portfolio/)

![BISTRO KARTの画面](media/cover.jpg)

## 遊び方

食品レーサー4種から1人を選び、AI 3台とカフェの街のコースを2周します。W/S：加速・ブレーキ、A/D：曲がる、Space：ジャンプ（空中でもう一度でトリック）、左クリック：拾ったコーヒーでブースト、R：コースへ戻る、Esc：一時停止。

WP実習の課題として2026年11月に制作した個人制作です。Three.js の公式サンプル2つ（Rapier の車両制御、glTF の読み込み）を出発点に、4台のレース・AI・コース・ジャンプと滑空・横転・キャラの演技・UI を加えました。

## ローカルで動かす

このリポジトリのフォルダで次を実行し、http://localhost:8000/ を開きます。

```sh
python -m http.server 8000
```

PC の Chrome / Edge を使用します。初回は街のデータ（約55MB）の読み込みに時間がかかります。

## 収録内容

- `web/play/bistro-kart/`：ビルド済みのブラウザ版（素材の出典とライセンスは `web/play/bistro-kart/assets/licenses/`）と遊び方動画
- `source/`：自作のソースコードとテスト（Vite）。`npm ci` → `npm run dev`。街・キャラ・音などの素材は `source/` には入れていないので、動かすときは `web/play/bistro-kart/assets/` を `source/public/assets/` にコピーしてください

## 素材

- 街：Amazon Lumberyard Bistro Exterior（NVIDIA ORCA、CC BY 4.0）
- キャラ・車体：Quaternius Universal Animation Library、Kenney Food Kit・Car Kit（CC0）
- 音楽：魔王魂 ／ 効果音：効果音ラボ（ゲームに組み込んで使用。音のファイル単体での再配布はしないでください）


## 制作者・権利

木下瑛介 / Eisuke Kinoshita（[Eisuke29](https://github.com/Eisuke29)）。共同制作・外部素材については上記の説明を参照してください。自作のコード・映像・デザインについて、別途記載のない限り無断での再配布は許諾していません。外部ライブラリ・モデル・フォント等にはそれぞれのライセンスが適用されます。
