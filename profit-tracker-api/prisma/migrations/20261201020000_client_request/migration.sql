-- One save per tap: a create sent again with the same request_id returns the
-- first result instead of saving a second record.
CREATE TABLE "ClientRequest" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClientRequest_user_id_request_id_key" ON "ClientRequest"("user_id", "request_id");
CREATE INDEX "ClientRequest_created_at_idx" ON "ClientRequest"("created_at");

ALTER TABLE "ClientRequest" ADD CONSTRAINT "ClientRequest_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
