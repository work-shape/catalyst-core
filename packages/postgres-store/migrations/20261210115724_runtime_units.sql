CREATE TABLE "runtime_units" (
	"id" text PRIMARY KEY NOT NULL,
	"client_instance_id" text NOT NULL,
	"kind" text NOT NULL,
	"owner_agent_run_id" text,
	"provider" text,
	"provider_ref" text,
	"image" text,
	"profile_name" text NOT NULL,
	"isolation" text,
	"network_mode" text NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"running_command_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"idle_timeout_seconds" integer NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "runtime_units_kind_check" CHECK ("runtime_units"."kind" in ('agent_box')),
	CONSTRAINT "runtime_units_owner_check" CHECK (num_nonnulls("runtime_units"."owner_agent_run_id") = 1),
	CONSTRAINT "runtime_units_state_check" CHECK ("runtime_units"."state" in ('starting', 'ready', 'stopped', 'discarded', 'failed')),
	CONSTRAINT "runtime_units_network_check" CHECK ("runtime_units"."network_mode" in ('none', 'allowlist')),
	CONSTRAINT "runtime_units_isolation_check" CHECK ("runtime_units"."isolation" is null or "runtime_units"."isolation" in ('standard', 'sandboxed')),
	CONSTRAINT "runtime_units_ended_check" CHECK (("runtime_units"."state" in ('discarded', 'failed')) = ("runtime_units"."ended_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "runtime_units" ADD CONSTRAINT "runtime_units_owner_agent_run_id_agent_runs_id_fk" FOREIGN KEY ("owner_agent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "runtime_units_live_owner_idx" ON "runtime_units" USING btree ("owner_agent_run_id") WHERE "runtime_units"."state" in ('starting', 'ready', 'stopped');--> statement-breakpoint
CREATE INDEX "runtime_units_owner_idx" ON "runtime_units" USING btree ("owner_agent_run_id","created_at");--> statement-breakpoint
CREATE INDEX "runtime_units_live_idx" ON "runtime_units" USING btree ("client_instance_id","state") WHERE "runtime_units"."state" in ('starting', 'ready', 'stopped');