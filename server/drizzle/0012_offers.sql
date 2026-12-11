ALTER TABLE "applications" ADD COLUMN "offer_token" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "offer" jsonb;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_offer_token_unique" UNIQUE("offer_token");--> statement-breakpoint
-- The pipeline no longer has Screening or Feedback received. Applications
-- standing there move to the stage before; stage_history keeps where they were.
UPDATE "applications" SET "current_stage" = 'application_received', "status" = CASE WHEN "status" = 'screening' THEN 'pending' ELSE "status" END WHERE "current_stage" = 'screening';
--> statement-breakpoint
UPDATE "applications" SET "current_stage" = 'interview_completed' WHERE "current_stage" = 'feedback_received';
