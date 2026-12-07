-- People's own Connections in chats others read (SPC-2): each person's "not used" per
-- Connection and the administration's limits per catalogue entry or connector type. Two new,
-- empty tables. Their foreign keys lock config_assets and product_users briefly; a busy table
-- fails the migration instead of holding up writes.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "connection_shared_chat_limits" (
	"client_instance_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"use" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_shared_chat_limits_pk" PRIMARY KEY("client_instance_id","kind","key"),
	CONSTRAINT "connection_shared_chat_limits_kind_check" CHECK ("connection_shared_chat_limits"."kind" in ('service', 'connector_type')),
	CONSTRAINT "connection_shared_chat_limits_use_check" CHECK ("connection_shared_chat_limits"."use" in ('show_first', 'not_used'))
);
--> statement-breakpoint
CREATE TABLE "connection_shared_chat_opt_outs" (
	"connection_asset_id" text NOT NULL,
	"user_id" text NOT NULL,
	"client_instance_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_shared_chat_opt_outs_pk" PRIMARY KEY("connection_asset_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "connection_shared_chat_opt_outs" ADD CONSTRAINT "connection_shared_chat_opt_outs_connection_asset_id_config_assets_id_fk" FOREIGN KEY ("connection_asset_id") REFERENCES "public"."config_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_shared_chat_opt_outs" ADD CONSTRAINT "connection_shared_chat_opt_outs_user_id_product_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."product_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_shared_chat_opt_outs_user_idx" ON "connection_shared_chat_opt_outs" USING btree ("client_instance_id","user_id");