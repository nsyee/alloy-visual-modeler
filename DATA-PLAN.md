# Data Plan

## Context provenance
- `Alloy Analyzerをスマートフォン上で簡単にプログラミング&実行結果を可視化するアプリを作ってください` (verbatim user request; defines the core: visual Alloy modeling + execution visualization on a phone)
- `「簡単に」とは、タップやドラッグなどのGUI操作を中心にしてテキスト入力を可能な限り最小限に限定してモデルを作成できるようにすること` (verbatim user requirement; drives the GUI-first builder: drag nodes, tap pickers/chips, template-based constraints, name entry is the only free text)
- `https://alloytools.org/` (user-supplied link; linked out from the app as the official Alloy site reference — not fetched at runtime)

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
