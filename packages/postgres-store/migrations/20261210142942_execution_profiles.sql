CREATE TABLE "execution_profile_pins" (
	"client_instance_id" text NOT NULL,
	"revision_id" text NOT NULL,
	"profile" text NOT NULL,
	"network" jsonb NOT NULL,
	"pinned_at" timestamp with time zone NOT NULL,
	CONSTRAINT "execution_profile_pins_client_instance_id_revision_id_profile_pk" PRIMARY KEY("client_instance_id","revision_id","profile")
);
--> statement-breakpoint
CREATE TABLE "execution_profiles" (
	"client_instance_id" text NOT NULL,
	"name" text NOT NULL,
	"definition" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "execution_profiles_client_instance_id_name_pk" PRIMARY KEY("client_instance_id","name"),
	CONSTRAINT "execution_profiles_revision_check" CHECK ("execution_profiles"."revision" > 0)
);
