-- Private parts (SPC-3): what a turn read from its sender's own Connection in a chat others
-- read. One new, empty table and a nullable column on messages and run events, so no row is
-- rewritten. Every run writes both; a busy table fails the migration instead of holding up runs.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "conversation_private_parts" (
	"id" text PRIMARY KEY NOT NULL,
	"client_instance_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"run_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"state" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "conversation_private_parts_state_check" CHECK ("conversation_private_parts"."state" in ('pending', 'shared', 'discarded')),
	CONSTRAINT "conversation_private_parts_decided_check" CHECK (("conversation_private_parts"."state" = 'pending') = ("conversation_private_parts"."decided_at" is null))
);
--> statement-breakpoint
ALTER TABLE "agent_run_observations" ADD COLUMN "private_part_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "private_part_id" text;--> statement-breakpoint
ALTER TABLE "conversation_private_parts" ADD CONSTRAINT "conversation_private_parts_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_private_parts" ADD CONSTRAINT "conversation_private_parts_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_private_parts_run_idx" ON "conversation_private_parts" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "conversation_private_parts_conversation_idx" ON "conversation_private_parts" USING btree ("client_instance_id","conversation_id");--> statement-breakpoint
CREATE INDEX "conversation_private_parts_pending_owner_idx" ON "conversation_private_parts" USING btree ("client_instance_id","owner_user_id") WHERE "conversation_private_parts"."state" = 'pending';