CREATE TABLE "reminder_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"day" date NOT NULL,
	"channel" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_deliveries_once_key" UNIQUE("user_id","kind","day","channel"),
	CONSTRAINT "reminder_deliveries_kind_check" CHECK ("reminder_deliveries"."kind" in ('morning', 'evening')),
	CONSTRAINT "reminder_deliveries_channel_check" CHECK ("reminder_deliveries"."channel" in ('email')),
	CONSTRAINT "reminder_deliveries_status_check" CHECK ("reminder_deliveries"."status" in ('queued', 'sending', 'sent', 'skipped', 'failed', 'missed')),
	CONSTRAINT "reminder_deliveries_reason_check" CHECK ("reminder_deliveries"."reason" ~ '^[a-z_]{1,40}$')
);
--> statement-breakpoint
CREATE TABLE "reminder_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"time_zone" text NOT NULL,
	"email_on" boolean DEFAULT false NOT NULL,
	"email_agreed_at" timestamp with time zone,
	"email_agreed_to" text,
	"email_stopped" text,
	"stop_token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_settings_stop_token_unique" UNIQUE("stop_token"),
	CONSTRAINT "reminder_settings_time_zone_check" CHECK (char_length("reminder_settings"."time_zone") between 1 and 64),
	CONSTRAINT "reminder_settings_email_stopped_check" CHECK ("reminder_settings"."email_stopped" in ('link', 'undeliverable')),
	CONSTRAINT "reminder_settings_email_agreed_check" CHECK (not "reminder_settings"."email_on" or ("reminder_settings"."email_agreed_at" is not null and "reminder_settings"."email_agreed_to" is not null)),
	CONSTRAINT "reminder_settings_stop_token_check" CHECK (char_length("reminder_settings"."stop_token") >= 32)
);
--> statement-breakpoint
CREATE TABLE "reminders" (
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"at" text NOT NULL,
	"on" boolean DEFAULT false NOT NULL,
	"next_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminders_user_id_kind_pk" PRIMARY KEY("user_id","kind"),
	CONSTRAINT "reminders_kind_check" CHECK ("reminders"."kind" in ('morning', 'evening')),
	CONSTRAINT "reminders_at_check" CHECK ("reminders"."at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "reminders_next_at_check" CHECK ("reminders"."on" = ("reminders"."next_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "reminder_deliveries" ADD CONSTRAINT "reminder_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD CONSTRAINT "reminder_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reminder_deliveries_unfinished_idx" ON "reminder_deliveries" USING btree ("due_at") WHERE "reminder_deliveries"."status" in ('queued', 'sending');--> statement-breakpoint
CREATE INDEX "reminder_deliveries_created_at_idx" ON "reminder_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "reminders_next_at_idx" ON "reminders" USING btree ("next_at") WHERE "reminders"."next_at" is not null;