import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api } from "./api";
import type { Actions } from "../../server/src/actions";
import {
ANY_FIELD,
CONSTRAINT_LABELS,
FIELD_NAME_SUGGESTIONS,
MULTI_FIELD_TYPES,
SIG_COLORS,
SIG_NAME_SUGGESTIONS,
TEMPLATES,
allConstraintFieldIds,
applicableConstraints,
atomHomeSig,
blankModel,
buildRebalanceV3Model,
constraintDescription,
constraintShapeValid,
findInstance,
generateAlloy,
uid,
type Constraint,
type ConstraintKind,
type ConstraintType,
type Field,
type Instance,
type Model,
type Mult,
type Sig,
} from "./alloy";

const FIELDS = actionFields<typeof Actions>();

type Tab = "model" | "constraints" | "code" | "run";

const MULTS: { value: Mult; label: string; hint: string }[] = [
  { value: "set", label: "set", hint: "0個以上" },
  { value: "one", label: "one", hint: "ちょうど1" },
  { value: "lone", label: "lone", hint: "0か1" },
  { value: "some", label: "some", hint: "1個以上" },
];

function sigColor(model: Model, sigId: string): string {
  const idx = model.sigs.findIndex((s) => s.id === sigId);
  return SIG_COLORS[(idx < 0 ? 0 : idx) % SIG_COLORS.length] ?? "#0f766e";
}

function fieldLabel(model: Model, f: Field): string {
  const o = model.sigs.find((s) => s.id === f.ownerId);
  const t = model.sigs.find((s) => s.id === f.targetId);
  return `${o?.name ?? "?"}.${f.name} → ${t?.name ?? "?"}`;
}

/**
 * Group assert formulas by name: `assert NaiveNoDuplicate { buy; sell }`
 * is one claim checked once (a counterexample violates either formula).
 * Unnamed asserts stay singletons.
 */
interface AssertGroup {
  key: string;
  name: string | null;
  constraints: Constraint[];
}

function groupAsserts(constraints: Constraint[]): AssertGroup[] {
  const groups: AssertGroup[] = [];
  for (const c of constraints.filter((x) => x.kind === "assert")) {
    const existing = c.name
      ? groups.find((g) => g.name === c.name)
      : undefined;
    if (existing) existing.constraints.push(c);
    else
      groups.push({
        key: c.name ?? c.id,
        name: c.name ?? null,
        constraints: [c],
      });
  }
  return groups;
}

interface CheckResult {
  group: AssertGroup;
  counterexample: Instance | null;
}

function runChecks(model: Model, seed: number): CheckResult[] {
  return groupAsserts(model.constraints).map((group) => ({
    group,
    counterexample: group.constraints[0]
      ? findInstance(
          model,
          { counterexampleFor: group.constraints[0].id },
          seed,
        )
      : null,
  }));
}

// ---------------- Canvas ----------------

