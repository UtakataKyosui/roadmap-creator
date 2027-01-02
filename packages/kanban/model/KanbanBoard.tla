---------------------------- MODULE KanbanBoard ----------------------------
(* 複数のカードの並び順と、ドラッグ中の画面のモデル（sTLA+ で検査する。`vp run tla:check`）。 *)
(*                                                                           *)
(* 対象は packages/kanban の use-kanban.ts（move、retry、disabled）と、      *)
(* packages/kanban-ui の kanban.tsx（掴む、重ねる、落とす、ボタン、再試行、  *)
(* 保存中の並び、読み上げ）。対象を変えたら、このモデルも合わせて変える。    *)
(* 1つの移動を保存している間の順序は ../src/use-kanban.tla.ts で調べる。     *)
(*                                                                           *)
(* 前提と、省いたもの:                                                       *)
(* - 保存は全部成功するか、何も書かずに失敗する。版はカードごとに持ち、      *)
(*   動かすカードの版が送ったときと違えば失敗する。別のカードの変更では、    *)
(*   成功も失敗もありうる。応答だけが失われる場合と onSettled は扱わない。   *)
(* - 利用者の移動は MaxMoves 回、別の人の移動か削除は1回、disabled は        *)
(*   1回まで。disabled が元に戻ることは扱わない。                            *)
(* - 移す先の列が送ったときと同じなら、送った位置に入る。別の人が変えて      *)
(*   いれば、どこに入るかは保存の方法によるので、すべての位置を調べる。      *)
(* - 応答だけを入れ替えた画面は、並び順の値の順に並べる。値は版ごとに1つ   *)
(*   で、別のカードの値を書き換えること（振り直し）は扱わない。              *)
(* - dnd-kit の当たり判定、フォーカス、見た目は扱わない。                    *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  InitialCards,  \* 最初の列に、この順で並ぶカード
  Columns,       \* "todo" を含む列の集合
  MaxMoves,
  Versioned,     \* getItemVersion を渡すか。{FALSE, TRUE} で両方を調べる
  Optimism,      \* onMove が state を先に変えるか。{FALSE, TRUE} で両方を調べる
  CanDisable

Cards == {InitialCards[i] : i \in 1..Len(InitialCards)}

(* .cfg では組を書けないため、開始の並びはここで定義して、InitialCards に割り当てる。 *)
ThreeCards == <<"x", "y", "z">>
FourCards == <<"w", "x", "y", "z">>

VARIABLES
  server,      \* サーバーの並び。列ごとのカードの列
  ver,         \* サーバーが持つ、カードごとの版
  rank,        \* 並び順の値。列ごとに、<<カード, 版>> を値の小さい順に並べる
  data,        \* 画面が持つ state（board.columns）
  seen,        \* data が持つ、カードごとの版
  optimistic,
  versioned,
  moving,      \* board.moving
  req,         \* useKanban が送っている指示
  base,        \* 送ったときの state。巻き戻しに使う
  baseSeen,    \* 送ったときの seen。サーバーの版の確認に使う
  sent,        \* kanban-ui が指示して、保存中に表示する移動
  drag,        \* 掴んでいるカードと、仮の位置（kanban-ui の preview）
  failure,     \* board.failure の指示
  said,        \* 落としたときの読み上げ
  moves,
  othersLeft,
  uiOff,       \* Kanban の disabled
  hookOff      \* useKanban の disabled（board.disabled で kanban-ui にも伝わる）

vars == <<server, ver, rank, data, seen, optimistic, versioned, moving, req, base, baseSeen, sent, drag, failure,
          said, moves, othersLeft, uiOff, hookOff>>

None == [card |-> "none"]
Nowhere == [col |-> "none"]

Without(s, c) == SelectSeq(s, LAMBDA x : x # c)
Clamp(i, n) == IF i > n THEN n ELSE i
InsertAt(s, i, c) == SubSeq(s, 1, i) \o <<c>> \o SubSeq(s, i + 1, Len(s))
Has(board, c) == \E k \in Columns : \E i \in 1..Len(board[k]) : board[k][i] = c

(* columns.ts の applyMove。index は動かすカードを除いて数え、超えたら末尾。 *)
Apply(board, m) ==
  IF m = None \/ ~Has(board, m.card) THEN board
  ELSE LET rest == [k \in Columns |-> Without(board[k], m.card)]
       IN [rest EXCEPT ![m.col] = InsertAt(@, Clamp(m.index, Len(@)), m.card)]

Move(c, col, i) == [card |-> c, col |-> col, index |-> i]
(* columns.ts の locate。<<列, 0から数えた位置>> *)
At(board, c) ==
  CHOOSE p \in Columns \X (0..Cardinality(Cards)) :
    p[2] < Len(board[p[1]]) /\ board[p[1]][p[2] + 1] = c

Locked == moving \/ uiOff \/ hookOff
Preview ==
  IF drag = None \/ drag.to = Nowhere THEN None
  ELSE Move(drag.card, drag.to.col, drag.to.index)
(* 動かしたカードの新しい版が、保存中に届いた。 *)
Replaced == versioned /\ sent # None /\ seen[sent.card] # baseSeen[sent.card]
(* 失敗した後は、onSettled が終わる前でも元の並びを出す。 *)
Pending == IF moving /\ failure = None /\ ~Replaced THEN sent ELSE None

(* 画面の並び。保存中の移動に、受け付ける間だけドラッグの仮の位置を重ねる。 *)
Visible == Apply(Apply(data, Pending), IF Locked THEN None ELSE Preview)

(* カードごとに決まった版だけを、並び順の値の順に並べた board。 *)
ByRank(r, versions) ==
  [k \in Columns |-> LET kept == SelectSeq(r[k], LAMBDA t : t[2] = versions[t[1]])
                     IN [i \in 1..Len(kept) |-> kept[i][1]]]
(* どこも使わない版を捨てる。状態の数を減らすため。 *)
Prune(r, v1, v2, v3) ==
  [k \in Columns |-> SelectSeq(r[k], LAMBDA t : t[2] \in {v1[t[1]], v2[t[1]], v3[t[1]]})]
(* サーバーの並びが board になるように、カードの新しい版へ並び順の値を付けた結果。 *)
Ranked(c, col, versions, board) ==
  {r \in {[rank EXCEPT ![col] = InsertAt(@, i, <<c, versions[c]>>)] : i \in 0..Len(rank[col])} :
     ByRank(r, versions) = board}

(* 版が同じカードだけの並び。 *)
Current(board, mine, theirs) ==
  [k \in Columns |-> SelectSeq(board[k], LAMBDA c : mine[c] = theirs[c])]

Start == [k \in Columns |-> IF k = "todo" THEN InitialCards ELSE <<>>]

Init ==
  /\ server = Start /\ data = Start /\ base = Start
  /\ ver = [c \in Cards |-> 0] /\ seen = ver /\ baseSeen = ver
  /\ rank = [k \in Columns |-> [i \in 1..Len(Start[k]) |-> <<Start[k][i], 0>>]]
  /\ optimistic \in Optimism /\ versioned \in Versioned
  /\ moving = FALSE /\ req = None /\ sent = None /\ drag = None /\ failure = None
  /\ said = "none" /\ moves = 0 /\ othersLeft = TRUE /\ uiOff = FALSE /\ hookOff = FALSE

(* useKanban の move。移動中か disabled か、カードがなければ無視する。 *)
Accepts(m) == ~moving /\ ~hookOff /\ Has(data, m.card)
Begin(m) ==
  IF Accepts(m)
  THEN /\ moving' = TRUE /\ failure' = None /\ req' = m /\ base' = data /\ baseSeen' = seen
       /\ data' = (IF optimistic THEN Apply(data, m) ELSE data) /\ UNCHANGED seen
       /\ moves' = moves + 1
  ELSE UNCHANGED <<moving, failure, req, base, baseSeen, data, seen, moves>>

(* kanban-ui の send。無視された指示は、描き直した後に捨てる。 *)
Send(m) ==
  IF ~Locked /\ sent = None
  THEN Begin(m) /\ IF Accepts(m) THEN sent' = m ELSE UNCHANGED sent
  ELSE UNCHANGED <<moving, failure, req, base, baseSeen, data, seen, moves, sent>>

PickUp(c) ==
  /\ drag = None /\ ~Locked /\ Has(data, c)
  /\ drag' = [card |-> c, to |-> Nowhere] /\ said' = "none"
  /\ UNCHANGED <<server, ver, rank, data, seen, optimistic, versioned, moving, req, base, baseSeen, sent, failure, moves, othersLeft, uiOff, hookOff>>

Over(col, i) ==
  /\ drag # None /\ Has(data, drag.card)
  /\ i <= Len(Without(Apply(data, Preview)[col], drag.card))
  /\ Apply(data, Move(drag.card, col, i)) # Apply(data, Preview)
  /\ drag' = [drag EXCEPT !.to = [col |-> col, index |-> i]]
  /\ UNCHANGED <<server, ver, rank, data, seen, optimistic, versioned, moving, req, base, baseSeen, sent, failure, said, moves, othersLeft, uiOff, hookOff>>

Cancel ==
  /\ drag # None /\ drag' = None /\ said' = "cancelled"
  /\ UNCHANGED <<server, ver, rank, data, seen, optimistic, versioned, moving, req, base, baseSeen, sent, failure, moves, othersLeft, uiOff, hookOff>>

(* onDragEnd と dragend の読み上げ。同じ条件（refused）で判断する。 *)
Refused == Locked \/ ~Has(data, drag.card)
Drop ==
  /\ drag # None /\ drag' = None
  /\ said' = IF Refused THEN "cancelled" ELSE "dropped"
  /\ IF Refused \/ Preview = None \/ Apply(data, Preview) = data
     THEN UNCHANGED <<moving, failure, req, base, baseSeen, data, seen, moves, sent>>
     ELSE moves < MaxMoves /\ Send(Preview)
  /\ UNCHANGED <<server, ver, rank, optimistic, versioned, othersLeft, uiOff, hookOff>>

(* ボタンとメニューでの移動。ドラッグ中は受け付けない。位置は画面の並びから数える。 *)
Button(m) ==
  /\ drag = None /\ ~Locked /\ moves < MaxMoves
  /\ Apply(Visible, m) # Visible
  /\ Send(m)
  /\ UNCHANGED <<server, ver, rank, optimistic, versioned, drag, said, othersLeft, uiOff, hookOff>>
Up(c) == Has(Visible, c) /\ At(Visible, c)[2] > 0
         /\ Button(Move(c, At(Visible, c)[1], At(Visible, c)[2] - 1))
Down(c) == Has(Visible, c) /\ At(Visible, c)[2] + 1 < Len(Visible[At(Visible, c)[1]])
           /\ Button(Move(c, At(Visible, c)[1], At(Visible, c)[2] + 1))
ToColumn(c, col) == Has(Visible, c) /\ At(Visible, c)[1] # col
                    /\ Button(Move(c, col, Len(Visible[col])))

(* 利用側が useKanban の move を直接呼ぶ。kanban-ui は保存中の並びを知らない。 *)
External(c, col, i) ==
  /\ moves < MaxMoves /\ Accepts(Move(c, col, i))
  /\ i <= Len(Without(data[col], c)) /\ Apply(data, Move(c, col, i)) # data
  /\ Begin(Move(c, col, i))
  /\ UNCHANGED <<server, ver, rank, optimistic, versioned, sent, drag, said, othersLeft, uiOff, hookOff>>

Retry ==
  /\ failure # None /\ drag = None /\ ~Locked /\ moves < MaxMoves
  /\ IF Has(data, failure.card)
     THEN Send(failure)
     ELSE failure' = None /\ UNCHANGED <<moving, req, base, baseSeen, data, seen, moves, sent>>
  /\ UNCHANGED <<server, ver, rank, optimistic, versioned, drag, said, othersLeft, uiOff, hookOff>>

(* 送信の記録は、終わったら使わない。状態の数を減らすため、最初の値に戻す。 *)
Forget == req' = None /\ base' = Start /\ baseSeen' = [c \in Cards |-> 0]

(* サーバーが入れる位置。移す先の列が送ったときと同じなら送った位置、違えばすべての位置。 *)
Placed ==
  LET rest == Without(server[req.col], req.card)
  IN IF rest = Without(base[req.col], req.card) THEN {Apply(server, req)}
     ELSE {Apply(server, Move(req.card, req.col, i)) : i \in 0..Len(rest)}

(* 動かすカードを送った後に別の人が変えていたら、書かずに失敗する。 *)
Saved ==
  /\ moving /\ failure = None
  /\ Has(server, req.card) /\ baseSeen[req.card] = ver[req.card]
  /\ server' \in Placed /\ ver' = [ver EXCEPT ![req.card] = @ + 1]
  /\ \E r \in Ranked(req.card, req.col, ver', server') :
       /\ \/ data' = server' /\ seen' = ver'              \* 最新の内容を読み直した
          \/ /\ seen' = [seen EXCEPT ![req.card] = ver'[req.card]]
             /\ data' = ByRank(r, seen')                  \* 応答のカードだけを入れ替えた
       /\ rank' = Prune(r, ver', seen', seen')
  /\ moving' = FALSE /\ sent' = None /\ Forget
  /\ UNCHANGED <<optimistic, versioned, drag, failure, said, moves, othersLeft, uiOff, hookOff>>

