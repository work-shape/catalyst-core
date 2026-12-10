CREATE TABLE "connector_event_subjects" (
	"watch_id" text NOT NULL,
	"subject_id" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_inspected_at" timestamp with time zone,
	"state" text NOT NULL,
	"payload" jsonb,
	"refused_workflow_ids" jsonb,
	"terminal_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "connector_event_subjects_watch_id_subject_id_pk" PRIMARY KEY("watch_id","subject_id"),
	CONSTRAINT "connector_event_subjects_state_check" CHECK ("connector_event_subjects"."state" in ('baseline', 'settling', 'emitted', 'removed', 'abandoned'))
);
--> statement-breakpoint
CREATE TABLE "connector_event_watches" (
	"id" text PRIMARY KEY NOT NULL,
	"row_version" integer DEFAULT 0 NOT NULL,
	"client_instance_id" text NOT NULL,
	"watch_key" text NOT NULL,
	"connection_id" text NOT NULL,
	"event" text NOT NULL,
	"filter" jsonb NOT NULL,
	"settle" jsonb NOT NULL,
	"poll_seconds" integer NOT NULL,
	"cursor" text,
	"baseline_listed_at" timestamp with time zone,
	"last_polled_at" timestamp with time zone,
	"last_error" text,
	"failing_since" timestamp with time zone,
	"failure_notified_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connector_event_watches_poll_seconds_check" CHECK ("connector_event_watches"."poll_seconds" >= 30)
);
--> statement-breakpoint
CREATE TABLE "connector_event_workflows" (
	"watch_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	CONSTRAINT "connector_event_workflows_watch_id_workflow_id_pk" PRIMARY KEY("watch_id","workflow_id")
);
--> statement-breakpoint
ALTER TABLE "connector_event_subjects" ADD CONSTRAINT "connector_event_subjects_watch_id_connector_event_watches_id_fk" FOREIGN KEY ("watch_id") REFERENCES "public"."connector_event_watches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_event_watches" ADD CONSTRAINT "connector_event_watches_connection_id_config_assets_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."config_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_event_workflows" ADD CONSTRAINT "connector_event_workflows_watch_id_connector_event_watches_id_fk" FOREIGN KEY ("watch_id") REFERENCES "public"."connector_event_watches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_event_workflows" ADD CONSTRAINT "connector_event_workflows_workflow_id_config_assets_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."config_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connector_event_subjects_payload_terminal" ON "connector_event_subjects" USING btree ("terminal_at") WHERE "connector_event_subjects"."payload" is not null;--> statement-breakpoint
CREATE INDEX "connector_event_subjects_watch_state" ON "connector_event_subjects" USING btree ("watch_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "connector_event_watches_identity" ON "connector_event_watches" USING btree ("client_instance_id","watch_key");--> statement-breakpoint
CREATE INDEX "connector_event_watches_connection" ON "connector_event_watches" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "connector_event_workflows_workflow" ON "connector_event_workflows" USING btree ("workflow_id");