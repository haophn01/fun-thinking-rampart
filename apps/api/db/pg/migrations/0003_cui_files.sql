ALTER TABLE "evidence_version" DROP CONSTRAINT "evidence_version_kind_check";--> statement-breakpoint
ALTER TABLE "evidence_version" ADD CONSTRAINT "evidence_version_kind_check" CHECK (("evidence_version"."contains_cui" = false and "evidence_version"."file_name" is not null and "evidence_version"."size" is not null
        and "evidence_version"."sha256" is not null and "evidence_version"."storage_key" is not null
        and length("evidence_version"."sha256") = 64 and "evidence_version"."sha256" !~ '[^0-9a-f]'
        and "evidence_version"."size" >= 1
        and "evidence_version"."reference_location" is null and "evidence_version"."reference_note" is null)
        or ("evidence_version"."contains_cui" = true and "evidence_version"."file_name" is not null and "evidence_version"."size" is not null
        and "evidence_version"."sha256" is not null and "evidence_version"."storage_key" is not null
        and length("evidence_version"."sha256") = 64 and "evidence_version"."sha256" !~ '[^0-9a-f]'
        and "evidence_version"."size" >= 1
        and "evidence_version"."reference_location" is null and "evidence_version"."reference_note" is null)
        or ("evidence_version"."contains_cui" = true and "evidence_version"."file_name" is null and "evidence_version"."size" is null
        and "evidence_version"."sha256" is null and "evidence_version"."storage_key" is null
        and "evidence_version"."reference_location" is not null));