(* 失敗を示した後、onSettled が終わるまで（Settle まで）は移動中のまま。 *)
Rejected ==
  /\ moving /\ failure = None /\ failure' = req
  /\ \/ IF optimistic THEN data' = base /\ seen' = baseSeen   \* 巻き戻すだけ
                      ELSE UNCHANGED <<data, seen>>
     \/ data' = server /\ seen' = ver                 \* 最新の内容を読み直した
  /\ rank' = Prune(rank, ver, seen', baseSeen)
  /\ UNCHANGED <<server, ver, optimistic, versioned, moving, req, base, baseSeen, sent, drag, said, moves, othersLeft, uiOff, hookOff>>

Settle ==
  /\ moving /\ failure # None
  /\ moving' = FALSE /\ sent' = None /\ Forget
  /\ rank' = Prune(rank, ver, seen, seen)
  /\ UNCHANGED <<server, ver, data, seen, optimistic, versioned, drag, failure, said, moves, othersLeft, uiOff, hookOff>>

OtherMoves(c, col, i) ==
  /\ othersLeft /\ othersLeft' = FALSE /\ Has(server, c)
  /\ i <= Len(Without(server[col], c))
  /\ server' = Apply(server, Move(c, col, i)) /\ server' # server
  /\ ver' = [ver EXCEPT ![c] = @ + 1]
  /\ \E r \in Ranked(c, col, ver', server') : rank' = Prune(r, ver', seen, IF moving THEN baseSeen ELSE seen)
  /\ UNCHANGED <<data, seen, optimistic, versioned, moving, req, base, baseSeen, sent, drag, failure, said, moves, uiOff, hookOff>>
