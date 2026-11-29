-- Adds 'recall_subjectwise' to questions.source_type: the CAT 1 Recall QBank
-- arranged by subject (same recalls as the monthly batches, practised by
-- subject/subspecialty with its own progress). Monthly 'recall' is untouched.
-- Applied by `npm run db:migrate-recall-subjectwise`.

-- UP
ALTER TYPE enum_questions_source_type ADD VALUE IF NOT EXISTS 'recall_subjectwise';

-- DOWN
-- Postgres cannot drop an enum value, so the type is rebuilt. Fails while any
-- question still has the value — delete that batch first.
ALTER TYPE enum_questions_source_type RENAME TO enum_questions_source_type_old;
CREATE TYPE enum_questions_source_type AS ENUM ('qbank', 'recall', 'mock', 'previous_year');
ALTER TABLE questions ALTER COLUMN source_type DROP DEFAULT;
ALTER TABLE questions ALTER COLUMN source_type TYPE enum_questions_source_type
  USING source_type::text::enum_questions_source_type;
ALTER TABLE questions ALTER COLUMN source_type SET DEFAULT 'qbank';
DROP TYPE enum_questions_source_type_old;
