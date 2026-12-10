-- Validate in a separate transaction so the scans do not hold the schema-change lock.
ALTER TABLE "feedback" VALIDATE CONSTRAINT "feedback_general_origin_check";--> statement-breakpoint
ALTER TABLE "feedback" VALIDATE CONSTRAINT "feedback_subject_kind_check";--> statement-breakpoint
ALTER TABLE "feedback" VALIDATE CONSTRAINT "feedback_subject_asset_check";