OtherDeletes(c) ==
  /\ othersLeft /\ othersLeft' = FALSE /\ Has(server, c)
  /\ server' = [k \in Columns |-> Without(server[k], c)]
  /\ ver' = [ver EXCEPT ![c] = @ + 1]
  /\ rank' = Prune(rank, ver', seen, IF moving THEN baseSeen ELSE seen)
  /\ UNCHANGED <<data, seen, optimistic, versioned, moving, req, base, baseSeen, sent, drag, failure, said, moves, uiOff, hookOff>>

(* 別の人の変更は、ドラッグ中にも保存中にも画面に届く。 *)
Refetch ==
  /\ <<data, seen>> # <<server, ver>> /\ data' = server /\ seen' = ver
  /\ rank' = Prune(rank, ver, ver, IF moving THEN baseSeen ELSE ver)
  /\ UNCHANGED <<server, ver, optimistic, versioned, moving, req, base, baseSeen, sent, drag, failure, said, moves, othersLeft, uiOff, hookOff>>

Disable ==
  /\ CanDisable /\ ~uiOff /\ ~hookOff
  /\ \/ uiOff' = TRUE /\ hookOff' = hookOff
     \/ hookOff' = TRUE /\ uiOff' = uiOff
  /\ UNCHANGED <<server, ver, rank, data, seen, optimistic, versioned, moving, req, base, baseSeen, sent, drag, failure, said, moves, othersLeft>>

