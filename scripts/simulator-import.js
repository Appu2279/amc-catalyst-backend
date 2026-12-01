/**
 * Loads the clinical simulator into the database: every station (with its
 * stored answer bank) and the page students open.
 *
 *   npm run simulator:import -- --build=<dir> --library=<dir>            # dry run
 *   npm run simulator:import -- --build=<dir> --library=<dir> --apply
 *
 * --build    the simulator's `website_voice_simulator` folder, made by its
 *            tools/assemble.py (public/index.html + data/stations.json)
 * --library  the folder with the simulator's library/batch_*.json bundles
 *            (the raw stations, used to seed the answer bank)
 *
 * Re-run after every new batch. Stations are upserted, each bank's seed
 * entries are rebuilt from the station while AI-built entries are kept, and
 * the page is added as a new row (the newest is served; delete it to roll back).
 * Nothing is written without --apply.
 */
import fs from 'fs';
import path from 'path';
import { sequelize, SimulatorStation, SimulatorPage } from '../src/models/index.js';
import { seedBank, mergeBank } from '../src/services/simulatorBank.js';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

// Website-specific wording. The page maps HTTP 401 to "bad_code" (it was
// written for an access code) and 429 to "rate_limited"; on AMC Catalyst
// those mean an expired sign-in and "no AI report right now".
const PATCHES = [
  [
    'if (c === "rate_limited") return "Too many requests in a short time. Wait a few seconds, then try again.";',
    'if (c === "rate_limited") return "The AI examiner report is not available right now, for example because today\'s limit is reached. Mark yourself with the model consultation, examiner checklist and tips below.";',
  ],
  [
    'if (c === "bad_code") return "Your access code was not accepted. Check it at the top of the station list.";',
    'if (c === "bad_code") return "Your sign-in has expired. Sign in to AMC Catalyst again, then reopen the simulator.";',
  ],
];

const run = async () => {
  const build = arg('build');
  const library = arg('library');
  if (!build || !library) throw new Error('Usage: --build=<website_voice_simulator dir> --library=<dir with batch_*.json> [--apply]');
  const isApply = process.argv.includes('--apply');

  let html = fs.readFileSync(path.join(build, 'public', 'index.html'), 'utf8');
  if (!html.includes('const MODE = "web"')) throw new Error('public/index.html is not the website build (MODE is not "web")');
  for (const [from, to] of PATCHES) {
    if (!html.includes(from)) throw new Error(`Page text changed, update PATCHES in this script: ${from.slice(0, 60)}...`);
    html = html.replace(from, to);
  }

  const stations = JSON.parse(fs.readFileSync(path.join(build, 'data', 'stations.json'), 'utf8'));
  const raw = new Map();
  for (const f of fs.readdirSync(library).filter((n) => /^batch_\d+\.json$/.test(n))) {
    for (const it of JSON.parse(fs.readFileSync(path.join(library, f), 'utf8')).stations) raw.set(it.station.station_id, it.station);
  }
  const missing = stations.filter((s) => !raw.has(s.id)).map((s) => s.id);
  if (missing.length) throw new Error(`No library entry for: ${missing.join(', ')}`);

  await sequelize.authenticate();
  const existing = new Map((await SimulatorStation.findAll({ attributes: ['id', 'bank'] })).map((r) => [r.id, r.bank]));

  let added = 0, seedEntries = 0, aiEntries = 0;
  const rows = stations.map((s) => {
    if (!existing.has(s.id)) added += 1;
    const bank = mergeBank(seedBank(raw.get(s.id)), existing.get(s.id));
    seedEntries += bank.patient.concat(bank.examiner).filter((e) => e.src === 'seed').length;
    aiEntries += bank.patient.concat(bank.examiner).filter((e) => e.src === 'ai').length;
    return { id: s.id, title: s.title, data: s, bank };
  });
  const stale = [...existing.keys()].filter((id) => !stations.some((s) => s.id === id));

  console.log(`Stations: ${rows.length} (${added} new, ${rows.length - added} updated)`);
  console.log(`Answer bank: ${seedEntries} seeded entries, ${aiEntries} AI-built entries kept`);
  console.log(`Page: ${(html.length / 1e6).toFixed(1)} MB, ${PATCHES.length} wording patches applied`);
  if (stale.length) console.log(`In the database but not in this build (left untouched): ${stale.join(', ')}`);

  if (!isApply) {
    console.log('\nDry run. Re-run with --apply to write.');
  } else {
    await sequelize.transaction(async (transaction) => {
      for (const row of rows) await SimulatorStation.upsert(row, { transaction });
      await SimulatorPage.create({ html, station_count: rows.length }, { transaction });
    });
    console.log('\nImported.');
  }
  await sequelize.close();
};

run().catch(async (err) => {
  console.error(err.message);
  await sequelize.close().catch(() => {});
  process.exit(1);
});
