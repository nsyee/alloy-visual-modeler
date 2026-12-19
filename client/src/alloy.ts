// Alloy model types, .als code generation, and a small-scope instance solver.
//
// The solver is a bounded backtracking search (scope 1–4 per sig). It is NOT
// the real Alloy Analyzer/Kodkod — the UI labels it as such. Like Alloy's
// `for N`, a sig may have anywhere from 0 to N atoms (subject to its
// multiplicity), so the search ranges over atom counts as well as relations.
// Constraints are mostly single-field; multi-field templates (disjointness,
// union-covers, fundedness-style implications, intersection / set-difference
// overlap) join their fields into one component that is searched jointly,
// while unrelated fields stay independent. A named assert may consist of
// several constraint formulas; its counterexample violates at least one.

export type Mult = "set" | "one" | "lone" | "some";

export interface Sig {
  id: string;
  name: string;
  mult: Mult;
  abstract: boolean;
  extendsId: string | null;
  x: number; // percent 0..100 on the canvas
  y: number;
}

export interface Field {
  id: string;
  ownerId: string;
  name: string;
  targetId: string;
  mult: Mult;
}

export type ConstraintType =
  | "noSelf"
  | "acyclic"
  | "symmetric"
  | "transitive"
  | "injective"
  | "surjective"
  | "oneRoot"
  | "noTuples"
  | "allHave"
  // Multi-field / global templates:
  | "someTuples" // the relation is non-empty somewhere (some Owner.field)
  | "disjoint" // two fields never share a target (no O.a & O.b)
  | "unionCovers" // the union of fields is the whole target sig (O.a + O.b = T)
  | "impliesSome" // if the first field is non-empty, another one is too
  | "intersects" // two fields share a target (some O.a & O.b)
  | "subtractedDisjoint"; // what remains after subtracting b never overlaps b
// (no (O.a - O.b) & O.b) — e.g. orders generated net of pending orders

export type ConstraintKind = "fact" | "assert" | "pred";

/**
 * A premise on an assert: `assert X { Premise implies Conclusion }`.
 * Counterexample search then only looks at states satisfying the premise,
 * so removing the premise (or loading the premise-free model) brings the
 * counterexample back. The premise is itself a constraint template, and
 * when named it is emitted as a pred definition in the generated .als.
 */
export interface ConstraintHypothesis {
  name?: string;
  type: ConstraintType;
  fieldId: string;
  fieldIds?: string[];
}

export interface Constraint {
  id: string;
  kind: ConstraintKind;
  type: ConstraintType;
  fieldId: string;
  /** All fields this constraint mentions (multi-field types); defaults to [fieldId]. */
  fieldIds?: string[];
  /** Optional Alloy name (fact Partition / assert NoBuyAndSell / pred Typical). */
  name?: string;
  /** Premise for asserts of the form `Premise implies Conclusion`. */
  hypothesis?: ConstraintHypothesis;
}

/** Fields the constraint itself (its conclusion) mentions, primary first. */
export function constraintFieldIds(c: Constraint): string[] {
  return c.fieldIds && c.fieldIds.length > 0 ? c.fieldIds : [c.fieldId];
}

function hypothesisFieldIds(h: ConstraintHypothesis): string[] {
  return h.fieldIds && h.fieldIds.length > 0 ? h.fieldIds : [h.fieldId];
}

/** Every field a constraint mentions, including its premise's fields. */
export function allConstraintFieldIds(c: Constraint): string[] {
  const ids = constraintFieldIds(c);
  if (!c.hypothesis) return ids;
  return [...new Set([...ids, ...hypothesisFieldIds(c.hypothesis)])];
}

/** The premise as a standalone constraint (to enforce during check). */
export function hypothesisAsConstraint(c: Constraint): Constraint | null {
  if (!c.hypothesis) return null;
  return {
    id: `${c.id}:hypothesis`,
    kind: "fact",
    type: c.hypothesis.type,
    fieldId: c.hypothesis.fieldId,
    fieldIds: c.hypothesis.fieldIds,
    name: c.hypothesis.name,
  };
}

export const MULTI_FIELD_TYPES: ConstraintType[] = [
  "disjoint",
  "unionCovers",
  "impliesSome",
  "intersects",
  "subtractedDisjoint",
];

export interface Model {
  sigs: Sig[];
  fields: Field[];
  constraints: Constraint[];
  scope: number;
}

export const CONSTRAINT_LABELS: Record<ConstraintType, string> = {
  noSelf: "自分自身を指さない",
  acyclic: "循環しない",
  symmetric: "対称である（双方向）",
  transitive: "推移的である",
  injective: "単射（行き先が重ならない）",
  surjective: "全射（全員が指される）",
  oneRoot: "終端（行き先なし）がちょうど1つ",
  noTuples: "常に関係は空",
  allHave: "全員が1つ以上指す",
  someTuples: "関係が空でない（some）",
  disjoint: "2つの関係が重ならない",
  unionCovers: "関係の和集合が対象全体を覆う",
  impliesSome: "空でないなら、他のどれかも空でない",
  intersects: "2つの関係に共通要素がある",
  subtractedDisjoint: "差し引いた残りが相手と重ならない",
};

export const SELF_ONLY: ConstraintType[] = [
  "noSelf",
  "acyclic",
  "symmetric",
  "transitive",
  "oneRoot",
];
export const ANY_FIELD: ConstraintType[] = [
  "injective",
  "surjective",
  "noTuples",
  "allHave",
  "someTuples",
];

/**
 * Constraint templates that make sense for this field. Multi-field templates
 * need sibling fields: disjoint/unionCovers share owner and target,
 * impliesSome only needs the same owner (e.g. under/over/cash on Portfolio).
 */
export function applicableConstraints(
  f: Field,
  allFields: Field[] = [],
): ConstraintType[] {
  const base =
    f.ownerId === f.targetId ? [...SELF_ONLY, ...ANY_FIELD] : [...ANY_FIELD];
  const siblings = allFields.filter(
    (x) => x.id !== f.id && x.ownerId === f.ownerId,
  );
  if (siblings.length > 0) base.push("impliesSome");
  if (siblings.some((x) => x.targetId === f.targetId)) {
    base.push("disjoint", "unionCovers", "intersects", "subtractedDisjoint");
  }
  return base;
}

/**
 * Whether a constraint (and its premise) still fits the fields' shapes —
 * used to prune constraints after a field's owner/target changes.
 */