Next ==
  \/ \E c \in Cards : PickUp(c) \/ OtherDeletes(c) \/ Up(c) \/ Down(c)
  \/ \E c \in Cards, col \in Columns : ToColumn(c, col)
  \/ \E col \in Columns, i \in 0..Cardinality(Cards) :
       \/ Over(col, i)
       \/ \E c \in Cards : External(c, col, i) \/ OtherMoves(c, col, i)
  \/ Cancel \/ Drop \/ Retry \/ Saved \/ Rejected \/ Settle \/ Refetch \/ Disable

Spec == Init /\ [][Next]_vars /\ WF_vars(Saved \/ Rejected) /\ WF_vars(Settle) /\ WF_vars(Refetch)
             /\ WF_vars(Cancel \/ Drop)

-----------------------------------------------------------------------------
Count(board, c) ==
  Cardinality({p \in Columns \X (1..(Cardinality(Cards) + 1)) :
                 p[2] <= Len(board[p[1]]) /\ board[p[1]][p[2]] = c})

(* どの瞬間も、画面に同じカードが2枚出ず、state にあるカードは消えない。 *)
NoLossNoDouble ==
  \A c \in Cards : Count(Visible, c) = (IF Has(data, c) THEN 1 ELSE 0)
(* 保存も仮の位置もなければ、画面は state のとおり。 *)
ScreenIsData == (~moving /\ Preview = None) => Visible = data
(* 表示のために覚えた移動は、いま保存している移動だけ。 *)
SentIsBeingSaved == sent # None => moving /\ sent = req
(* 保存中の移動は、ドラッグ中でも画面に出る。版を渡していて新しい版が届いたら、届いた並びを出す。 *)
NewerIsVisible == (versioned /\ moving /\ sent # None /\ seen[req.card] > baseSeen[req.card]) => Visible = data
PendingIsVisible ==
  (sent # None /\ failure = None /\ Has(data, sent.card)
     /\ (versioned => seen[sent.card] = baseSeen[sent.card])) => At(Visible, sent.card) = At(Apply(data, sent), sent.card)

(* 落として送る内容は、そのとき見えていた並びと同じ。 *)
SendsWhatWasSeen ==
  [][(drag # None /\ drag' = None /\ ~moving /\ moving') => Apply(data, req') = Visible]_vars
(* ボタンやメニューで送る内容は、画面の並びに適用した結果と同じ。 *)
ButtonAsSeen ==
  [][(~moving /\ moving' /\ sent' # None) => Apply(data, sent') = Apply(Visible, sent')]_vars
(* 見えていた並びが変わらないドロップは送らない。 *)
NoSendWithoutChange ==
  [][(drag # None /\ drag' = None /\ ~moving /\ moving') => Apply(data, req') # data]_vars
(* 「置きました」と読み上げたら、送ったか、送る必要がなかった。 *)
DroppedIsTrue ==
  [][(drag # None /\ drag' = None /\ said' = "dropped") =>
       (~moving /\ moving') \/ Preview = None \/ Apply(data, Preview) = data]_vars
(* 読んでいない他の人の変更を、保存で消さない。ほかのカードは動かさず、削除したカードも戻さない。 *)
NoLostUpdate ==
  [][(server' # server /\ moving /\ ~moving') =>
       /\ baseSeen[req.card] = ver[req.card] /\ Has(server, req.card)
       /\ \A k \in Columns : Without(server'[k], req.card) = Without(server[k], req.card)]_vars
(* 画面が持つ版は、サーバーより新しくならない。版が同じカードどうしは、列も順序も同じ。 *)
VersionsAreTrue ==
  /\ \A c \in Cards : seen[c] <= ver[c]
  /\ ~moving => Current(data, seen, ver) = Current(server, seen, ver)
(* 保存に成功して終わったら、サーバーは指示した列へ移していて、画面はその版を持つ。古い版のまま終えない。 *)
SavedIsShown ==
  [][(moving /\ failure = None /\ ~moving') =>
       /\ \E i \in 1..Len(server'[req.col]) : server'[req.col][i] = req.card
       /\ ver'[req.card] = baseSeen[req.card] + 1 /\ seen'[req.card] = ver'[req.card]]_vars
(* 並び順の値の順に並べると、サーバーの並びになる。どの保存の結果にも値を付けられ、調べる対象から漏れない。 *)
RankIsTrue ==
  /\ ByRank(rank, ver) = server
  /\ (moving /\ failure = None /\ Has(server, req.card) /\ baseSeen[req.card] = ver[req.card]) =>
       \A board \in Placed : Ranked(req.card, req.col, [ver EXCEPT ![req.card] = @ + 1], board) # {}
(* 失敗の表示は、次に送るか、対象がなくなるまで消えない。 *)
FailureStays ==
  [][(failure # None /\ failure' = None) => (~moving /\ moving') \/ ~Has(data, failure.card)]_vars
(* 取り消しと、送らなかったドロップは、state を変えない。 *)
CancelKeepsData == [][(drag # None /\ drag' = None /\ ~moving') => data' = data]_vars

(* 保存はいつか終わり、古い画面はいつか最新になる。 *)
Settles == /\ moving ~> ~moving
           /\ (data # server) ~> (data = server)
=============================================================================
