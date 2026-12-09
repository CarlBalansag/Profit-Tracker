-- The user's own Dashboard note (one per user).
CREATE TABLE "DashboardNote" (
    "user_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DashboardNote_pkey" PRIMARY KEY ("user_id")
);

ALTER TABLE "DashboardNote" ADD CONSTRAINT "DashboardNote_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