export function constraintShapeValid(c: Constraint, fields: Field[]): boolean {
  const partValid = (type: ConstraintType, ids: string[]): boolean => {
    const referenced = ids
      .map((fid) => fields.find((x) => x.id === fid))
      .filter((x): x is Field => !!x);
    const primary = referenced[0];
    if (!primary || referenced.length !== ids.length) return false;
    if (!applicableConstraints(primary, fields).includes(type)) return false;
    if (
      type === "disjoint" ||
      type === "unionCovers" ||
      type === "intersects" ||
      type === "subtractedDisjoint"
    ) {
      return referenced.every(
        (x) => x.ownerId === primary.ownerId && x.targetId === primary.targetId,
      );
    }
    if (type === "impliesSome") {
      return referenced.every((x) => x.ownerId === primary.ownerId);
    }
    return true;
  };
  if (!partValid(c.type, constraintFieldIds(c))) return false;
  if (c.hypothesis) {
    return partValid(c.hypothesis.type, hypothesisFieldIds(c.hypothesis));
  }
  return true;
}

/** Human-readable one-liner for a constraint, e.g. for the constraints tab. */
export function constraintDescription(model: Model, c: Constraint): string {
  if (c.hypothesis) {
    const premise = hypothesisAsConstraint(c);
    const conclusion = constraintDescription(model, {
      ...c,
      hypothesis: undefined,
    });
    const premiseText = premise
      ? constraintDescription(model, premise)
      : "";
    const label = c.hypothesis.name ? `前提 ${c.hypothesis.name}` : "前提";
    return `${label}（${premiseText}）ならば、${conclusion}`;
  }
  const ids = constraintFieldIds(c);
  const fields = ids
    .map((id) => model.fields.find((f) => f.id === id))
    .filter((f): f is Field => !!f);
  const ref = (f: Field) => {
    const owner = model.sigs.find((s) => s.id === f.ownerId);
    return `${owner?.name ?? "?"}.${f.name}`;
  };
  const [first, ...rest] = fields;
  if (!first) return "（削除済みフィールド）";
  switch (c.type) {
    case "disjoint":
      return `${fields.map(ref).join(" と ")} は重ならない`;
    case "unionCovers": {
      const target = model.sigs.find((s) => s.id === first.targetId);
      return `${fields.map(ref).join(" + ")} = ${target?.name ?? "?"}（全体を覆う）`;
    }
    case "impliesSome":
      return `${ref(first)} が空でなければ、${rest.map(ref).join(" か ")} も空でない`;
    case "intersects":
      return `${fields.map(ref).join(" と ")} に共通要素がある`;
    case "subtractedDisjoint": {
      const second = rest[0];
      return second
        ? `(${ref(first)} - ${ref(second)}) と ${ref(second)} は重ならない`
        : `${ref(first)} は重ならない`;
    }
    case "someTuples":
      return `${ref(first)} は空でない`;
    default: {
      const target = model.sigs.find((s) => s.id === first.targetId);
      return `${ref(first)} → ${target?.name ?? "?"}：${CONSTRAINT_LABELS[c.type]}`;
    }
  }
}

// ---------- atom sets (hierarchy aware) ----------

/**
 * Atom sets for a model. `counts` optionally fixes how many atoms each
 * top-level sig has (the solver ranges over 0..scope, like Alloy's `for N`);
 * without it every sig gets its full-scope count.
 */
export function atomSets(
  model: Model,
  counts?: Map<string, number>,
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const byId = new Map(model.sigs.map((s) => [s.id, s]));
  const childrenOf = (id: string) => model.sigs.filter((s) => s.extendsId === id);

  function assign(sig: Sig, atoms: string[]) {
    result.set(sig.id, atoms);
    const kids = childrenOf(sig.id);
    if (kids.length === 0) return;
    // Partition atoms among children; leftovers stay with the parent when it
    // is not abstract, otherwise they go to the last non-"one" child.
    const pools = new Map<string, string[]>();
    kids.forEach((k) => pools.set(k.id, []));
    let cursor = 0;
    for (const atom of atoms) {
      // give "one" children at most one atom
      let placed = false;
      for (let tries = 0; tries < kids.length; tries++) {
        const kid = kids[(cursor + tries) % kids.length];
        if (!kid) continue;
        const pool = pools.get(kid.id) ?? [];
        if (kid.mult === "one" && pool.length >= 1) continue;
        pool.push(atom);
        pools.set(kid.id, pool);
        cursor = (cursor + tries + 1) % kids.length;
        placed = true;
        break;
      }
      if (!placed) {
        const fallback = [...kids].reverse().find((k) => k.mult !== "one") ?? kids[0];
        if (fallback && !sig.abstract) {
          // stays only in the parent's own set; nothing to do
        } else if (fallback) {
          pools.get(fallback.id)?.push(atom);
        }
      }
    }
    kids.forEach((k) => assign(k, pools.get(k.id) ?? []));
    void byId;
  }

  for (const sig of model.sigs) {
    if (sig.extendsId) continue;
    const fallback =
      sig.mult === "one" || sig.mult === "lone" ? 1 : model.scope;
    const n = counts?.get(sig.id) ?? fallback;
    const atoms = Array.from({ length: n }, (_, i) => `${sig.name}${i}`);
    assign(sig, atoms);
  }
  return result;
}

/** The most specific sig an atom belongs to (deepest in the extends tree). */
export function atomHomeSig(
  model: Model,
  sets: Map<string, string[]>,
  atom: string,
): Sig | null {
  let best: Sig | null = null;
  let bestDepth = -1;
  const depth = (s: Sig): number => {
    let d = 0;
    let cur: Sig | undefined = s;
    const byId = new Map(model.sigs.map((x) => [x.id, x]));
    while (cur?.extendsId) {
      d++;
      cur = byId.get(cur.extendsId);
    }
    return d;
  };
  for (const sig of model.sigs) {
    if ((sets.get(sig.id) ?? []).includes(atom)) {
      const d = depth(sig);
      if (d > bestDepth) {
        bestDepth = d;
        best = sig;
      }
    }
  }
  return best;
}

// ---------- constraint checking on one field relation ----------

type Rel = Map<string, Set<string>>; // source atom -> target atoms

function reachable(rel: Rel, from: string): Set<string> {
  const seen = new Set<string>();
  const stack = [...(rel.get(from) ?? [])];
  while (stack.length) {
    const cur = stack.pop();
    if (cur === undefined || seen.has(cur)) continue;
    seen.add(cur);
    for (const nxt of rel.get(cur) ?? []) stack.push(nxt);
  }
  return seen;
}

