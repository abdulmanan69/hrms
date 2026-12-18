ALTER TABLE "attendance_days" DROP CONSTRAINT "attendance_status_check";--> statement-breakpoint
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_status_check" CHECK ("status" IS NULL OR "status" IN ('present', 'late', 'early_left', 'half_day', 'absent', 'leave', 'off'));
