// Headless regression check for the Alloy visual modeler's built-in solver.
// Runs every template's `run` and each named assert's counterexample search
// without opening the UI, and fails (exit 1) if the rebalance models'
// expected results change. This checks the app's small-scope solver only;
// it is not the real Alloy Analyzer/Kodkod.
//
import {
  TEMPLATES,
  buildRebalanceModel,
  buildRebalanceV2Model,
  buildRebalanceV3Model,
  findInstance,
  type Model,
} from "../client/src/alloy";

// Expected counterexample presence per assert name, for the rebalance models.
const EXPECTED: Record<string, boolean> = {
  NoBuyAndSell: false, // disjoint under/over: no counterexample
  BuysAlwaysFunded: true, // v1: underweight only, no overweight, no cash
  FundedIfClosed: false, // v2 premise A eliminates the counterexample
  FundedIfCashBuffer: false, // v2 premise B eliminates the counterexample
  NaiveNoDuplicate: true, // v3: underweight asset with a pending buy duplicates
  GuardedNoDuplicate: false, // v3: subtracting pending orders eliminates duplicates
};

let failures = 0;

function checkModel(label: string, model: Model) {
  const run = findInstance(model, "run", 1);
  console.log(`${label}: run -> ${run ? "instance found" : "no instance"}`);
  if (!run) failures++;

  const assertNames = [
    ...new Set(
      model.constraints.filter((c) => c.kind === "assert").map((c) => c.name),
    ),
  ];
  for (const name of assertNames) {
    const first = model.constraints.find(
      (c) => c.kind === "assert" && c.name === name,
    );
    if (!first) continue;
    const counter = findInstance(
      model,
      { counterexampleFor: first.id },
      1,
    );
    const found = counter !== null;
    const expected = name ? EXPECTED[name] : undefined;
    const verdict =
      expected === undefined
        ? ""
        : found === expected
          ? " (as expected)"
          : " (UNEXPECTED)";
    if (expected !== undefined && found !== expected) failures++;
    console.log(
      `${label}: check ${name ?? "(unnamed)"} -> ${
        found ? "counterexample found" : "no counterexample"
      }${verdict}`,
    );
  }
}

const started = Date.now();
checkModel("rebalance v1", buildRebalanceModel());
checkModel("rebalance v2", buildRebalanceV2Model());
checkModel("rebalance v3", buildRebalanceV3Model());
for (const t of TEMPLATES) {
  if (t.name.startsWith("リバランス")) continue; // covered above
  checkModel(t.name, t.build());
}
console.log(`done in ${Date.now() - started}ms, failures=${failures}`);
process.exit(failures === 0 ? 0 : 1);