export function checkConstraint(
  type: ConstraintType,
  rel: Rel,
  sources: string[],
  targets: string[],
): boolean {
  switch (type) {
    case "noSelf":
      return sources.every((s) => !(rel.get(s)?.has(s) ?? false));
    case "acyclic":
      return sources.every((s) => !reachable(rel, s).has(s));
    case "symmetric":
      return sources.every((s) =>
        [...(rel.get(s) ?? [])].every((t) => rel.get(t)?.has(s) ?? false),
      );
    case "transitive":
      return sources.every((s) => {
        for (const mid of rel.get(s) ?? []) {
          for (const t of rel.get(mid) ?? []) {
            if (!(rel.get(s)?.has(t) ?? false)) return false;
          }
        }
        return true;
      });
    case "injective": {
      const seen = new Set<string>();
      for (const s of sources) {
        for (const t of rel.get(s) ?? []) {
          if (seen.has(t)) return false;
          seen.add(t);
        }
      }
      return true;
    }
    case "surjective":
      return targets.every((t) =>
        sources.some((s) => rel.get(s)?.has(t) ?? false),
      );
    case "oneRoot":
      return sources.filter((s) => (rel.get(s)?.size ?? 0) === 0).length === 1;
    case "noTuples":
      return sources.every((s) => (rel.get(s)?.size ?? 0) === 0);
    case "allHave":
      return sources.every((s) => (rel.get(s)?.size ?? 0) >= 1);
    case "someTuples":
      return sources.some((s) => (rel.get(s)?.size ?? 0) >= 1);
    default:
      // Multi-field types are checked by checkMultiConstraint, not here.
      return true;
  }
}

type Rels = Map<string, Rel>; // fieldId -> relation

function relNonEmpty(rel: Rel | undefined): boolean {
  if (!rel) return false;
  for (const targets of rel.values()) if (targets.size > 0) return true;
  return false;
}

function relTargetUnion(rel: Rel | undefined): Set<string> {
  const out = new Set<string>();
  if (rel) for (const targets of rel.values()) for (const t of targets) out.add(t);
  return out;
}

/** Check any constraint (single- or multi-field) against a full assignment. */
export function checkAnyConstraint(
  model: Model,
  c: Constraint,
  rels: Rels,
  sets: Map<string, string[]>,
): boolean {
  const ids = constraintFieldIds(c);
  const fields = ids
    .map((id) => model.fields.find((f) => f.id === id))
    .filter((f): f is Field => !!f);
  const [first, ...rest] = fields;
  if (!first) return true;
  switch (c.type) {
    case "disjoint": {
      // Per source atom, the fields' target sets must not overlap.
      const sources = new Set<string>();
      for (const f of fields)
        for (const s of sets.get(f.ownerId) ?? []) sources.add(s);
      for (const s of sources) {
        const seen = new Set<string>();
        for (const f of fields) {
          for (const t of rels.get(f.id)?.get(s) ?? []) {
            if (seen.has(t)) return false;
            seen.add(t);
          }
        }
      }
      return true;
    }
    case "unionCovers": {
      const union = new Set<string>();
      for (const f of fields)
        for (const t of relTargetUnion(rels.get(f.id))) union.add(t);
      const all = sets.get(first.targetId) ?? [];
      return all.every((t) => union.has(t)) && union.size === all.length;
    }
    case "impliesSome":
      if (!relNonEmpty(rels.get(first.id))) return true;
      return rest.some((f) => relNonEmpty(rels.get(f.id)));
    case "intersects": {
      const firstTargets = relTargetUnion(rels.get(first.id));
      return rest.some((f) =>
        [...relTargetUnion(rels.get(f.id))].some((t) => firstTargets.has(t)),
      );
    }
    case "subtractedDisjoint": {
      // Evaluate the set expression as written: (a - b) & b. This is empty
      // by construction — which is exactly why generating orders net of
      // pending ones cannot duplicate them.
      const second = rest[0];
      if (!second) return true;
      const b = relTargetUnion(rels.get(second.id));
      const remaining = [...relTargetUnion(rels.get(first.id))].filter(
        (t) => !b.has(t),
      );
      return remaining.every((t) => !b.has(t));
    }
    default:
      return checkConstraint(
        c.type,
        rels.get(first.id) ?? new Map(),
        sets.get(first.ownerId) ?? [],
        sets.get(first.targetId) ?? [],
      );
  }
}

// ---------- per-field relation search ----------

function subsetsOfSize(targets: string[], mult: Mult): string[][] {
  const all: string[][] = [];
  const n = targets.length;
  for (let mask = 0; mask < 1 << n; mask++) {
    const sub: string[] = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) sub.push(targets[i] ?? "");
    const size = sub.length;
    if (mult === "one" && size !== 1) continue;
    if (mult === "lone" && size > 1) continue;
    if (mult === "some" && size < 1) continue;
    all.push(sub);
  }
  return all;
}

function shuffle<T>(arr: T[], seed: number): T[] {
  const a = [...arr];
  let s = seed * 2654435761 + 97;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    const tmp = a[i];
    a[i] = a[j] as T;
    a[j] = tmp as T;
  }
  return a;
}

const NODE_LIMIT = 400000;

export interface FieldProblem {
  field: Field;
  mustHold: ConstraintType[]; // facts (+ assert when running)
  mustViolate: ConstraintType | null; // for counterexample search
  /** Field appears in an assert but not in this search: keep it sparse. */
  preferSparse?: boolean;
}

