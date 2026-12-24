/**
 * Rewrites the committed rollups with the projection the generator uses, without
 * the raw contracts, the network or a new date. A second run writes nothing.
 *
 * Usage: bun run rollups:project
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { indexText, projectBuyer, projectEntity, projectHolder, projectIndex, projectStats, rollupText } from "@/analysis/lib/publication";

const DIR = "datasets/rollups";
let written = 0;
let unchanged = 0;

function rewrite(path: string, project: (doc: any) => string): void {
  const before = readFileSync(path, "utf8");
  const after = project(JSON.parse(before));
  if (after === before) {
    unchanged++;
    return;
  }
  writeFileSync(path, after);
  written++;
}

const suppliers = new Map<number, number>();
const folders: [string, (doc: any) => string][] = [
  ["politicos", (doc) => {
    const holder = projectHolder(doc);
    suppliers.set(holder.holderId, holder.totals.companiesWithContracts);
    return rollupText(holder);
  }],
  ["empresas", (doc) => rollupText(projectEntity(doc))],
  ["adjudicantes", (doc) => rollupText(projectBuyer(doc))],
];
for (const [folder, project] of folders) {
  for (const file of readdirSync(`${DIR}/${folder}`).filter((f) => f.endsWith(".json"))) {
    rewrite(`${DIR}/${folder}/${file}`, project);
  }
}
rewrite(`${DIR}/stats.json`, (doc) => rollupText(projectStats(doc)));
rewrite(`${DIR}/search-index.json`, (doc) => indexText(projectIndex(doc, (id) => {
  const count = suppliers.get(id);
  if (count === undefined) throw new Error(`titular ${id} sem ficha`);
  return count;
})));

console.log(`rollups: ${written} rewritten, ${unchanged} unchanged`);
