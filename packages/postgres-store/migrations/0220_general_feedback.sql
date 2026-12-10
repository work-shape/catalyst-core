-- General feedback adds nullable origin and agent-attribution columns. Existing writers
-- keep writing the same asset comments. These replacements widen the subject checks;
-- no supported release before v0.6.3 has the feedback table.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- contract-after: v0.6.3
ALTER TABLE "feedback" DROP CONSTRAINT "feedback_subject_kind_check";--> statement-breakpoint
-- contract-after: v0.6.3
ALTER TABLE "feedback" DROP CONSTRAINT "feedback_subject_asset_check";--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "from_screen" text;--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "from_path" text;--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "sent_by_agent_name" text;--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "sent_by_agent_display_name" text;--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "sent_from_conversation_title" text;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_general_origin_check" CHECK (("feedback"."subject_kind" = 'general') = ("feedback"."from_screen" is not null and "feedback"."from_path" is not null)) NOT VALID;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_subject_kind_check" CHECK ("feedback"."subject_kind" in ('message', 'app', 'workflow_run', 'general')) NOT VALID;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_subject_asset_check" CHECK (("feedback"."subject_kind" = 'message') = ("feedback"."agent_name" is not null) and ("feedback"."subject_kind" in ('app', 'workflow_run')) = ("feedback"."asset_name" is not null)) NOT VALID;