function searchRelation(
  problem: FieldProblem,
  sources: string[],
  targets: string[],
  seed: number,
): Rel | null {
  const options = subsetsOfSize(targets, problem.field.mult);
  const orderedSources = sources;
  let nodes = 0;

  // Cheap impossibility checks.
  if (problem.mustHold.includes("noTuples") && problem.field.mult !== "set" && problem.field.mult !== "lone") return null;
  if (problem.mustHold.includes("allHave") && problem.field.mult === "lone") {
    // lone allows 1, so allHave is still satisfiable
  }
  if (
    problem.mustViolate === "allHave" &&
    (problem.field.mult === "one" || problem.field.mult === "some")
  ) {
    return null; // can never be violated
  }
  if (problem.mustViolate === "noTuples" && problem.field.mult === "lone") {
    // violatable by picking 1 target; fine
  }
  if (
    problem.mustViolate === "someTuples" &&
    (problem.field.mult === "one" || problem.field.mult === "some") &&
    sources.length > 0
  ) {
    return null; // relation is necessarily non-empty
  }

  function partialOk(rel: Rel, assigned: string[]): boolean {
    // noSelf and injective can be pruned early.
    for (const s of assigned) {
      if (problem.mustHold.includes("noSelf") && rel.get(s)?.has(s)) return false;
      if (problem.field.ownerId === problem.field.targetId) {
        // symmetric partial: if s->t and t already assigned, t must point back
        for (const t of rel.get(s) ?? []) {
          if (
            problem.mustHold.includes("symmetric") &&
            assigned.includes(t) &&
            !(rel.get(t)?.has(s) ?? false)
          )
            return false;
        }
      }
    }
    if (problem.mustHold.includes("injective")) {
      const seen = new Set<string>();
      for (const s of assigned) {
        for (const t of rel.get(s) ?? []) {
          if (seen.has(t)) return false;
          seen.add(t);
        }
      }
    }
    return true;
  }

  function fullOk(rel: Rel): boolean {
    for (const c of problem.mustHold) {
      if (!checkConstraint(c, rel, sources, targets)) return false;
    }
    if (
      problem.mustViolate &&
      checkConstraint(problem.mustViolate, rel, sources, targets)
    ) {
      return false;
    }
    return true;
  }

  function dfs(idx: number, rel: Rel, assigned: string[]): Rel | null {
    if (++nodes > NODE_LIMIT) return null;
    if (idx >= orderedSources.length) {
      return fullOk(rel) ? rel : null;
    }
    const src = orderedSources[idx];
    if (src === undefined) return null;
    // A field no relevant constraint mentions (e.g. pendingSell while
    // checking the buy side) gets its sparsest relation instead of a
    // random one, keeping counterexamples in minimal form.
    const unconstrained =
      problem.preferSparse === true &&
      problem.mustHold.length === 0 &&
      problem.mustViolate === null;
    const opts = unconstrained
      ? shuffle(options, seed + idx * 131).sort((a, b) => a.length - b.length)
      : shuffle(options, seed + idx * 131);
    for (const opt of opts) {
      rel.set(src, new Set(opt));
      const nextAssigned = [...assigned, src];
      if (partialOk(rel, nextAssigned)) {
        const found = dfs(idx + 1, rel, nextAssigned);
        if (found) return found;
      }
      rel.delete(src);
      if (nodes > NODE_LIMIT) return null;
    }
    return null;
  }

  if (orderedSources.length === 0) {
    const empty: Rel = new Map();
    return fullOk(empty) ? empty : null;
  }
  return dfs(0, new Map(), []);
}

// ---------- whole-model solving ----------

export interface Instance {
  sets: Map<string, string[]>;
  tuples: Map<string, [string, string][]>;
}

/**
 * Joint backtracking search over several fields at once (a component joined
 * by multi-field constraints). Variables are (field, source atom) pairs;
 * disjointness is pruned as soon as both sides of a source are assigned.
 */
function searchJoint(
  model: Model,
  fields: Field[],
  mustHold: Constraint[],
  mustViolate: Constraint | null,
  sets: Map<string, string[]>,
  seed: number,
): Rels | null {
  interface Var {
    field: Field;
    source: string;
    options: string[][];
  }
  const vars: Var[] = [];
  for (const field of fields) {
    const sources = sets.get(field.ownerId) ?? [];
    const targets = sets.get(field.targetId) ?? [];
    const options = subsetsOfSize(targets, field.mult);
    for (const source of sources) vars.push({ field, source, options });
  }
  const rels: Rels = new Map(fields.map((f) => [f.id, new Map()]));
  const assigned = new Set<string>();
  let nodes = 0;

  function partialOk(): boolean {
    for (const c of mustHold) {
      if (c.type !== "disjoint") continue;
      const ids = constraintFieldIds(c);
      const sources = new Set<string>();
      for (const id of ids) {
        const f = fields.find((x) => x.id === id);
        if (f) for (const s of sets.get(f.ownerId) ?? []) sources.add(s);
      }
      for (const s of sources) {
        if (!ids.every((id) => assigned.has(`${id}|${s}`))) continue;
        const seen = new Set<string>();
        for (const id of ids) {
          for (const t of rels.get(id)?.get(s) ?? []) {
            if (seen.has(t)) return false;
            seen.add(t);
          }
        }
      }
    }
    return true;
  }

  function fullOk(): boolean {
    for (const c of mustHold) {
      if (!checkAnyConstraint(model, c, rels, sets)) return false;
    }
    if (mustViolate && checkAnyConstraint(model, mustViolate, rels, sets)) {
      return false;
    }
    return true;
  }

  function dfs(idx: number): Rels | null {
    if (++nodes > NODE_LIMIT) return null;
    if (idx >= vars.length) return fullOk() ? rels : null;
    const v = vars[idx];
    if (!v) return null;
    const rel = rels.get(v.field.id);
    if (!rel) return null;
    const key = `${v.field.id}|${v.source}`;
    // Prefer sparser relations (shuffle within each size for variety), so
    // counterexamples come out in minimal form — e.g. one underweight asset
    // with its pending buy, and nothing else.
    const ordered = shuffle(v.options, seed + idx * 131).sort(
      (a, b) => a.length - b.length,
    );
    for (const opt of ordered) {
      rel.set(v.source, new Set(opt));
      assigned.add(key);
      if (partialOk()) {
        const found = dfs(idx + 1);
        if (found) return found;
      }
      assigned.delete(key);
      rel.delete(v.source);
      if (nodes > NODE_LIMIT) return null;
    }
    return null;
  }

  return dfs(0);
}

