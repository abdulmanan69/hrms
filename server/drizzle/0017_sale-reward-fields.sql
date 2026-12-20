ALTER TABLE "sales" ADD COLUMN "client" text;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "discount" double precision;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "down_payment" double precision;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "cancelled_on" date;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "first_payment_on" date;
