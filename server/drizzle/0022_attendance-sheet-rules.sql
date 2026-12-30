ALTER TABLE "attendance_days" ADD COLUMN "leave_type_id" integer;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "leave_charged" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "shift_start" text;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD COLUMN "shift_end" text;--> statement-breakpoint
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_leave_type_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "sitting_plan" text;
