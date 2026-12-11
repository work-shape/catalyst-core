CREATE TABLE "usage_cost_corrections" (
	"id" text PRIMARY KEY NOT NULL,
	"client_instance_id" text NOT NULL,
	"month" date NOT NULL,
	"amount_micros" bigint NOT NULL,
	"currency" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_user_id" text NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by_user_id" text,
	CONSTRAINT "usage_cost_corrections_month_check" CHECK (extract(day from "usage_cost_corrections"."month") = 1),
	CONSTRAINT "usage_cost_corrections_amount_check" CHECK ("usage_cost_corrections"."amount_micros" <> 0),
	CONSTRAINT "usage_cost_corrections_voided_check" CHECK (("usage_cost_corrections"."voided_at" is null) = ("usage_cost_corrections"."voided_by_user_id" is null))
);
--> statement-breakpoint
CREATE INDEX "usage_cost_corrections_month_idx" ON "usage_cost_corrections" USING btree ("client_instance_id","month");