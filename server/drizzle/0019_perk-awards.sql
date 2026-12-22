CREATE TABLE "perk_awards" (
	"id" serial PRIMARY KEY NOT NULL,
	"company_id" integer DEFAULT current_setting('app.company_id')::int NOT NULL,
	"sip_id" text NOT NULL,
	"month" text NOT NULL,
	"award_id" text NOT NULL,
	"name" text NOT NULL,
	"place" integer DEFAULT 1 NOT NULL,
	"amount" integer NOT NULL,
	"min_sales" integer,
	"note" text,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "perk_awards" ADD CONSTRAINT "perk_awards_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perk_awards" ADD CONSTRAINT "perk_awards_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "perk_awards" ADD CONSTRAINT "perk_awards_employee_fk" FOREIGN KEY ("company_id","sip_id") REFERENCES "public"."employees"("company_id","sip_id") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "perk_awards_month_idx" ON "perk_awards" USING btree ("company_id","month");--> statement-breakpoint
ALTER TABLE "perk_awards" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "company_isolation" ON "perk_awards" USING (company_id = current_setting('app.company_id')::int) WITH CHECK (company_id = current_setting('app.company_id')::int);