/** Atom-count combinations for top-level sigs, Alloy `for N` style. */
function countCombinations(model: Model, ascending: boolean): Map<string, number>[] {
  const tops = model.sigs.filter((s) => !s.extendsId);
  const ranges = tops.map((s) => {
    switch (s.mult) {
      case "one":
        return [1];
      case "lone":
        return [0, 1];
      case "some":
        return Array.from({ length: model.scope }, (_, i) => i + 1);
      default:
        return Array.from({ length: model.scope + 1 }, (_, i) => i);
    }
  });
  let combos: number[][] = [[]];
  for (const range of ranges) {
    combos = combos.flatMap((prefix) => range.map((n) => [...prefix, n]));
  }
  const total = (c: number[]) => c.reduce((a, b) => a + b, 0);
  if (ascending) {
    // Check prefers the smallest counterexample (e.g. one underweight asset
    // and no cash at all).
    combos.sort((a, b) => total(a) - total(b));
  } else {
    // Run prefers a full-scope instance, but sigs that only ever appear as
    // the lone/one target of a field (like Cash) stay minimal instead of
    // flooding the graph with unreferenced atoms.
    const primary = tops.map((s) => {
      const owns = model.fields.some((f) => f.ownerId === s.id);
      const setTarget = model.fields.some(
        (f) => f.targetId === s.id && (f.mult === "set" || f.mult === "some"),
      );
      const mentioned = model.fields.some(
        (f) => f.ownerId === s.id || f.targetId === s.id,
      );
      return owns || setTarget || !mentioned;
    });
    const sumWhere = (c: number[], want: boolean) =>
      c.reduce((a, n, i) => (primary[i] === want ? a + n : a), 0);
    combos.sort(
      (a, b) =>
        sumWhere(b, true) - sumWhere(a, true) ||
        sumWhere(a, false) - sumWhere(b, false) ||
        total(b) - total(a),
    );
  }
  return combos.map(
    (c) => new Map(tops.map((s, i) => [s.id, c[i] ?? 0])),
  );
}

