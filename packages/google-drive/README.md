# @roadmapper/google-drive

ブラウザーから利用者のGoogle Driveへ、ファイルを直接読み書きするためのパッケージ。画面やロードマップの内容には依存しない。

| ファイル     | 内容                                           |
| ------------ | ---------------------------------------------- |
| `client.ts`  | 検索、読み込み、作成、更新、ゴミ箱への移動     |
| `sync.ts`    | 読んで統合してから書く同期。競合したらやり直す |
| `errors.ts`  | 失敗の種類。Effectの型付きの失敗として返す     |
| `testing.ts` | テスト用の模擬Drive。`fetch` の代わりに渡す    |

## 使い方

```ts
const client = createDriveClient({ getAccessToken });

yield *
  syncFile({
    client,
    name: `${workspaceId}.state`,
    mimeType: "application/gzip",
    // Driveの内容を手元に統合し、書く内容を返す。書く必要がなければundefined。
    merge: (contents) => mergeIntoDocument(contents),
  });
```

- 必要な権限は `drive.file` だけ。アプリが作ったファイルと、利用者がアプリで開いたファイルだけが見える。
- `getAccessToken` は呼び出し側が用意する。このパッケージはトークンを保存せず、Googleの許可の画面へも移動しない。
- `merge` は、同じ内容を何度、どの順番で統合しても結果が変わらないこと（Yjsなど）。
- 同じ端末から同じファイルへの `syncFile` を、重ねて呼ばない。

## 前提

- Drive API v2を使う。v3には、版を指定した更新に使うETagがない。
- `If-Match` による競合の検出は、v2の公式の説明に見当たらない。効かずに上書きされた場合も、変更を持つ端末が次に同期したときに戻る。
- Driveは同じ名前のファイルを許す。同時に作られて複数になったら、すべてを読んで統合し、最も古いものに書く。残りは消さない。
- ファイルは名前で探す。見つからなければ、`knownId` に渡したIDで確かめる。IDを知らない端末では、名前を変えたファイルは見つからない扱いになる。
