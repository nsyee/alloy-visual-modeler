// Alloy model types, .als code generation, and a small-scope instance solver.
//
// The solver is a bounded backtracking search (scope 1–4 per sig). It is NOT
// the real Alloy Analyzer/Kodkod — the UI labels it as such. All constraint
// templates are single-field, so each field's relation can be searched
// independently while checking that field's fact/assert constraints.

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
  | "allHave";

export interface Constraint {
  id: string;
  kind: "fact" | "assert";
  type: ConstraintType;
  fieldId: string;
}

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
];

export function applicableConstraints(f: Field): ConstraintType[] {
  return f.ownerId === f.targetId
    ? [...SELF_ONLY, ...ANY_FIELD]
    : [...ANY_FIELD];
}

// ---------- atom sets (hierarchy aware) ----------

export function atomSets(model: Model): Map<string, string[]> {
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
    const n = sig.mult === "one" || sig.mult === "lone" ? 1 : model.scope;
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
    const opts = shuffle(options, seed + idx * 131);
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

export function findInstance(
  model: Model,
  mode: "run" | { counterexampleFor: string },
  seed: number,
): Instance | null {
  const sets = atomSets(model);
  const tuples = new Map<string, [string, string][]>();

  for (const field of model.fields) {
    const sources = sets.get(field.ownerId) ?? [];
    const targets = sets.get(field.targetId) ?? [];
    const facts = model.constraints
      .filter((c) => c.fieldId === field.id && c.kind === "fact")
      .map((c) => c.type);
    let mustHold = facts;
    let mustViolate: ConstraintType | null = null;
    if (mode === "run") {
      mustHold = [
        ...facts,
        ...model.constraints
          .filter((c) => c.fieldId === field.id && c.kind === "assert")
          .map((c) => c.type),
      ];
    } else if (mode.counterexampleFor) {
      const target = model.constraints.find((c) => c.id === mode.counterexampleFor);
      if (target && target.fieldId === field.id) mustViolate = target.type;
    }
    const rel = searchRelation(
      { field, mustHold, mustViolate },
      sources,
      targets,
      seed + field.id.length * 17,
    );
    if (!rel) return null;
    const list: [string, string][] = [];
    for (const s of sources) {
      for (const t of rel.get(s) ?? []) list.push([s, t]);
    }
    tuples.set(field.id, list);
  }
  return { sets, tuples };
}

// ---------- .als code generation ----------

function constraintToAlloy(c: Constraint, model: Model): string | null {
  const f = model.fields.find((x) => x.id === c.fieldId);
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
  }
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
      lines.push(`${abs}${multPrefix}sig ${sig.name}${ext} {`);
      owned.forEach((f, i) => {
        const t = byId.get(f.targetId);
        const comma = i < owned.length - 1 ? "," : "";
        lines.push(`  ${f.name}: ${f.mult} ${t?.name ?? "?"}${comma}`);
      });
      lines.push("}");
    }
    lines.push("");
  }
  const facts = model.constraints.filter((c) => c.kind === "fact");
  facts.forEach((c, i) => {
    const body = constraintToAlloy(c, model);
    if (!body) return;
    lines.push(`fact fact${i + 1} { ${body} }`);
  });
  if (facts.length) lines.push("");
  const asserts = model.constraints.filter((c) => c.kind === "assert");
  asserts.forEach((c, i) => {
    const body = constraintToAlloy(c, model);
    if (!body) return;
    lines.push(`assert assert${i + 1} { ${body} }`);
  });
  if (asserts.length) lines.push("");
  lines.push("pred show {}");
  lines.push(`run show for ${model.scope}`);
  asserts.forEach((_, i) => {
    lines.push(`check assert${i + 1} for ${model.scope}`);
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

export const TEMPLATES: Template[] = [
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
