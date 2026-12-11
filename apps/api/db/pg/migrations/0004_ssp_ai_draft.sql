CREATE TABLE "ssp_ai_draft" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"assessment_id" text COLLATE "C" NOT NULL,
	"requirement_id" text COLLATE "C" NOT NULL,
	"state" text COLLATE "C" NOT NULL,
	"run_now" boolean DEFAULT false NOT NULL,
	"draft_text" text COLLATE "C",
	"model" text COLLATE "C",
	"prompt_version" text COLLATE "C",
	"rubric" text COLLATE "C",
	"failure" text COLLATE "C",
	"queued_by" text COLLATE "C" NOT NULL,
	"queued_at" text COLLATE "C" NOT NULL,
	"started_at" text COLLATE "C",
	"finished_at" text COLLATE "C",
	"decided_at" text COLLATE "C",
	"decided_by" text COLLATE "C",
	CONSTRAINT "ssp_ai_draft_state_check" CHECK ("ssp_ai_draft"."state" in ('queued', 'running', 'drafted', 'accepted', 'discarded', 'failed')),
	CONSTRAINT "ssp_ai_draft_drafted_check" CHECK ("ssp_ai_draft"."state" not in ('drafted', 'accepted')
        or ("ssp_ai_draft"."draft_text" is not null and "ssp_ai_draft"."model" is not null
        and "ssp_ai_draft"."prompt_version" is not null and "ssp_ai_draft"."rubric" is not null)),
	CONSTRAINT "ssp_ai_draft_decided_check" CHECK (("ssp_ai_draft"."state" not in ('accepted', 'discarded') or "ssp_ai_draft"."decided_at" is not null)
        and ("ssp_ai_draft"."state" <> 'accepted' or "ssp_ai_draft"."decided_by" is not null)),
	CONSTRAINT "ssp_ai_draft_failed_check" CHECK ("ssp_ai_draft"."state" <> 'failed' or "ssp_ai_draft"."failure" is not null),
	CONSTRAINT "ssp_ai_draft_nonempty_check" CHECK (("ssp_ai_draft"."model" is null or "ssp_ai_draft"."model" <> '')
        and ("ssp_ai_draft"."prompt_version" is null or "ssp_ai_draft"."prompt_version" <> '')
        and ("ssp_ai_draft"."failure" is null or "ssp_ai_draft"."failure" <> ''))
);
--> statement-breakpoint
ALTER TABLE "ssp_ai_draft" ADD CONSTRAINT "ssp_ai_draft_assessment_id_assessment_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."assessment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ssp_ai_draft" ADD CONSTRAINT "ssp_ai_draft_queued_by_user_id_fk" FOREIGN KEY ("queued_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ssp_ai_draft" ADD CONSTRAINT "ssp_ai_draft_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ssp_ai_draft_open_unique" ON "ssp_ai_draft" USING btree ("assessment_id","requirement_id") WHERE state in ('queued', 'running', 'drafted');