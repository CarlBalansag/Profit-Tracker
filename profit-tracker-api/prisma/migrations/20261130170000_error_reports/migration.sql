-- App errors and "Report an issue" messages, sent to Discord and listed by
-- the /recap command (services/errorReports.js).
CREATE TABLE "ErrorReport" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "detail" TEXT,
    "page" TEXT,
    "app_version" TEXT,
    "user_id" TEXT,
    "user_agent" TEXT,
    "count" INTEGER NOT NULL DEFAULT 1,
    "first_seen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_notified_at" TIMESTAMP(3),
    "notified_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ErrorReport_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ErrorReport_fingerprint_key" ON "ErrorReport"("fingerprint");
CREATE INDEX "ErrorReport_last_seen_idx" ON "ErrorReport"("last_seen");