function solveWithCounts(
  model: Model,
  mustHold: Constraint[],
  mustViolate: Constraint | null,
  counts: Map<string, number>,
  seed: number,
): Instance | null {
  const sets = atomSets(model, counts);
  const relevant = mustViolate ? [...mustHold, mustViolate] : mustHold;

  // Group fields into components joined by multi-field constraints.
  const parent = new Map<string, string>(model.fields.map((f) => [f.id, f.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    return root;
  };
  for (const c of relevant) {
    const ids = constraintFieldIds(c).filter((id) => parent.has(id));
    const [head, ...tail] = ids;
    if (!head) continue;
    for (const id of tail) parent.set(find(id), find(head));
  }
  const components = new Map<string, Field[]>();
  for (const f of model.fields) {
    const root = find(f.id);
    components.set(root, [...(components.get(root) ?? []), f]);
  }

  const tuples = new Map<string, [string, string][]>();
  for (const fields of components.values()) {
    const fieldIds = new Set(fields.map((f) => f.id));
    const holdHere = mustHold.filter((c) =>
      constraintFieldIds(c).some((id) => fieldIds.has(id)),
    );
    const violateHere =
      mustViolate &&
      constraintFieldIds(mustViolate).some((id) => fieldIds.has(id))
        ? mustViolate
        : null;
    const onlyField = fields.length === 1 ? fields[0] : undefined;
    const allSingle =
      onlyField !== undefined &&
      [...holdHere, ...(violateHere ? [violateHere] : [])].every(
        (c) => constraintFieldIds(c).length === 1,
      );

    let rels: Rels | null;
    if (onlyField && allSingle) {
      const rel = searchRelation(
        {
          field: onlyField,
          mustHold: holdHere.map((c) => c.type),
          mustViolate: violateHere?.type ?? null,
          preferSparse: model.constraints.some(
            (c) =>
              c.kind === "assert" &&
              allConstraintFieldIds(c).includes(onlyField.id),
          ),
        },
        sets.get(onlyField.ownerId) ?? [],
        sets.get(onlyField.targetId) ?? [],
        seed + onlyField.id.length * 17,
      );
      rels = rel ? new Map([[onlyField.id, rel]]) : null;
    } else {
      rels = searchJoint(
        model,
        fields,
        holdHere,
        violateHere,
        sets,
        seed + fields.reduce((a, f) => a + f.id.length, 0) * 17,
      );
    }
    if (!rels) return null;
    for (const field of fields) {
      const rel = rels.get(field.id) ?? new Map();
      const list: [string, string][] = [];
      for (const s of sets.get(field.ownerId) ?? []) {
        for (const t of rel.get(s) ?? []) list.push([s, t]);
      }
      tuples.set(field.id, list);
    }
  }
  return { sets, tuples };
}

/**
 * Find an instance. "run" enforces facts plus pred constraints (asserts are
 * claims to check, not facts — exactly as in Alloy); counterexample search
 * enforces facts and violates the named assert. A named assert may consist
 * of several formulas (e.g. assert NaiveNoDuplicate { buy-side; sell-side });
 * violating any one of them is a counterexample, and the search prefers the
 * smallest atom counts overall, then the earliest formula. Both modes range
 * over atom counts 0..scope per sig.
 */
export function findInstance(
  model: Model,
  mode: "run" | { counterexampleFor: string },
  seed: number,
): Instance | null {
  if (mode === "run") {
    const mustHold = model.constraints.filter((c) => c.kind !== "assert");
    for (const counts of countCombinations(model, false)) {
      const found = solveWithCounts(model, mustHold, null, counts, seed);
      if (found) return found;
    }
    return null;
  }
  const target =
    model.constraints.find((c) => c.id === mode.counterexampleFor) ?? null;
  if (!target) return null;
  const group = target.name
    ? model.constraints.filter(
        (c) => c.kind === "assert" && c.name === target.name,
      )
    : [target];
  const facts = model.constraints.filter((c) => c.kind === "fact");
  for (const counts of countCombinations(model, true)) {
    for (const candidate of group) {
      // `assert { Premise implies Conclusion }`: a counterexample must
      // satisfy the premise and violate the conclusion.
      const premise = hypothesisAsConstraint(candidate);
      const mustHold = premise ? [...facts, premise] : facts;
      const found = solveWithCounts(model, mustHold, candidate, counts, seed);
      if (found) return found;
    }
  }
  return null;
}

// ---------- .als code generation ----------

function fieldRef(model: Model, f: Field): string {
  const owner = model.sigs.find((s) => s.id === f.ownerId);
  return `${owner?.name ?? "?"}.${f.name}`;
}

function constraintToAlloy(c: Constraint, model: Model): string | null {
  if (c.hypothesis) {
    const conclusion = constraintToAlloy(
      { ...c, hypothesis: undefined },
      model,
    );
    if (!conclusion) return null;
    if (c.hypothesis.name) {
      return `${c.hypothesis.name} implies (${conclusion})`;
    }
    const premise = hypothesisAsConstraint(c);
    const premiseBody = premise ? constraintToAlloy(premise, model) : null;
    if (!premiseBody) return null;
    return `(${premiseBody}) implies (${conclusion})`;
  }
  const ids = constraintFieldIds(c);
  const fields = ids
    .map((id) => model.fields.find((x) => x.id === id))
    .filter((f): f is Field => !!f);
  const [f, ...rest] = fields;
  if (!f) return null;
  const owner = model.sigs.find((s) => s.id === f.ownerId);
  const target = model.sigs.find((s) => s.id === f.targetId);
  if (!owner || !target) return null;
  const O = owner.name;
  const T = target.name;
  const fn = f.name;
  switch (c.type) {
    case "noSelf":
      return `all a: ${O} | a not in a.${fn}`;
    case "acyclic":
      return `all a: ${O} | a not in a.^${fn}`;
    case "symmetric":
      return `all a, b: ${O} | b in a.${fn} implies a in b.${fn}`;
    case "transitive":
      return `all a: ${O} | a.${fn}.${fn} in a.${fn}`;
    case "injective":
      return `all disj x, y: ${O} | no (x.${fn} & y.${fn})`;
    case "surjective":
      return `all t: ${T} | some a: ${O} | t in a.${fn}`;
    case "oneRoot":
      return `one a: ${O} | no a.${fn}`;
    case "noTuples":
      return `all a: ${O} | no a.${fn}`;
    case "allHave":
      return `all a: ${O} | some a.${fn}`;
    case "someTuples":
      return `some ${fieldRef(model, f)}`;
    case "disjoint":
      return `no ${fields.map((x) => fieldRef(model, x)).join(" & ")}`;
    case "unionCovers":
      return `${fields.map((x) => fieldRef(model, x)).join(" + ")} = ${T}`;
    case "impliesSome":
      return `(some ${fieldRef(model, f)}) implies (${rest
        .map((x) => `some ${fieldRef(model, x)}`)
        .join(" or ")})`;
    case "intersects":
      return `some ${fields.map((x) => fieldRef(model, x)).join(" & ")}`;
    case "subtractedDisjoint": {
      const second = rest[0];
      if (!second) return null;
      return `no (${fieldRef(model, f)} - ${fieldRef(model, second)}) & ${fieldRef(model, second)}`;
    }
  }
}

/** Group constraints by kind + name, preserving first-seen order. */
function groupConstraints(
  constraints: Constraint[],
  kind: ConstraintKind,
): { name: string | null; items: Constraint[] }[] {
  const groups: { name: string | null; items: Constraint[] }[] = [];
  for (const c of constraints.filter((x) => x.kind === kind)) {
    const existing = c.name
      ? groups.find((g) => g.name === c.name)
      : undefined;
    if (existing) existing.items.push(c);
    else groups.push({ name: c.name ?? null, items: [c] });
  }
  return groups;
}

export function generateAlloy(model: Model, modelName: string): string {
  const lines: string[] = [];
  lines.push(`// ${modelName} — Alloy ビジュアルモデラーで生成`);
  lines.push("");
  const byId = new Map(model.sigs.map((s) => [s.id, s]));
  for (const sig of model.sigs) {
    const multPrefix = sig.mult === "set" ? "" : `${sig.mult} `;
    const abs = sig.abstract ? "abstract " : "";
    const parent = sig.extendsId ? byId.get(sig.extendsId) : undefined;
    const ext = parent ? ` extends ${parent.name}` : "";
    const owned = model.fields.filter((f) => f.ownerId === sig.id);
    if (owned.length === 0) {
      lines.push(`${abs}${multPrefix}sig ${sig.name}${ext} {}`);
    } else {
      // Group fields sharing multiplicity and target: under, over: set Asset
      const decls: { names: string[]; mult: Mult; targetId: string }[] = [];
      for (const f of owned) {
        const g = decls.find(
          (d) => d.mult === f.mult && d.targetId === f.targetId,
        );
        if (g) g.names.push(f.name);
        else decls.push({ names: [f.name], mult: f.mult, targetId: f.targetId });
      }
      lines.push(`${abs}${multPrefix}sig ${sig.name}${ext} {`);
      decls.forEach((d, i) => {
        const t = byId.get(d.targetId);
        const comma = i < decls.length - 1 ? "," : "";
        lines.push(
          `  ${d.names.join(", ")}: ${d.mult} ${t?.name ?? "?"}${comma}`,
        );
      });
      lines.push("}");
    }
    lines.push("");
  }

  const emitBlock = (
    keyword: string,
    name: string,
    items: Constraint[],
  ) => {
    const bodies = items
      .map((c) => constraintToAlloy(c, model))
      .filter((b): b is string => !!b);
    if (bodies.length === 0) return;
    if (bodies.length === 1) {
      lines.push(`${keyword} ${name} { ${bodies[0]} }`);
    } else {
      lines.push(`${keyword} ${name} {`);
      for (const b of bodies) lines.push(`  ${b}`);
      lines.push("}");
    }
  };

  const factGroups = groupConstraints(model.constraints, "fact");
  factGroups.forEach((g, i) => emitBlock("fact", g.name ?? `fact${i + 1}`, g.items));
  if (factGroups.length) lines.push("");

  // Named assert premises become pred definitions (pred ClosedPortfolio …),
  // unless a real pred group already carries that name.
  const predGroups = groupConstraints(model.constraints, "pred");
  const premisePreds: { name: string; items: Constraint[] }[] = [];
  for (const c of model.constraints) {
    const name = c.hypothesis?.name;
    if (!name) continue;
    if (predGroups.some((g) => g.name === name)) continue;
    if (premisePreds.some((g) => g.name === name)) continue;
    const premise = hypothesisAsConstraint(c);
    if (premise) premisePreds.push({ name, items: [premise] });
  }
  premisePreds.forEach((g) => emitBlock("pred", g.name, g.items));
  predGroups.forEach((g, i) => emitBlock("pred", g.name ?? `pred${i + 1}`, g.items));
  if (premisePreds.length || predGroups.length) lines.push("");

  const assertGroups = groupConstraints(model.constraints, "assert");
  assertGroups.forEach((g, i) =>
    emitBlock("assert", g.name ?? `assert${i + 1}`, g.items),
  );
  if (assertGroups.length) lines.push("");

  if (predGroups.length === 0) {
    lines.push("pred show {}");
    lines.push(`run show for ${model.scope}`);
  } else {
    predGroups.forEach((g, i) => {
      lines.push(`run ${g.name ?? `pred${i + 1}`} for ${model.scope}`);
    });
  }
  assertGroups.forEach((g, i) => {
    lines.push(`check ${g.name ?? `assert${i + 1}`} for ${model.scope}`);
  });
  return lines.join("\n");
}

// ---------- starter templates (suggestions the user picks) ----------

let uidCounter = 0;
export function uid(): string {
  uidCounter += 1;
  return `id-${Date.now().toString(36)}-${uidCounter}`;
}

export interface Template {
  name: string;
  description: string;
  build: () => Model;
}

function sig(
  name: string,
  x: number,
  y: number,
  opts: Partial<Sig> = {},
): Sig {
  return {
    id: uid(),
    name,
    mult: "set",
    abstract: false,
    extendsId: null,
    x,
    y,
    ...opts,
  };
}

/**
 * Shared base of the rebalance models: Portfolio/Asset, the under/over/
 * onTarget classification fields, and fact Partition. v1/v2 add Cash on
 * top (rebalanceSkeleton); v3 instead adds pending-order fields.
 */
function rebalanceBase(assetY = 28, portfolioX = 28, assetX = 74) {
  const portfolio = sig("Portfolio", portfolioX, 50, { mult: "one" });
  const asset = sig("Asset", assetX, assetY);
  const field = (name: string, targetId: string, mult: Mult): Field => ({
    id: uid(),
    ownerId: portfolio.id,
    name,
    targetId,
    mult,
  });
  const under = field("under", asset.id, "set");
  const over = field("over", asset.id, "set");
  const onTarget = field("onTarget", asset.id, "set");
  const c = (
    kind: ConstraintKind,
    type: ConstraintType,
    fields: Field[],
    name: string,
    hypothesis?: ConstraintHypothesis,
  ): Constraint => ({
    id: uid(),
    kind,
    type,
    fieldId: fields[0]?.id ?? "",
    fieldIds: fields.map((f) => f.id),
    name,
    ...(hypothesis ? { hypothesis } : {}),
  });
  const premise = (
    name: string,
    type: ConstraintType,
    fields: Field[],
  ): ConstraintHypothesis => ({
    name,
    type,
    fieldId: fields[0]?.id ?? "",
    fieldIds: fields.map((f) => f.id),
  });
  return {
    portfolio,
    asset,
    field,
    under,
    over,
    onTarget,
    c,
    premise,
    // fact Partition: 3分類は重ならず、全資産を覆う
    partition: [
      c("fact", "disjoint", [under, over], "Partition"),
      c("fact", "disjoint", [under, onTarget], "Partition"),
      c("fact", "disjoint", [over, onTarget], "Partition"),
      c("fact", "unionCovers", [under, over, onTarget], "Partition"),
    ],
  };
}

/** v1/v2 skeleton: the shared base plus Cash and the cash field. */
function rebalanceSkeleton() {
  const base = rebalanceBase();
  const cashSig = sig("Cash", 74, 74);
  const cash = base.field("cash", cashSig.id, "lone");
  return {
    sigs: [base.portfolio, base.asset, cashSig],
    fields: [base.under, base.over, base.onTarget, cash],
    under: base.under,
    over: base.over,
    onTarget: base.onTarget,
    cash,
    c: base.c,
    premise: base.premise,
    partition: base.partition,
  };
}

/**
 * リバランス注文生成の不変条件モデル v1。
 * 各資産は不足(under)／超過(over)／目標通り(onTarget)のどれか1つに分類され、
 * 不足を買い超過を売る。現金(cash)は買いの原資になる。
 * assert NoBuyAndSell は成り立ち、BuysAlwaysFunded には
 * 「不足資産だけがあり、超過も現金もない」反例がある。
 */
export function buildRebalanceModel(): Model {
  const s = rebalanceSkeleton();
  return {
    sigs: s.sigs,
    fields: s.fields,
    constraints: [
      ...s.partition,
      // 検査1: 同じ資産を買って売ることはないか
      s.c("assert", "disjoint", [s.under, s.over], "NoBuyAndSell"),
      // 検査2: 買いたい資産があるとき、原資（売却 or 現金）は必ずあるか
      s.c("assert", "impliesSome", [s.under, s.over, s.cash], "BuysAlwaysFunded"),
      // 実行例: 不足と超過が同時にある典型的なリバランス前状態
      s.c("pred", "someTuples", [s.under], "Typical"),
      s.c("pred", "someTuples", [s.over], "Typical"),
    ],
    scope: 4,
  };
}

/**
 * リバランス注文生成モデル v2: v1 の反例（不足だけ・超過なし・現金なし）を
 * 消す前提はどれか、を比べる。
 * 前提A ClosedPortfolio（閉じたポートフォリオ: 不足があるなら超過もある）と
 * 前提B CashBuffer（現金バッファ常時保有）のどちらを置いても
 * 「買いの原資はある」が成り立つことを assert で検査し、
 * v1 の反例そのものは pred Unfunded（前提AもBも満たさない状態）として実行する。
 */
export function buildRebalanceV2Model(): Model {
  const s = rebalanceSkeleton();
  // 結論は共通: 買いたい資産（不足）があるとき、原資（売却 or 現金）がある
  const funded: [ConstraintType, Field[]] = [
    "impliesSome",
    [s.under, s.over, s.cash],
  ];
  return {
    sigs: s.sigs,
    fields: s.fields,
    constraints: [
      ...s.partition,
      // 検査A: 閉じたポートフォリオなら、現金が無くても売却が原資になる
      s.c(
        "assert",
        funded[0],
        funded[1],
        "FundedIfClosed",
        s.premise("ClosedPortfolio", "impliesSome", [s.under, s.over]),
      ),
      // 検査B: 現金バッファが常にあるなら、原資はある（額の十分さは言えない）
      s.c(
        "assert",
        funded[0],
        funded[1],
        "FundedIfCashBuffer",
        s.premise("CashBuffer", "someTuples", [s.cash]),
      ),
      // 実行例: v1 の反例（入金待ち・目標総額が増えた直後に相当）
      s.c("pred", "someTuples", [s.under], "Unfunded"),
      s.c("pred", "noTuples", [s.over], "Unfunded"),
      s.c("pred", "noTuples", [s.cash], "Unfunded"),
    ],
    scope: 4,
  };
}

/**
 * リバランス注文生成モデル v3: 時間方向の論点。
 * 注文を出してから約定するまで保有（under/over/onTarget）は変わらないので、
 * 保有の分類だけから注文を再生成すると、約定待ち（pendingBuy/pendingSell）
 * の注文と同じものをもう一度出してしまう。
 * assert NaiveNoDuplicate（分類だけを見る素朴な生成）には反例があり
 * （最小形: 不足資産1件＋その約定待ち買い注文）、
 * assert GuardedNoDuplicate（約定待ちを差し引く生成）では反例が消える。
 * pred AwaitingFill は「不足資産に約定待ち買い注文がある」状態そのもの。
 * helper pred（naiveBuy/guardedBuy 等）は assert の式に畳み込んである
 * （v1/v2 と同じ扱いで、意味は等価）。
 */
export function buildRebalanceV3Model(): Model {
  // Wider apart than v1/v2 so the five field labels fit between the nodes.
  const base = rebalanceBase(50, 22, 80);
  const pendingBuy = base.field("pendingBuy", base.asset.id, "set");
  const pendingSell = base.field("pendingSell", base.asset.id, "set");
  return {
    sigs: [base.portfolio, base.asset],
    fields: [base.under, base.over, base.onTarget, pendingBuy, pendingSell],
    constraints: [
      ...base.partition,
      // 検査1: 素朴な生成（分類だけ）— 既に約定待ちの資産に再発注しないか
      base.c("assert", "disjoint", [base.under, pendingBuy], "NaiveNoDuplicate"),
      base.c("assert", "disjoint", [base.over, pendingSell], "NaiveNoDuplicate"),
      // 検査2: 約定待ちを差し引く生成 — 差し引いた残りは約定待ちと重ならない
      base.c(
        "assert",
        "subtractedDisjoint",
        [base.under, pendingBuy],
        "GuardedNoDuplicate",
      ),
      base.c(
        "assert",
        "subtractedDisjoint",
        [base.over, pendingSell],
        "GuardedNoDuplicate",
      ),
      // 実行例: 不足資産に約定待ち買い注文がある（約定待ちの）状態
      base.c("pred", "intersects", [base.under, pendingBuy], "AwaitingFill"),
    ],
    scope: 4,
  };
}

export const TEMPLATES: Template[] = [
  {
    name: "リバランス注文生成 v3",
    description:
      "時間方向の論点。約定待ち注文（pendingBuy/pendingSell）がある状態で保有の分類だけから注文を再生成すると二重発注になることを assert NaiveNoDuplicate の反例で示し、約定待ちを差し引く生成（GuardedNoDuplicate）では反例が消えることを検査。run AwaitingFill は不足資産に約定待ち買い注文がある状態を表示します",
    build: buildRebalanceV3Model,
  },
  {
    name: "リバランス注文生成 v2",
    description:
      "v1の反例（不足だけ・超過も現金もなし）を消す前提を比べるモデル。前提A「閉じたポートフォリオ（不足があるなら超過もある）」でも前提B「現金バッファ常時保有」でも買いの原資はあることを assert で検査し、反例そのものは run Unfunded で表示します",
    build: buildRebalanceV2Model,
  },
  {
    name: "リバランス注文生成 v1",
    description:
      "資産を不足／超過／目標通りに分類し、「同じ資産を買って売らない」「買いの原資は必ずあるか」を assert で検査。2つ目には反例（不足だけ・超過も現金もなし）が出ます",
    build: buildRebalanceModel,
  },
  {
    name: "友人関係",
    description: "Person と friend 関係。対称性を fact、自己参照なしを assert にした例",
    build: () => {
      const p = sig("Person", 50, 40);
      const friend: Field = {
        id: uid(),
        ownerId: p.id,
        name: "friend",
        targetId: p.id,
        mult: "set",
      };
      return {
        sigs: [p],
        fields: [friend],
        constraints: [
          { id: uid(), kind: "fact", type: "symmetric", fieldId: friend.id },
          { id: uid(), kind: "assert", type: "noSelf", fieldId: friend.id },
        ],
        scope: 3,
      };
    },
  },
  {
    name: "ファイルシステム",
    description: "Dir が Dir を含む階層構造。循環しないことを fact にした例",
    build: () => {
      const dir = sig("Dir", 32, 38);
      const file = sig("File", 70, 62);
      const contents: Field = {
        id: uid(),
        ownerId: dir.id,
        name: "contents",
        targetId: dir.id,
        mult: "set",
      };
      const files: Field = {
        id: uid(),
        ownerId: dir.id,
        name: "files",
        targetId: file.id,
        mult: "set",
      };
      return {
        sigs: [dir, file],
        fields: [contents, files],
        constraints: [
          { id: uid(), kind: "fact", type: "acyclic", fieldId: contents.id },
        ],
        scope: 3,
      };
    },
  },
  {
    name: "本と著者",
    description: "Book は著者を1人以上持ち、全ての Person がどこかの著者になる例",
    build: () => {
      const book = sig("Book", 30, 42);
      const person = sig("Person", 72, 42);
      const authors: Field = {
        id: uid(),
        ownerId: book.id,
        name: "authors",
        targetId: person.id,
        mult: "some",
      };
      return {
        sigs: [book, person],
        fields: [authors],
        constraints: [
          { id: uid(), kind: "fact", type: "surjective", fieldId: authors.id },
        ],
        scope: 3,
      };
    },
  },
  {
    name: "家系図",
    description: "Person の parent 関係（最大1人）。循環しない家系の例",
    build: () => {
      const p = sig("Person", 50, 40);
      const parent: Field = {
        id: uid(),
        ownerId: p.id,
        name: "parent",
        targetId: p.id,
        mult: "lone",
      };
      return {
        sigs: [p],
        fields: [parent],
        constraints: [
          { id: uid(), kind: "fact", type: "acyclic", fieldId: parent.id },
          { id: uid(), kind: "fact", type: "noSelf", fieldId: parent.id },
        ],
        scope: 3,
      };
    },
  },
];

export function blankModel(): Model {
  const a = sig("Person", 50, 42);
  return { sigs: [a], fields: [], constraints: [], scope: 3 };
}

export const SIG_NAME_SUGGESTIONS = [
  "Person",
  "Book",
  "Course",
  "Node",
  "File",
  "Dir",
  "User",
  "Group",
  "Order",
  "Item",
  "Room",
  "Event",
  "Portfolio",
  "Asset",
  "Cash",
];
export const FIELD_NAME_SUGGESTIONS = [
  "rel",
  "link",
  "parent",
  "child",
  "friend",
  "member",
  "owner",
  "ref",
  "next",
  "contains",
  "under",
  "over",
  "onTarget",
  "cash",
  "pendingBuy",
  "pendingSell",
];
export const SIG_COLORS = [
  "#0f766e",
  "#b45309",
  "#1d4ed8",
  "#be185d",
  "#65a30d",
  "#7c2d12",
  "#0369a1",
  "#a16207",
];
