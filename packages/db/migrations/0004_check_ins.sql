CREATE TABLE "evening_reflections" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"mood" text,
	"went_well" text,
	"was_hard" text,
	"intention" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evening_reflections_user_id_day_pk" PRIMARY KEY("user_id","day"),
	CONSTRAINT "evening_reflections_mood_check" CHECK ("evening_reflections"."mood" in ('great', 'good', 'okay', 'difficult', 'rough')),
	CONSTRAINT "evening_reflections_length_check" CHECK (char_length("evening_reflections"."went_well") <= 2000 and char_length("evening_reflections"."was_hard") <= 2000 and char_length("evening_reflections"."intention") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "gratitude_entries" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gratitude_entries_user_id_day_pk" PRIMARY KEY("user_id","day"),
	CONSTRAINT "gratitude_entries_content_check" CHECK (char_length("gratitude_entries"."content") between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "habit_checks" (
	"habit_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "habit_checks_habit_id_day_pk" PRIMARY KEY("habit_id","day")
);
--> statement-breakpoint
CREATE TABLE "habits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"started_on" date NOT NULL,
	"archived_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "habits_id_user_id_key" UNIQUE("id","user_id"),
	CONSTRAINT "habits_name_check" CHECK (char_length("habits"."name") between 1 and 100),
	CONSTRAINT "habits_description_check" CHECK (char_length("habits"."description") <= 500),
	CONSTRAINT "habits_archived_on_check" CHECK ("habits"."archived_on" >= "habits"."started_on")
);
--> statement-breakpoint
CREATE TABLE "morning_check_ins" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"mental_load" text,
	"goals" text[] DEFAULT '{}' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "morning_check_ins_user_id_day_pk" PRIMARY KEY("user_id","day"),
	CONSTRAINT "morning_check_ins_mental_load_check" CHECK ("morning_check_ins"."mental_load" in ('clear', 'scattered', 'heavy', 'overwhelmed')),
	CONSTRAINT "morning_check_ins_goals_check" CHECK (cardinality("morning_check_ins"."goals") <= 3),
	CONSTRAINT "morning_check_ins_note_check" CHECK (char_length("morning_check_ins"."note") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "evening_reflections" ADD CONSTRAINT "evening_reflections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gratitude_entries" ADD CONSTRAINT "gratitude_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habit_checks" ADD CONSTRAINT "habit_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habit_checks" ADD CONSTRAINT "habit_checks_habit_id_user_id_habits_fk" FOREIGN KEY ("habit_id","user_id") REFERENCES "public"."habits"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "habits" ADD CONSTRAINT "habits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "morning_check_ins" ADD CONSTRAINT "morning_check_ins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "habit_checks_user_id_day_idx" ON "habit_checks" USING btree ("user_id","day");--> statement-breakpoint
CREATE INDEX "habits_user_id_idx" ON "habits" USING btree ("user_id");