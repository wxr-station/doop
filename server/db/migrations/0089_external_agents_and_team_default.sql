CREATE TABLE "agent_team_settings" (
	"scope" text PRIMARY KEY NOT NULL,
	"default_agent" text,
	"updated_by" text NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "custom_agents" ADD COLUMN "external" boolean DEFAULT false NOT NULL;