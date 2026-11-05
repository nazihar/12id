ALTER TABLE "credentials" ADD COLUMN "revocation" text;--> statement-breakpoint
ALTER TABLE "credentials" ADD COLUMN "revocation_pending" text;--> statement-breakpoint
ALTER TABLE "credentials" ADD COLUMN "revocation_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "credentials" ADD COLUMN "revocation_reason" text;--> statement-breakpoint
ALTER TABLE "credentials" ADD COLUMN "revocation_outbox_id" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "credentials_tenant_revocation_idx" ON "credentials" USING btree ("tenant_id","revocation") WHERE "credentials"."revocation" is not null;