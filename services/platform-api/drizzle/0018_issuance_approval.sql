CREATE TABLE "credential_definition_issuance" (
	"tenant_id" uuid NOT NULL,
	"credential_definition_id" text NOT NULL,
	"required" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credential_definition_issuance_tenant_id_credential_definition_id_pk" PRIMARY KEY("tenant_id","credential_definition_id")
);
--> statement-breakpoint
ALTER TABLE "credential_definition_issuance" ADD CONSTRAINT "credential_definition_issuance_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_requests_tenant_type_idx" ON "change_requests" USING btree ("tenant_id","type","status","requested_at" DESC NULLS LAST,"id" DESC NULLS LAST);