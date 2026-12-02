-- A read email that could not be fetched again keeps its earlier read; this
-- records when that last happened so it is not retried for a week.
ALTER TABLE "EmailMessage" ADD COLUMN "fetch_failed_at" TIMESTAMP(3);
