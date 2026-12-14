ALTER TABLE "departments" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "designations" ADD COLUMN "team" text;--> statement-breakpoint
ALTER TABLE "designations" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "designations" ADD COLUMN "reports_to_id" integer;--> statement-breakpoint
ALTER TABLE "designations" ADD COLUMN "job_description" text;--> statement-breakpoint
ALTER TABLE "designations" ADD CONSTRAINT "designations_reports_to_fk" FOREIGN KEY ("company_id","reports_to_id") REFERENCES "public"."designations"("company_id","id") ON DELETE no action ON UPDATE no action;