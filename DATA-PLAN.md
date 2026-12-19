# Data Plan

## Context provenance
- `Alloy Analyzerをスマートフォン上で簡単にプログラミング&実行結果を可視化するアプリを作ってください` (verbatim user request; defines the core: visual Alloy modeling + execution visualization on a phone)
- `「簡単に」とは、タップやドラッグなどのGUI操作を中心にしてテキスト入力を可能な限り最小限に限定してモデルを作成できるようにすること` (verbatim user requirement; drives the GUI-first builder: drag nodes, tap pickers/chips, template-based constraints, name entry is the only free text)
- `https://alloytools.org/` (user-supplied link; linked out from the app as the official Alloy site reference — not fetched at runtime)

- User-supplied Alloy model (2026-12-15, in the edit request): rebalance order-generation invariants — `one sig Portfolio { under, over, onTarget: set Asset, cash: lone Cash }`, `fact Partition`, `assert NoBuyAndSell`, `assert BuysAlwaysFunded`, `pred Typical`, each `for 4`. Added as the 「リバランス注文生成 v1」 template, executed by the built-in solver. To represent it faithfully the solver gained multi-field constraint templates (disjoint / union-covers / implies-some / some), named fact/assert/pred groups, pred conditions applied only to run, and Alloy `for N` atom-count ranges (0..N per sig, so `cash` can be absent — required for the BuysAlwaysFunded counterexample: one underweight asset, no overweight, no cash). Generated .als is semantically equivalent to the supplied code (buy/sell helper preds are folded into the assert expressions).
- User-supplied Alloy model v2 (2026-12-15, in the edit request): comparing ways to eliminate the v1 counterexample — premise A `pred ClosedPortfolio { some Portfolio.under implies some Portfolio.over }`, premise B `pred CashBuffer { some Portfolio.cash }`, `assert FundedIfClosed` / `assert FundedIfCashBuffer` (each premise implies buys are funded), and `pred Unfunded { some Portfolio.under; no Portfolio.over; no Portfolio.cash }`, each `for 4`. Added as the 「リバランス注文生成 v2」 template and the opening model (run Unfunded + both checks pre-executed). To represent it, an assert constraint gained an optional premise (`hypothesis`): counterexample search enforces the premise and violates the conclusion, and generated .als emits the named premises as pred definitions with `ClosedPortfolio implies (...)` assert bodies (buy folded to `some Portfolio.under`, as in v1). Verified with the built-in solver at scope 4: both asserts have no counterexample, and run Unfunded shows the underweight-only, no-overweight, no-cash state. The supplied code was not run in the official Alloy Analyzer.

- User-supplied Alloy model v3 (2026-12-19, in the edit request): the time-direction duplicate-order model — `one sig Portfolio { under, over, onTarget, pendingBuy, pendingSell: set Asset }`, `fact Partition`, `assert NaiveNoDuplicate` (orders regenerated from holdings classification alone duplicate pending orders), `assert GuardedNoDuplicate` (generation net of pending orders does not), `pred AwaitingFill { some Portfolio.under & Portfolio.pendingBuy }`, each `for 4`. Added as the 「リバランス注文生成 v3」 template and the opening model (run AwaitingFill + both checks pre-executed); v1/v2 remain as templates. To represent it, two constraint templates were added — `intersects` (`some O.a & O.b`) and `subtractedDisjoint` (`no (O.a - O.b) & O.b`, evaluated as the set expression it is) — and a named assert may now consist of several formulas, checked once with a counterexample violating any one (smallest atom counts first, then earliest formula, so NaiveNoDuplicate's counterexample is the minimal one underweight asset with its pending buy). Helper preds (naiveBuy/guardedBuy etc.) are folded into the assert expressions, as in v1/v2; generated .als is semantically equivalent to the supplied code. Verified with the built-in solver at scope 4: NaiveNoDuplicate has the minimal counterexample, GuardedNoDuplicate has none, run AwaitingFill shows an underweight asset with a pending buy. The supplied code was not run in the official Alloy Analyzer.

## Tested sources
No external data source is fetched at runtime. The model editor, Alloy (.als) code generation, and the bounded instance search are all computed client-side from the user's own model. This is an honest scope decision: the real Alloy Analyzer / Kodkod solver is a JVM desktop tool and cannot run inside this artifact, so the app ships a clearly-labeled small-scope built-in solver (backtracking search over scopes 0–4 per sig) that finds instances satisfying the modeled multiplicities and constraint templates, and labels itself as such next to the Run control, with a link to alloytools.org for the full analyzer.

## Long-term data behavior
- **Refresh policy**: none — no external data; saved models persist in the artifact DB via actions and load on open.
- **Growth**: one row per saved model (name + model JSON); user creates/deletes explicitly.
- **Ordering**: models listed by most recently updated.
- **Time semantics**: updated_at stored as creation/update instant, rendered viewer-local.

## Imagery
Imagery not needed: the visuals are the model itself — sig nodes, relation edges, and instance graphs rendered as live SVG from the user's model data. No photographic subjects exist in this tool.

## Rejected approaches
- **Tried**: running the real Alloy Analyzer server-side
  **Why rejected**: Alloy/Kodkod is a JVM application not available in this runtime; a labeled small-scope solver plus generated .als code (exportable to the real Analyzer) is the honest alternative.
- **Tried**: free-text code editor as the main input
  **Why rejected**: directly contradicts the user's GUI-first, minimal-typing requirement; code is generated output, shown read-only with copy.
