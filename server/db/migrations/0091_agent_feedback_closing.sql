ALTER TABLE "agent_feedback" ADD COLUMN "closed_at" bigint;--> statement-breakpoint
ALTER TABLE "agent_feedback" ADD COLUMN "closed_reason" text;--> statement-breakpoint
ALTER TABLE "agent_feedback" ADD COLUMN "closed_note" text;--> statement-breakpoint
ALTER TABLE "agent_feedback" ADD COLUMN "closed_by" text;