/**
 * Adds (or, with --down, removes) the 'recall_subjectwise' question source type.
 *
 *   npm run db:migrate-recall-subjectwise
 *   npm run db:migrate-recall-subjectwise -- --down
 *
 * The SQL lives in migrations/20261129120000_add_recall_subjectwise_source_type.sql.
 * Safe to re-run. Run it BEFORE importing the subject-wise recall batch.
 */
import { readFileSync } from 'node:fs';
import { sequelize } from '../src/models/index.js';

const MIGRATION_PATH = new URL(
  '../migrations/20261129120000_add_recall_subjectwise_source_type.sql',
  import.meta.url
);

const getSection = (sql, name) => {
  const [, afterUp] = sql.split('-- UP');
  const [up, down] = afterUp.split('-- DOWN');
  return name === 'UP' ? up : down;
};

const run = async () => {
  const isDown = process.argv.includes('--down');
  const section = getSection(readFileSync(MIGRATION_PATH, 'utf8'), isDown ? 'DOWN' : 'UP');

  await sequelize.authenticate();
  await sequelize.transaction(async (transaction) => {
    await sequelize.query(section, { transaction });
  });

  console.log(isDown ? "removed  source_type 'recall_subjectwise'" : "added    source_type 'recall_subjectwise'");
  await sequelize.close();
};

run().catch(async (err) => {
  console.error(err.message);
  await sequelize.close().catch(() => {});
  process.exit(1);
});
