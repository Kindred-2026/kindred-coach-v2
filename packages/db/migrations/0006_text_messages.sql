CREATE TABLE "phone_codes_sent" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"number_key" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "phones" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"confirmed_at" timestamp with time zone,
	"code_hash" text,
	"code_expires_at" timestamp with time zone,
	"code_tries" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phones_number_check" CHECK ("phones"."number" ~ '^\+1[2-9][0-9]{9}$'),
	CONSTRAINT "phones_code_check" CHECK (("phones"."code_hash" is null) = ("phones"."code_expires_at" is null))
);
--> statement-breakpoint
ALTER TABLE "reminder_deliveries" DROP CONSTRAINT "reminder_deliveries_channel_check";--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD COLUMN "sms_on" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD COLUMN "sms_agreed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD COLUMN "sms_agreed_to" text;--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD COLUMN "sms_stopped" text;--> statement-breakpoint
ALTER TABLE "phone_codes_sent" ADD CONSTRAINT "phone_codes_sent_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phones" ADD CONSTRAINT "phones_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "phone_codes_sent_user_id_sent_at_idx" ON "phone_codes_sent" USING btree ("user_id","sent_at");--> statement-breakpoint
CREATE INDEX "phone_codes_sent_number_key_sent_at_idx" ON "phone_codes_sent" USING btree ("number_key","sent_at");--> statement-breakpoint
CREATE INDEX "phones_number_idx" ON "phones" USING btree ("number");--> statement-breakpoint
ALTER TABLE "reminder_deliveries" ADD CONSTRAINT "reminder_deliveries_channel_check" CHECK ("reminder_deliveries"."channel" in ('email', 'sms'));--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD CONSTRAINT "reminder_settings_sms_stopped_check" CHECK ("reminder_settings"."sms_stopped" in ('reply', 'undeliverable'));--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD CONSTRAINT "reminder_settings_sms_agreed_check" CHECK (not "reminder_settings"."sms_on" or ("reminder_settings"."sms_agreed_at" is not null and "reminder_settings"."sms_agreed_to" is not null));