-- The personal Connections a person keeps out of their own chats (PCONN-FOLLOW): a new, empty
-- table. Its foreign keys lock config_assets and product_users briefly; a busy table fails the
-- migration instead of holding up writes.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "connection_chat_opt_outs" (
	"connection_asset_id" text NOT NULL,
	"user_id" text NOT NULL,
	"client_instance_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_chat_opt_outs_pk" PRIMARY KEY("connection_asset_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "connection_chat_opt_outs" ADD CONSTRAINT "connection_chat_opt_outs_connection_asset_id_config_assets_id_fk" FOREIGN KEY ("connection_asset_id") REFERENCES "public"."config_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_chat_opt_outs" ADD CONSTRAINT "connection_chat_opt_outs_user_id_product_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."product_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_chat_opt_outs_user_idx" ON "connection_chat_opt_outs" USING btree ("client_instance_id","user_id");