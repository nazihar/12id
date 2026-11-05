CREATE TABLE "revocation_allocations" (
	"tenant_id" text NOT NULL,
	"credential_exchange_id" text NOT NULL,
	"registry_id" uuid NOT NULL,
	"index" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"ledger_status" text DEFAULT 'active' NOT NULL,
	"pending_since" timestamp with time zone,
	"ledger_timestamp" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "revocation_allocations_tenant_id_credential_exchange_id_pk" PRIMARY KEY("tenant_id","credential_exchange_id")
);
--> statement-breakpoint
CREATE TABLE "revocation_registries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"credential_definition_object_id" uuid NOT NULL,
	"tag" text NOT NULL,
	"size" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"definition" jsonb,
	"tails_hash" text,
	"request" text,
	"endorsed_request" text,
	"entry_request" text,
	"endorsed_entry_request" text,
	"qualified_id" text,
	"unqualified_id" text,
	"next_index" integer DEFAULT 1 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger_objects" ADD COLUMN "revocable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "revocation_allocations" ADD CONSTRAINT "revocation_allocations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revocation_allocations" ADD CONSTRAINT "revocation_allocations_registry_id_revocation_registries_id_fk" FOREIGN KEY ("registry_id") REFERENCES "public"."revocation_registries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revocation_registries" ADD CONSTRAINT "revocation_registries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revocation_registries" ADD CONSTRAINT "revocation_registries_credential_definition_object_id_ledger_objects_id_fk" FOREIGN KEY ("credential_definition_object_id") REFERENCES "public"."ledger_objects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "revocation_allocations_slot_unique" ON "revocation_allocations" USING btree ("registry_id","index");--> statement-breakpoint
CREATE INDEX "revocation_allocations_pending_idx" ON "revocation_allocations" USING btree ("registry_id") WHERE "revocation_allocations"."pending_since" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "revocation_registries_tag_unique" ON "revocation_registries" USING btree ("credential_definition_object_id","tag");--> statement-breakpoint
CREATE UNIQUE INDEX "revocation_registries_unqualified_unique" ON "revocation_registries" USING btree ("unqualified_id");--> statement-breakpoint
CREATE INDEX "revocation_registries_cred_def_status_idx" ON "revocation_registries" USING btree ("credential_definition_object_id","status");