function Canvas({
  model,
  selectedId,
  onSelect,
  onMove,
}: {
  model: Model;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onMove: (id: string, x: number, y: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);

  const pos = (s: Sig) => ({ x: s.x, y: s.y });

  // Parallel edges between the same pair (e.g. under/over/onTarget) get
  // staggered curves so they don't draw on top of each other.
  const parallelOffset = (f: Field): number => {
    const group = model.fields.filter(
      (x) => x.ownerId === f.ownerId && x.targetId === f.targetId,
    );
    const idx = group.findIndex((x) => x.id === f.id);
    return (idx - (group.length - 1) / 2) * 7;
  };

  const handlePointer = (e: React.PointerEvent, sig: Sig) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (e.type === "pointerdown") {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      drag.current = {
        id: sig.id,
        dx: ((e.clientX - rect.left) / rect.width) * 100 - sig.x,
        dy: ((e.clientY - rect.top) / rect.height) * 100 - sig.y,
      };
      onSelect(sig.id);
    } else if (e.type === "pointermove" && drag.current?.id === sig.id) {
      const x = Math.min(
        94,
        Math.max(6, ((e.clientX - rect.left) / rect.width) * 100 - drag.current.dx),
      );
      const y = Math.min(
        92,
        Math.max(8, ((e.clientY - rect.top) / rect.height) * 100 - drag.current.dy),
      );
      onMove(sig.id, x, y);
    } else if (e.type === "pointerup" || e.type === "pointercancel") {
      drag.current = null;
    }
  };

  return (
    <div
      ref={ref}
      className="relative h-[340px] w-full touch-none overflow-hidden rounded-xl border border-[var(--border)]"
      style={{
        backgroundColor: "var(--surface)",
        backgroundImage:
          "linear-gradient(var(--border) 1px, transparent 1px), linear-gradient(90deg, var(--border) 1px, transparent 1px)",
        backgroundSize: "24px 24px",
      }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onSelect(null);
      }}
      role="application"
      aria-label="モデルキャンバス。sigノードをドラッグで移動、タップで選択"
    >
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <marker
            id="arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--dim)" />
          </marker>
        </defs>
        {model.sigs
          .filter((s) => s.extendsId)
          .map((s) => {
            const parent = model.sigs.find((p) => p.id === s.extendsId);
            if (!parent) return null;
            const a = pos(s);
            const b = pos(parent);
            return (
              <line
                key={`ext-${s.id}`}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke="var(--dim)"
                strokeWidth="0.5"
                strokeDasharray="2 1.6"
                vectorEffect="non-scaling-stroke"
                style={{ strokeWidth: 1.4 }}
              />
            );
          })}
        {model.fields.map((f) => {
          const o = model.sigs.find((s) => s.id === f.ownerId);
          const t = model.sigs.find((s) => s.id === f.targetId);
          if (!o || !t) return null;
          const a = pos(o);
          const b = pos(t);
          if (f.ownerId === f.targetId) {
            return (
              <path
                key={f.id}
                d={`M ${a.x - 3} ${a.y - 4} C ${a.x - 9} ${a.y - 13}, ${a.x + 9} ${a.y - 13}, ${a.x + 3} ${a.y - 4}`}
                fill="none"
                stroke={sigColor(model, f.ownerId)}
                strokeWidth="1.4"
                vectorEffect="non-scaling-stroke"
                markerEnd="url(#arrow)"
              />
            );
          }
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2 - 4 + parallelOffset(f);
          return (
            <g key={f.id}>
              <path
                d={`M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`}
                fill="none"
                stroke={sigColor(model, f.ownerId)}
                strokeWidth="1.4"
                vectorEffect="non-scaling-stroke"
                markerEnd="url(#arrow)"
              />
            </g>
          );
        })}
      </svg>
      {model.fields.map((f) => {
        const o = model.sigs.find((s) => s.id === f.ownerId);
        const t = model.sigs.find((s) => s.id === f.targetId);
        if (!o || !t || f.ownerId === f.targetId) return null;
        return (
          <span
            key={`lbl-${f.id}`}
            className="pointer-events-none absolute rounded bg-[var(--surface)] px-1 font-mono text-[10px] text-[var(--dim)]"
            style={{
              left: `${(o.x + t.x) / 2}%`,
              top: `${(o.y + t.y) / 2 - 6 + parallelOffset(f) / 2}%`,
              transform: "translate(-50%,-50%)",
            }}
          >
            {f.name}
          </span>
        );
      })}
      {model.sigs.map((s) => {
        const fields = model.fields.filter((f) => f.ownerId === s.id);
        const selected = s.id === selectedId;
        return (
          <div
            key={s.id}
            role="button"
            aria-label={`sig ${s.name}${selected ? "（選択中）" : ""}`}
            aria-pressed={selected}
            tabIndex={0}
            className="absolute flex min-w-[86px] cursor-grab flex-col items-center rounded-lg border-2 px-2.5 py-1.5 shadow-sm select-none"
            style={{
              left: `${s.x}%`,
              top: `${s.y}%`,
              transform: "translate(-50%,-50%)",
              borderColor: selected ? "var(--accent)" : sigColor(model, s.id),
              backgroundColor: "var(--bg)",
              touchAction: "none",
            }}
            onPointerDown={(e) => handlePointer(e, s)}
            onPointerMove={(e) => handlePointer(e, s)}
            onPointerUp={(e) => handlePointer(e, s)}
            onPointerCancel={(e) => handlePointer(e, s)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") onSelect(s.id);
            }}
          >
            <span className="font-mono text-sm font-bold text-[var(--text)]">
              {s.abstract ? "«abstract» " : ""}
              {s.mult !== "set" ? `${s.mult} ` : ""}
              {s.name}
            </span>
            {fields.length > 0 && (
              <span className="mt-0.5 font-mono text-[10px] leading-tight whitespace-pre-line text-[var(--dim)]">
                {fields.map((f) => `${f.name}: ${f.mult} …`).join("\n")}
              </span>
            )}
          </div>
        );
      })}
      {model.sigs.length === 0 && (
        <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-[var(--dim)]">
          まだ sig がありません。下の「＋ sig を追加」から始めましょう。
        </p>
      )}
    </div>
  );
}

// ---------------- small UI pieces ----------------

