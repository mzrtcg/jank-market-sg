// Makes scripts/pokemon-data.json: a small fact sheet for every Pokémon species, used by the per-Pokémon pages
// that scripts/section-pages.mjs builds (/pokemon/<name>/). Run it by hand when new Pokémon come out:
//   node tools/pokemon-data.mjs
// Source: PokéAPI's open data tables (https://github.com/PokeAPI/pokeapi, data/v2/csv). Only plain facts are kept
// (English name, category, types, base stats, height, weight, generation, evolution links), no Pokédex text.
import { writeFileSync } from "node:fs";

const SRC = "https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/";
const EN = "9";

function parseCsv(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter(r => r.length === head.length).map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
async function table(name) {
  const r = await fetch(SRC + name + ".csv", { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return parseCsv(await r.text());
}

const [species, names, pokemon, ptypes, types, pstats, stats] = await Promise.all(
  ["pokemon_species", "pokemon_species_names", "pokemon", "pokemon_types", "types", "pokemon_stats", "stats"].map(table));

const typeName = Object.fromEntries(types.map(t => [t.id, t.identifier]));
const statName = Object.fromEntries(stats.map(s => [s.id, s.identifier]));
const enName = new Map(names.filter(n => n.local_language_id === EN).map(n => [n.pokemon_species_id, n]));
const defaultMon = new Map(pokemon.filter(p => p.is_default === "1").map(p => [p.species_id, p]));
const typesOf = new Map(); for (const t of ptypes) { if (!typesOf.has(t.pokemon_id)) typesOf.set(t.pokemon_id, []); typesOf.get(t.pokemon_id)[+t.slot - 1] = typeName[t.type_id]; }
const ORDER = ["hp", "attack", "defense", "special-attack", "special-defense", "speed"];
const statsOf = new Map(); for (const s of pstats) { if (!statsOf.has(s.pokemon_id)) statsOf.set(s.pokemon_id, [0, 0, 0, 0, 0, 0]); const i = ORDER.indexOf(statName[s.stat_id]); if (i >= 0) statsOf.get(s.pokemon_id)[i] = +s.base_stat; }

const out = [];
for (const s of species) {
  const n = enName.get(s.id), p = defaultMon.get(s.id);
  if (!n || !p) continue;
  out.push({
    id: +s.id, slug: s.identifier, name: n.name, genus: n.genus || "", gen: +s.generation_id,
    types: (typesOf.get(p.id) || []).filter(Boolean), stats: statsOf.get(p.id) || [],
    h: +p.height, w: +p.weight,                       // decimetres, hectograms
    rank: s.is_mythical === "1" ? "mythical" : s.is_legendary === "1" ? "legendary" : undefined,
    from: s.evolves_from_species_id ? +s.evolves_from_species_id : undefined, chain: +s.evolution_chain_id,
  });
}
out.sort((a, b) => a.id - b.id);
if (out.length < 1000) throw new Error(`only ${out.length} species, not writing`);
writeFileSync("scripts/pokemon-data.json", "[\n" + out.map(o => JSON.stringify(o)).join(",\n") + "\n]\n");
console.log(`scripts/pokemon-data.json: ${out.length} species`);
