CREATE TABLE "shifts" (
	"id" serial PRIMARY KEY NOT NULL,
	"company_id" integer DEFAULT current_setting('app.company_id')::int NOT NULL,
	"name" text NOT NULL,
	"starts_at" text NOT NULL,
	"ends_at" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shifts_name_uq" ON "shifts" USING btree ("company_id",lower("name"));--> statement-breakpoint
ALTER TABLE "shifts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "company_isolation" ON "shifts" USING (company_id = current_setting('app.company_id')::int) WITH CHECK (company_id = current_setting('app.company_id')::int);
--> statement-breakpoint
CREATE TABLE "employee_shifts" (
	"id" serial PRIMARY KEY NOT NULL,
	"company_id" integer DEFAULT current_setting('app.company_id')::int NOT NULL,
	"sip_id" text NOT NULL,
	"shift_id" integer NOT NULL,
	"from_day" date NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_shift_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_employee_fk" FOREIGN KEY ("company_id","sip_id") REFERENCES "public"."employees"("company_id","sip_id") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "employee_shifts_uq" ON "employee_shifts" USING btree ("company_id","sip_id","from_day");--> statement-breakpoint
ALTER TABLE "employee_shifts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "company_isolation" ON "employee_shifts" USING (company_id = current_setting('app.company_id')::int) WITH CHECK (company_id = current_setting('app.company_id')::int);
--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "arrival_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "departure_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "excused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_kind_check" CHECK ("kind" IS NULL OR "kind" IN ('weekly', 'alternate', 'holiday', 'trip', 'ncns', 'informed'));--> statement-breakpoint
ALTER TABLE "attendance_days" DROP CONSTRAINT "attendance_manual_check";--> statement-breakpoint
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_manual_check" CHECK (("source" = 'manual' AND ("status" IS NOT NULL OR "arrival_at" IS NOT NULL OR "departure_at" IS NOT NULL)) OR ("source" <> 'manual' AND "status" IS NULL AND "arrival_at" IS NULL AND "departure_at" IS NULL));
