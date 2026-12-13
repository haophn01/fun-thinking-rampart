CREATE TABLE "file_scan" (
	"sha256" text COLLATE "C" PRIMARY KEY NOT NULL,
	"state" text COLLATE "C" NOT NULL,
	"antivirus" text COLLATE "C",
	"threat" text COLLATE "C",
	"checked_at" text COLLATE "C" NOT NULL,
	CONSTRAINT "file_scan_sha256_check" CHECK (length("file_scan"."sha256") = 64 and "file_scan"."sha256" !~ '[^0-9a-f]'),
	CONSTRAINT "file_scan_state_check" CHECK ("file_scan"."state" in ('clean', 'not_checked', 'threat')),
	CONSTRAINT "file_scan_threat_check" CHECK (("file_scan"."state" = 'threat') = ("file_scan"."threat" is not null)
        and ("file_scan"."threat" is null or "file_scan"."threat" <> ''))
);
--> statement-breakpoint
CREATE TABLE "refused_upload" (
	"id" uuid PRIMARY KEY NOT NULL,
	"file_name" text COLLATE "C" NOT NULL,
	"sha256" text COLLATE "C" NOT NULL,
	"size" integer NOT NULL,
	"threat" text COLLATE "C" NOT NULL,
	"antivirus" text COLLATE "C",
	"place" text COLLATE "C" NOT NULL,
	"item_id" text COLLATE "C" NOT NULL,
	"uploaded_by" text COLLATE "C" NOT NULL,
	"uploaded_at" text COLLATE "C" NOT NULL,
	"reviewed_by" text COLLATE "C",
	"reviewed_at" text COLLATE "C",
	CONSTRAINT "refused_upload_sha256_check" CHECK (length("refused_upload"."sha256") = 64 and "refused_upload"."sha256" !~ '[^0-9a-f]'),
	CONSTRAINT "refused_upload_size_check" CHECK ("refused_upload"."size" >= 1),
	CONSTRAINT "refused_upload_threat_check" CHECK ("refused_upload"."threat" <> ''),
	CONSTRAINT "refused_upload_place_check" CHECK ("refused_upload"."place" in ('evidence', 'policy')),
	CONSTRAINT "refused_upload_reviewed_check" CHECK (("refused_upload"."reviewed_by" is null) = ("refused_upload"."reviewed_at" is null))
);
--> statement-breakpoint
ALTER TABLE "refused_upload" ADD CONSTRAINT "refused_upload_uploaded_by_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refused_upload" ADD CONSTRAINT "refused_upload_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;