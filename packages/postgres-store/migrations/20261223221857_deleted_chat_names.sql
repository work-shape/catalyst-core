-- A deleted or expired conversation keeps no title and no file names: they may name a person.
-- New deletions clear them; this clears those of the past. A file or artifact whose bytes still
-- wait for their cleanup is cleared by that cleanup. The object key goes too: it may end with
-- the file name. Ids, sizes and hashes stay, and so does the key of a preview image, which names
-- no file: its bytes could outlive the row, and the key is what finds them.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
UPDATE "conversations" SET "title" = '', "title_given_at" = NULL
WHERE "status" <> 'active' AND ("title" <> '' OR "title_given_at" IS NOT NULL);
--> statement-breakpoint
UPDATE "conversation_attachments" AS a
SET "filename" = a."id",
    "processing_metadata" = '{}'::jsonb,
    "warnings" = '[]'::jsonb,
    "error" = CASE
      WHEN a."error" IS NULL THEN NULL
      WHEN a."error" -> 'code' IS NOT NULL THEN jsonb_build_object('code', a."error" -> 'code')
      ELSE '{}'::jsonb
    END
FROM "conversations" AS c
WHERE c."id" = a."conversation_id" AND c."status" <> 'active' AND a."filename" <> a."id";
--> statement-breakpoint
UPDATE "managed_artifacts" AS m
SET "filename" = NULL,
    "object_key" = CASE
      WHEN m."object_key" LIKE 'artifact-previews/%' THEN m."object_key" ELSE m."id"
    END,
    "metadata" = '{}'::jsonb
FROM "conversations" AS c
WHERE c."id" = m."conversation_id" AND c."status" <> 'active' AND m."status" = 'deleted';
--> statement-breakpoint
-- A file an Asset owns keeps its name, as does one an active conversation still refers to.
UPDATE "managed_files" AS f SET "filename" = f."id", "object_key" = f."id"
WHERE f."status" = 'deleted' AND f."owner_kind" IS NULL AND f."object_key" <> f."id"
  AND NOT EXISTS (
    SELECT 1 FROM "conversation_attachments" AS a
    JOIN "conversations" AS c ON c."id" = a."conversation_id"
    WHERE a."file_id" = f."id" AND c."status" = 'active'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "managed_artifacts" AS m
    JOIN "conversations" AS c ON c."id" = m."conversation_id"
    WHERE m."source_file_id" = f."id" AND c."status" = 'active'
  );