function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium text-[var(--dim)]">{label}</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
            className={`min-h-[36px] rounded-full border px-3 py-1.5 font-mono text-sm ${
              value === o.value
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------- instance graph ----------------

function InstanceGraph({
  model,
  instance,
}: {
  model: Model;
  instance: Instance;
}) {
  const atoms: string[] = [];
  for (const sig of model.sigs) {
    if (sig.extendsId) continue;
    for (const a of instance.sets.get(sig.id) ?? []) {
      if (!atoms.includes(a)) atoms.push(a);
    }
  }
  const cx = 150;
  const cy = 150;
  const r = atoms.length <= 1 ? 0 : 105;
  const point = (atom: string) => {
    const i = atoms.indexOf(atom);
    const ang = (2 * Math.PI * i) / Math.max(1, atoms.length) - Math.PI / 2;
    return { x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) };
  };
  const edgeColors = ["#0f766e", "#b45309", "#1d4ed8", "#be185d", "#65a30d"];

  return (
    <div>
      <svg
        viewBox="0 0 300 300"
        className="mx-auto w-full max-w-[340px]"
        role="img"
        aria-label="見つかったインスタンスの関係グラフ"
      >
        <defs>
          <marker
            id="i-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--dim)" />
          </marker>
        </defs>
        {model.fields.map((f, fi) => {
          const color = edgeColors[fi % edgeColors.length] ?? "#0f766e";
          return (instance.tuples.get(f.id) ?? []).map(([s, t], i) => {
            const a = point(s);
            const b = point(t);
            if (s === t) {
              return (
                <path
                  key={`${f.id}-${i}`}
                  d={`M ${a.x - 8} ${a.y - 10} C ${a.x - 22} ${a.y - 30}, ${a.x + 22} ${a.y - 30}, ${a.x + 8} ${a.y - 10}`}
                  fill="none"
                  stroke={color}
                  strokeWidth="1.6"
                  markerEnd="url(#i-arrow)"
                />
              );
            }
            const mx = (a.x + b.x) / 2 + (cy - (a.y + b.y) / 2) * 0.18;
            const my = (a.y + b.y) / 2 - (cx - (a.x + b.x) / 2) * 0.18;
            return (
              <path
                key={`${f.id}-${i}`}
                d={`M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`}
                fill="none"
                stroke={color}
                strokeWidth="1.6"
                markerEnd="url(#i-arrow)"
              />
            );
          });
        })}
        {atoms.map((atom) => {
          const p = point(atom);
          const home = atomHomeSig(model, instance.sets, atom);
          const color = home ? sigColor(model, home.id) : "#64748b";
          return (
            <g key={atom}>
              <circle cx={p.x} cy={p.y} r="25" fill={color} opacity="0.92" />
              <text
                x={p.x}
                y={p.y + 3}
                textAnchor="middle"
                fontSize={atom.length > 8 ? 6.8 : 8.5}
                fill="#fff"
                fontFamily="ui-monospace, monospace"
              >
                {atom}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex flex-wrap justify-center gap-x-3 gap-y-1">
        {model.sigs.map((s) => (
          <span key={s.id} className="flex items-center gap-1 text-xs text-[var(--dim)]">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: sigColor(model, s.id) }}
            />
            {s.name}: {(instance.sets.get(s.id) ?? []).join(", ") || "（なし）"}
          </span>
        ))}
      </div>
      {model.fields.map((f, fi) => {
        const tuples = instance.tuples.get(f.id) ?? [];
        return (
          <p key={f.id} className="mt-2 font-mono text-xs break-all text-[var(--text)]">
            <span style={{ color: edgeColors[fi % edgeColors.length] }}>■</span>{" "}
            {fieldLabel(model, f)} ={" "}
            {tuples.length
              ? tuples.map(([s, t]) => `${s}→${t}`).join(", ")
              : "（関係なし）"}
          </p>
        );
      })}
    </div>
  );
}

// ---------------- main app ----------------

export function App() {
  const queryClient = useQueryClient();
  // Open on the rebalance v3 model with run AwaitingFill + both assert
  // checks already executed, so the contrast (naive generation duplicates
  // a pending order; subtracting pending orders removes the counterexample)
  // is visible immediately. The v1/v2 models stay one tap away in templates.
  const [boot] = useState(() => {
    const m = buildRebalanceV3Model();
    return {
      model: m,
      run: findInstance(m, "run", 1),
      checks: runChecks(m, 1),
    };
  });
  const [model, setModel] = useState<Model>(boot.model);
  const [tab, setTab] = useState<Tab>("run");
  const [selectedSigId, setSelectedSigId] = useState<string | null>(
    () => null,
  );
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null);
  const [modelName, setModelName] = useState("リバランス注文生成 v3");
  const [savedId, setSavedId] = useState<number | null>(null);
  const [panel, setPanel] = useState<"none" | "library" | "templates">("none");
  const [seed, setSeed] = useState(1);
  const [runResult, setRunResult] = useState<{
    status: "idle" | "sat" | "unsat";
    instance: Instance | null;
  }>(
    boot.run
      ? { status: "sat", instance: boot.run }
      : { status: "unsat", instance: null },
  );
  const [checkResults, setCheckResults] = useState<CheckResult[] | null>(
    boot.checks,
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [newConstraintFieldId, setNewConstraintFieldId] = useState<string>("");
  const [newConstraintType, setNewConstraintType] =
    useState<ConstraintType>("noSelf");
  const [newConstraintKind, setNewConstraintKind] =
    useState<ConstraintKind>("fact");
  const [newConstraintExtraIds, setNewConstraintExtraIds] = useState<string[]>(
    [],
  );

  const saved = useQuery({
    queryKey: ["models"],
    queryFn: () => api.listModels({}),
  });

  const saveMutation = useMutation({
    mutationFn: async () =>
      await api.saveModel({
        ...(savedId ? { id: savedId } : {}),
        name: modelName.trim() || "無題のモデル",
        data: JSON.stringify(model),
      }),
    onSuccess: (res) => {
      setSavedId(res.id);
      setNotice("保存しました");
      void queryClient.invalidateQueries({ queryKey: ["models"] });
    },
    onError: (error) => setNotice(`保存に失敗しました: ${error.message}`),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => await api.deleteModel({ id }),
    onSuccess: (_res, id) => {
      if (id === savedId) setSavedId(null);
      void queryClient.invalidateQueries({ queryKey: ["models"] });
    },
  });

  const code = useMemo(
    () => generateAlloy(model, modelName),
    [model, modelName],
  );

  const selectedSig = model.sigs.find((s) => s.id === selectedSigId) ?? null;
  const selectedField =
    model.fields.find((f) => f.id === selectedFieldId) ?? null;
  const asserts = model.constraints.filter((c) => c.kind === "assert");
  const predName =
    model.constraints.find((c) => c.kind === "pred" && c.name)?.name ?? null;

  // ----- model mutations (local) -----
  const touch = (m: Model) => {
    setModel(m);
    setRunResult({ status: "idle", instance: null });
    setCheckResults(null);
  };

  const addSig = () => {
    const usedNames = new Set(model.sigs.map((s) => s.name));
    const base =
      SIG_NAME_SUGGESTIONS.find((n) => !usedNames.has(n)) ??
      `Sig${model.sigs.length + 1}`;
    const s: Sig = {
      id: uid(),
      name: base,
      mult: "set",
      abstract: false,
      extendsId: null,
      x: 20 + ((model.sigs.length * 27) % 60),
      y: 25 + ((model.sigs.length * 31) % 55),
    };
    touch({ ...model, sigs: [...model.sigs, s] });
    setSelectedSigId(s.id);
  };

  const updateSig = (id: string, patch: Partial<Sig>) => {
    touch({
      ...model,
      sigs: model.sigs.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    });
  };

  const deleteSig = (id: string) => {
    const fieldIds = new Set(
      model.fields
        .filter((f) => f.ownerId === id || f.targetId === id)
        .map((f) => f.id),
    );
    touch({
      ...model,
      sigs: model.sigs
        .filter((s) => s.id !== id)
        .map((s) => (s.extendsId === id ? { ...s, extendsId: null } : s)),
      fields: model.fields.filter((f) => !fieldIds.has(f.id)),
      constraints: model.constraints.filter(
        (c) => !allConstraintFieldIds(c).some((id) => fieldIds.has(id)),
      ),
    });
    setSelectedSigId(null);
    setSelectedFieldId(null);
  };

  const addField = (ownerId: string) => {
    const owner = model.sigs.find((s) => s.id === ownerId);
    if (!owner) return;
    const used = new Set(
      model.fields.filter((f) => f.ownerId === ownerId).map((f) => f.name),
    );
    const name =
      FIELD_NAME_SUGGESTIONS.find((n) => !used.has(n)) ??
      `rel${model.fields.length + 1}`;
    const f: Field = {
      id: uid(),
      ownerId,
      name,
      targetId: ownerId,
      mult: "set",
    };
    touch({ ...model, fields: [...model.fields, f] });
    setSelectedFieldId(f.id);
  };

  const updateField = (id: string, patch: Partial<Field>) => {
    const fields = model.fields.map((f) =>
      f.id === id ? { ...f, ...patch } : f,
    );
    touch({
      ...model,
      fields,
      // drop constraints (or premises) that no longer fit the fields' shape
      constraints: model.constraints.filter(
        (c) =>
          !allConstraintFieldIds(c).includes(id) ||
          constraintShapeValid(c, fields),
      ),
    });
  };

  const deleteField = (id: string) => {
    touch({
      ...model,
      fields: model.fields.filter((f) => f.id !== id),
      constraints: model.constraints.filter(
        (c) => !allConstraintFieldIds(c).includes(id),
      ),
    });
    setSelectedFieldId(null);
  };

  const addConstraint = () => {
    const fieldId = newConstraintFieldId || model.fields[0]?.id || "";
    const f = model.fields.find((x) => x.id === fieldId);
    if (!f) return;
    const applicable = applicableConstraints(f, model.fields);
    const type = applicable.includes(newConstraintType)
      ? newConstraintType
      : (applicable[0] ?? "noTuples");
    let fieldIds = [fieldId];
    if (MULTI_FIELD_TYPES.includes(type)) {
      const extras = newConstraintExtraIds.filter((id) => {
        const x = model.fields.find((y) => y.id === id);
        if (!x || x.id === fieldId || x.ownerId !== f.ownerId) return false;
        return type === "impliesSome" || x.targetId === f.targetId;
      });
      if (extras.length === 0) {
        setNotice("相手のフィールドを1つ以上選んでください");
        return;
      }
      const singlePartner =
        type === "disjoint" ||
        type === "intersects" ||
        type === "subtractedDisjoint";
      fieldIds = [fieldId, ...(singlePartner ? extras.slice(0, 1) : extras)];
    }
    const c: Constraint = {
      id: uid(),
      kind: newConstraintKind,
      type,
      fieldId,
      fieldIds,
    };
    touch({ ...model, constraints: [...model.constraints, c] });
    setNotice("制約を追加しました");
  };

  const loadTemplate = (t: (typeof TEMPLATES)[number]) => {
    const m = t.build();
    touch(m);
    setModelName(t.name);
    setSavedId(null);
    setSelectedSigId(m.sigs[0]?.id ?? null);
    setSelectedFieldId(null);
    setPanel("none");
    setNotice(`テンプレート「${t.name}」を読み込みました（編集して自分のモデルにできます）`);
  };

  const loadSaved = async (id: number, name: string) => {
    try {
      const res = await api.loadModel({ id });
      const parsed = JSON.parse(res.data) as Model;
      touch(parsed);
      setModelName(name);
      setSavedId(id);
      setSelectedSigId(parsed.sigs[0]?.id ?? null);
      setPanel("none");
      setNotice(`「${name}」を開きました`);
    } catch {
      setNotice("読み込みに失敗しました");
    }
  };

  const runSearch = (nextSeed: number) => {
    const inst = findInstance(model, "run", nextSeed);
    setSeed(nextSeed);
    setRunResult(
      inst
        ? { status: "sat", instance: inst }
        : { status: "unsat", instance: null },
    );
  };

  const runCheck = () => {
    setCheckResults(runChecks(model, seed));
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setNotice("Alloyコードをコピーしました");
    } catch {
      setNotice("コピーできませんでした。コードを長押しで選択してください");
    }
  };

  const downloadCode = () => {
    const blob = new Blob([code], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${modelName.trim() || "model"}.als`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const constraintFieldOptions = model.fields;
  const activeConstraintField =
    constraintFieldOptions.find((f) => f.id === newConstraintFieldId) ??
    constraintFieldOptions[0];
  const activeConstraintTypes = activeConstraintField
    ? applicableConstraints(activeConstraintField, model.fields)
    : [];
  const activeConstraintType = activeConstraintTypes.includes(
    newConstraintType,
  )
    ? newConstraintType
    : (activeConstraintTypes[0] ?? "noTuples");
  const extraFieldCandidates = activeConstraintField
    ? model.fields.filter(
        (x) =>
          x.id !== activeConstraintField.id &&
          x.ownerId === activeConstraintField.ownerId &&
          (activeConstraintType === "impliesSome" ||
            x.targetId === activeConstraintField.targetId),
      )
    : [];
  const singlePartnerType =
    activeConstraintType === "disjoint" ||
    activeConstraintType === "intersects" ||
    activeConstraintType === "subtractedDisjoint";

  return (
    <div className="min-h-screen bg-[var(--bg)] pb-24">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto max-w-3xl px-4">
        {/* name + save row */}
        <div className="flex items-center gap-2 pt-4">
          <label className="sr-only" htmlFor="model-name">
            モデル名
          </label>
          <input
            {...FIELDS.saveModel.name}
            id="model-name"
            value={modelName}
            onChange={(e) => setModelName(e.target.value)}
            className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-base font-medium text-[var(--text)]"
          />
          <button
            type="button"
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            className="min-h-[40px] shrink-0 rounded-lg bg-[var(--accent)] px-4 font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            保存
          </button>
          <button
            type="button"
            aria-expanded={panel === "library"}
            onClick={() => setPanel(panel === "library" ? "none" : "library")}
            className="min-h-[40px] shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-[var(--text)]"
          >
            一覧
          </button>
          <button
            type="button"
            aria-expanded={panel === "templates"}
            onClick={() =>
              setPanel(panel === "templates" ? "none" : "templates")
            }
            className="min-h-[40px] shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-[var(--text)]"
          >
            テンプレ
          </button>
        </div>

        {notice && (
          <p
            role="status"
            className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]"
          >
            {notice}
            <button
              type="button"
              aria-label="お知らせを閉じる"
              className="ml-2 px-2 text-[var(--dim)]"
              onClick={() => setNotice(null)}
            >
              ✕
            </button>
          </p>
        )}

        {panel === "library" && (
          <section aria-label="保存済みモデル" className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            {saved.isPending && <p className="text-sm text-[var(--dim)]">読み込み中…</p>}
            {saved.data && saved.data.models.length === 0 && (
              <p className="text-sm text-[var(--dim)]">
                保存済みモデルはまだありません。「保存」でこのモデルを残せます。
              </p>
            )}
            <ul className="divide-y divide-[var(--border)]">
              {(saved.data?.models ?? []).map((m) => (
                <li key={m.id} className="flex items-center gap-2 py-2">
                  <button
                    type="button"
                    onClick={() => void loadSaved(m.id, m.name)}
                    className="min-h-[36px] flex-1 text-left font-medium text-[var(--text)]"
                  >
                    {m.name}
                    <span className="block text-xs font-normal text-[var(--dim)]">
                      {new Date(m.updated_at).toLocaleString("ja-JP")}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`「${m.name}」を削除`}
                    onClick={() => deleteMutation.mutate(m.id)}
                    className="min-h-[36px] rounded-lg border border-[var(--border)] px-3 text-sm text-[var(--text)]"
                  >
                    削除
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => {
                touch(blankModel());
                setModelName("マイ・モデル");
                setSavedId(null);
                setSelectedSigId(null);
                setPanel("none");
              }}
              className="mt-2 min-h-[40px] w-full rounded-lg border border-dashed border-[var(--border)] text-sm text-[var(--text)]"
            >
              ＋ 新規モデル（空）
            </button>
          </section>
        )}

        {panel === "templates" && (
          <section aria-label="テンプレート" className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <p className="text-xs text-[var(--dim)]">
              お手本モデルです。選ぶとエディタに読み込まれ、そのまま書き換えて自分のモデルにできます。
            </p>
            <ul className="mt-2 space-y-2">
              {TEMPLATES.map((t) => (
                <li key={t.name}>
                  <button
                    type="button"
                    onClick={() => loadTemplate(t)}
                    className="min-h-[44px] w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-left"
                  >
                    <span className="font-medium text-[var(--text)]">{t.name}</span>
                    <span className="block text-xs text-[var(--dim)]">{t.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* ---------- MODEL TAB ---------- */}
        {tab === "model" && (
          <section aria-label="モデル編集" className="mt-4">
            <Canvas
              model={model}
              selectedId={selectedSigId}
              onSelect={(id) => {
                setSelectedSigId(id);
                if (!id) setSelectedFieldId(null);
              }}
              onMove={(id, x, y) =>
                setModel((m) => ({
                  ...m,
                  sigs: m.sigs.map((s) => (s.id === id ? { ...s, x, y } : s)),
                }))
              }
            />
            <p className="mt-1.5 text-xs text-[var(--dim)]">
              ノードはドラッグで移動、タップで選択。破線は extends（継承）、矢印はフィールド（関係）です。
            </p>
            <button
              type="button"
              onClick={addSig}
              className="mt-2 min-h-[44px] w-full rounded-lg bg-[var(--accent)] font-medium text-[var(--on-accent)]"
            >
              ＋ sig を追加
            </button>

            {selectedSig && (
              <div className="mt-4 space-y-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <div>
                  <label
                    htmlFor="sig-name"
                    className="mb-1.5 block text-xs font-medium text-[var(--dim)]"
                  >
                    sig 名（名前だけは文字入力です）
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="sig-name"
                      value={selectedSig.name}
                      onChange={(e) =>
                        updateSig(selectedSig.id, {
                          name: e.target.value.replace(/[^A-Za-z0-9_]/g, "") || selectedSig.name,
                        })
                      }
                      className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 font-mono text-[var(--text)]"
                    />
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="sig名の候補">
                    {SIG_NAME_SUGGESTIONS.filter(
                      (n) => !model.sigs.some((s) => s.name === n),
                    )
                      .slice(0, 6)
                      .map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => updateSig(selectedSig.id, { name: n })}
                          className="min-h-[32px] rounded-full border border-[var(--border)] px-2.5 font-mono text-xs text-[var(--text)]"
                        >
                          {n}
                        </button>
                      ))}
                  </div>
                </div>

                <Chips
                  label="sig の多重度（アトムの個数）"
                  options={MULTS.map((m) => ({ value: m.value, label: `${m.label}（${m.hint}）` }))}
                  value={selectedSig.mult}
                  onChange={(v) => updateSig(selectedSig.id, { mult: v })}
                />

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={selectedSig.abstract}
                    onClick={() =>
                      updateSig(selectedSig.id, { abstract: !selectedSig.abstract })
                    }
                    className={`min-h-[36px] rounded-full border px-3 text-sm ${
                      selectedSig.abstract
                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                        : "border-[var(--border)] text-[var(--text)]"
                    }`}
                  >
                    abstract（抽象）
                  </button>
                  <span className="text-xs text-[var(--dim)]">
                    抽象 sig は子 sig の集まりとしてだけ存在します
                  </span>
                </div>

                <Chips
                  label="extends（継承元）"
                  options={[
                    { value: "", label: "なし" },
                    ...model.sigs
                      .filter((s) => s.id !== selectedSig.id)
                      .map((s) => ({ value: s.id, label: s.name })),
                  ]}
                  value={selectedSig.extendsId ?? ""}
                  onChange={(v) =>
                    updateSig(selectedSig.id, { extendsId: v || null })
                  }
                />

                <div>
                  <p className="mb-1.5 text-xs font-medium text-[var(--dim)]">
                    フィールド（関係）
                  </p>
                  <ul className="space-y-1.5">
                    {model.fields
                      .filter((f) => f.ownerId === selectedSig.id)
                      .map((f) => (
                        <li key={f.id}>
                          <button
                            type="button"
                            aria-pressed={selectedFieldId === f.id}
                            onClick={() => setSelectedFieldId(f.id)}
                            className={`min-h-[40px] w-full rounded-lg border px-3 text-left font-mono text-sm ${
                              selectedFieldId === f.id
                                ? "border-[var(--accent)] text-[var(--accent)]"
                                : "border-[var(--border)] text-[var(--text)]"
                            }`}
                          >
                            {f.name}: {f.mult}{" "}
                            {model.sigs.find((s) => s.id === f.targetId)?.name ?? "?"}
                          </button>
                        </li>
                      ))}
                  </ul>
                  <button
                    type="button"
                    onClick={() => addField(selectedSig.id)}
                    className="mt-2 min-h-[40px] w-full rounded-lg border border-dashed border-[var(--border)] text-sm text-[var(--text)]"
                  >
                    ＋ フィールドを追加
                  </button>
                </div>

                {selectedField && selectedField.ownerId === selectedSig.id && (
                  <div className="space-y-4 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                    <div>
                      <label
                        htmlFor="field-name"
                        className="mb-1.5 block text-xs font-medium text-[var(--dim)]"
                      >
                        フィールド名
                      </label>
                      <input
                        id="field-name"
                        value={selectedField.name}
                        onChange={(e) =>
                          updateField(selectedField.id, {
                            name:
                              e.target.value.replace(/[^A-Za-z0-9_]/g, "") ||
                              selectedField.name,
                          })
                        }
                        className="min-h-[40px] w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 font-mono text-[var(--text)]"
                      />
                      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="フィールド名の候補">
                        {FIELD_NAME_SUGGESTIONS.slice(0, 6).map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => updateField(selectedField.id, { name: n })}
                            className="min-h-[32px] rounded-full border border-[var(--border)] px-2.5 font-mono text-xs text-[var(--text)]"
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>
                    <Chips
                      label="指す先（ターゲット sig）"
                      options={model.sigs.map((s) => ({ value: s.id, label: s.name }))}
                      value={selectedField.targetId}
                      onChange={(v) => updateField(selectedField.id, { targetId: v })}
                    />
                    <Chips
                      label="フィールドの多重度"
                      options={MULTS.map((m) => ({
                        value: m.value,
                        label: `${m.label}（${m.hint}）`,
                      }))}
                      value={selectedField.mult}
                      onChange={(v) => updateField(selectedField.id, { mult: v })}
                    />
                    <button
                      type="button"
                      onClick={() => deleteField(selectedField.id)}
                      className="min-h-[40px] w-full rounded-lg border border-red-300 px-3 text-sm text-red-700 dark:border-red-800 dark:text-red-300"
                    >
                      このフィールドを削除
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => deleteSig(selectedSig.id)}
                  className="min-h-[40px] w-full rounded-lg border border-red-300 px-3 text-sm text-red-700 dark:border-red-800 dark:text-red-300"
                >
                  sig「{selectedSig.name}」を削除
                </button>
              </div>
            )}
          </section>
        )}

        {/* ---------- CONSTRAINTS TAB ---------- */}
        {tab === "constraints" && (
          <section aria-label="制約" className="mt-4 space-y-4">
            <p className="text-sm text-[var(--dim)]">
              制約はテンプレートから選ぶだけです。<strong className="text-[var(--text)]">fact</strong> は常に成り立つ条件、
              <strong className="text-[var(--text)]"> assert</strong> は「本当にそうなる？」をチェックで反例探しする主張、
              <strong className="text-[var(--text)]"> pred</strong> は run で見たい状態の条件です（assert は run では強制されません）。
            </p>
            {model.constraints.length === 0 && (
              <p className="rounded-xl border border-dashed border-[var(--border)] p-4 text-center text-sm text-[var(--dim)]">
                制約はまだありません。
              </p>
            )}
            <ul className="space-y-2">
              {model.constraints.map((c) => {
                return (
                  <li
                    key={c.id}
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3"
                  >
                    <span
                      className={`shrink-0 rounded px-2 py-0.5 font-mono text-xs ${
                        c.kind === "fact"
                          ? "bg-[var(--accent)] text-[var(--on-accent)]"
                          : c.kind === "assert"
                            ? "bg-amber-600 text-white"
                            : "bg-sky-700 text-white"
                      }`}
                    >
                      {c.kind}
                      {c.name ? ` ${c.name}` : ""}
                    </span>
                    <span className="min-w-[210px] flex-1 text-sm text-[var(--text)]">
                      <span className="block font-medium">
                        {constraintDescription(model, c)}
                      </span>
                      <span className="block text-xs text-[var(--dim)]">
                        {c.hypothesis
                          ? "前提付き assert：反例探しでは前提を満たす状態だけを調べます"
                          : CONSTRAINT_LABELS[c.type]}
                      </span>
                    </span>
                    <button
                      type="button"
                      aria-label={`制約「${CONSTRAINT_LABELS[c.type]}」を削除`}
                      onClick={() =>
                        touch({
                          ...model,
                          constraints: model.constraints.filter((x) => x.id !== c.id),
                        })
                      }
                      className="min-h-[36px] shrink-0 rounded-lg border border-[var(--border)] px-3 text-sm text-[var(--text)]"
                    >
                      削除
                    </button>
                  </li>
                );
              })}
            </ul>

            {model.fields.length > 0 && activeConstraintField ? (
              <div className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <p className="font-medium text-[var(--text)]">制約を追加</p>
                <Chips
                  label="対象フィールド"
                  options={constraintFieldOptions.map((f) => ({
                    value: f.id,
                    label: fieldLabel(model, f),
                  }))}
                  value={activeConstraintField.id}
                  onChange={(v) => setNewConstraintFieldId(v)}
                />
                <Chips
                  label="制約の種類"
                  options={activeConstraintTypes.map((t) => ({
                    value: t,
                    label: CONSTRAINT_LABELS[t],
                  }))}
                  value={activeConstraintType}
                  onChange={(v) => setNewConstraintType(v)}
                />
                {MULTI_FIELD_TYPES.includes(activeConstraintType) && (
                  <div>
                    <p className="mb-1.5 text-xs font-medium text-[var(--dim)]">
                      相手のフィールド（タップで選択
                      {singlePartnerType ? "、1つ" : "、複数可"}）
                    </p>
                    <div
                      className="flex flex-wrap gap-1.5"
                      role="group"
                      aria-label="相手のフィールド"
                    >
                      {extraFieldCandidates.map((x) => {
                        const selected = newConstraintExtraIds.includes(x.id);
                        return (
                          <button
                            key={x.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() =>
                              setNewConstraintExtraIds(
                                selected
                                  ? newConstraintExtraIds.filter(
                                      (id) => id !== x.id,
                                    )
                                  : singlePartnerType
                                    ? [x.id]
                                    : [...newConstraintExtraIds, x.id],
                              )
                            }
                            className={`min-h-[36px] rounded-full border px-3 py-1.5 font-mono text-sm ${
                              selected
                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                            }`}
                          >
                            {fieldLabel(model, x)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <Chips
                  label="fact / assert / pred"
                  options={[
                    { value: "fact" as const, label: "fact（常に成立）" },
                    { value: "assert" as const, label: "assert（検証する主張）" },
                    { value: "pred" as const, label: "pred（runの条件）" },
                  ]}
                  value={newConstraintKind}
                  onChange={(v) => setNewConstraintKind(v)}
                />
                <button
                  type="button"
                  onClick={addConstraint}
                  className="min-h-[44px] w-full rounded-lg bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                >
                  この制約を追加
                </button>
              </div>
            ) : (
              <p className="rounded-xl border border-dashed border-[var(--border)] p-4 text-center text-sm text-[var(--dim)]">
                制約はフィールドに対して付けます。先に「モデル」タブでフィールドを追加してください。
              </p>
            )}
            <p className="text-xs text-[var(--dim)]">
              使える制約はフィールドの形で変わります（例：「循環しない」は自分自身を指すフィールド専用）。
              その他の制約: {ANY_FIELD.map((t) => CONSTRAINT_LABELS[t]).join(" / ")}
            </p>
          </section>
        )}

        {/* ---------- CODE TAB ---------- */}
        {tab === "code" && (
          <section aria-label="Alloyコード" className="mt-4">
            <p className="text-sm text-[var(--dim)]">
              GUIで作ったモデルから自動生成される Alloy（.als）コードです。本物の
              Alloy Analyzer に貼り付けて実行できます。
            </p>
            <pre className="mt-3 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 font-mono text-[13px] leading-relaxed whitespace-pre text-[var(--text)]">
              {code}
            </pre>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => void copyCode()}
                className="min-h-[44px] flex-1 rounded-lg bg-[var(--accent)] font-medium text-[var(--on-accent)]"
              >
                コードをコピー
              </button>
              <button
                type="button"
                onClick={downloadCode}
                className="min-h-[44px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
              >
                .als をダウンロード
              </button>
            </div>
            <p className="mt-3 text-sm text-[var(--dim)]">
              本家ツール:{" "}
              <a
                href="https://alloytools.org/"
                target="_blank"
                rel="noreferrer"
                className="text-[var(--accent)] underline"
              >
                alloytools.org（Alloy Analyzer 公式）
              </a>
            </p>
          </section>
        )}

        {/* ---------- RUN TAB ---------- */}
        {tab === "run" && (
          <section aria-label="実行" className="mt-4 space-y-4">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <p className="text-sm text-[var(--text)]">
                内蔵の<strong>簡易ソルバー</strong>（小さい範囲の全探索）でインスタンスを探します。
                本物の Alloy Analyzer（Kodkod）ではないため、大きなモデルや高度な式は扱えません。
                本格的な解析は「コード」タブの .als を公式ツールで実行してください。
                スコープ N は Alloy の <span className="font-mono">for N</span> と同じく
                「各 sig 最大 N 個まで」で、0個の sig も探索対象です。
              </p>
              <div className="mt-3 flex items-center gap-3">
                <span className="text-sm font-medium text-[var(--text)]">
                  スコープ（sig あたりのアトム数）
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="スコープを減らす"
                    disabled={model.scope <= 1}
                    onClick={() => touch({ ...model, scope: model.scope - 1 })}
                    className="h-10 w-10 rounded-full border border-[var(--border)] text-lg text-[var(--text)] disabled:opacity-40"
                  >
                    −
                  </button>
                  <span className="w-6 text-center font-mono text-lg text-[var(--text)]" aria-live="polite">
                    {model.scope}
                  </span>
                  <button
                    type="button"
                    aria-label="スコープを増やす"
                    disabled={model.scope >= 4}
                    onClick={() => touch({ ...model, scope: model.scope + 1 })}
                    className="h-10 w-10 rounded-full border border-[var(--border)] text-lg text-[var(--text)] disabled:opacity-40"
                  >
                    ＋
                  </button>
                </div>
              </div>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => runSearch(seed)}
                  className="min-h-[48px] flex-1 rounded-lg bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]"
                >
                  ▶ 実行（run{predName ? ` ${predName}` : ""}）
                </button>
                <button
                  type="button"
                  onClick={() => runSearch(seed + 1)}
                  disabled={runResult.status !== "sat"}
                  className="min-h-[48px] flex-1 rounded-lg border border-[var(--border)] text-[var(--text)] disabled:opacity-40"
                >
                  別の解を探す
                </button>
              </div>
              {asserts.length > 0 && (
                <button
                  type="button"
                  onClick={runCheck}
                  className="mt-2 min-h-[48px] w-full rounded-lg bg-amber-600 font-bold text-white"
                >
                  ✓ チェック（assert の反例探し）
                </button>
              )}
            </div>

            {runResult.status === "sat" && runResult.instance && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <p className="mb-2 font-bold text-[var(--accent)]">
                  {predName ? `run ${predName}：` : ""}
                  インスタンスが見つかりました（SAT）
                </p>
                <InstanceGraph model={model} instance={runResult.instance} />
              </div>
            )}
            {runResult.status === "unsat" && (
              <div className="rounded-xl border border-amber-600 bg-[var(--surface)] p-4">
                <p className="font-bold text-amber-700 dark:text-amber-400">
                  この範囲ではインスタンスがありません（UNSAT）
                </p>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  スコープを変えるか、制約を緩めてみてください。範囲を広げれば見つかる場合もあります。
                </p>
              </div>
            )}

            {checkResults && (
              <div className="space-y-3">
                {checkResults.map(({ group, counterexample }) => {
                  const emptyFields = counterexample
                    ? model.fields.filter(
                        (f) =>
                          (counterexample.tuples.get(f.id) ?? []).length === 0,
                      )
                    : [];
                  const nonEmptyFields = counterexample
                    ? model.fields.filter(
                        (f) =>
                          (counterexample.tuples.get(f.id) ?? []).length > 0,
                      )
                    : [];
                  return (
                    <div
                      key={group.key}
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
                    >
                      <p className="text-sm font-medium text-[var(--text)]">
                        check {group.name ?? "assert"}：
                        {group.constraints
                          .map((c) => constraintDescription(model, c))
                          .join("／")}
                      </p>
                      {counterexample ? (
                        <>
                          <p className="mt-1 font-bold text-amber-700 dark:text-amber-400">
                            反例が見つかりました — この主張は成り立ちません
                          </p>
                          <p className="mt-1 text-sm text-[var(--dim)]">
                            空でない関係:{" "}
                            {nonEmptyFields.map((f) => f.name).join(", ") || "なし"}
                            ／ 空の関係:{" "}
                            {emptyFields.map((f) => f.name).join(", ") || "なし"}
                          </p>
                          <InstanceGraph model={model} instance={counterexample} />
                        </>
                      ) : (
                        <p className="mt-1 font-bold text-[var(--accent)]">
                          反例なし（スコープ {model.scope} の範囲では主張は正しそうです）
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </main>

      {/* bottom tab bar */}
      <nav
        aria-label="画面切り替え"
        className="pb-safe fixed inset-x-0 bottom-0 border-t border-[var(--border)] bg-[var(--surface)]"
      >
        <div className="mx-auto grid max-w-3xl grid-cols-4">
          {(
            [
              { key: "model", label: "モデル", icon: "◈" },
              { key: "constraints", label: "制約", icon: "§" },
              { key: "code", label: "コード", icon: "{}" },
              { key: "run", label: "実行", icon: "▶" },
            ] as { key: Tab; label: string; icon: string }[]
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={tab === t.key}
              onClick={() => setTab(t.key)}
              className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-xs ${
                tab === t.key
                  ? "font-bold text-[var(--accent)]"
                  : "text-[var(--dim)]"
              }`}
            >
              <span className="font-mono text-base leading-none">{t.icon}</span>
              {t.label}
              {t.key === "constraints" && model.constraints.length > 0 && (
                <span className="sr-only">（{model.constraints.length}件）</span>
              )}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
