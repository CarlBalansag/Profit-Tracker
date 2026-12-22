-- AlterTable
ALTER TABLE "User" ADD COLUMN     "display_name" TEXT,
ADD COLUMN     "handle" TEXT;

-- AlterTable
ALTER TABLE "NotificationSettings" ADD COLUMN     "new_follower" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "FriendSettings" (
    "user_id" TEXT NOT NULL,
    "default_buys" BOOLEAN NOT NULL DEFAULT true,
    "default_sales" BOOLEAN NOT NULL DEFAULT true,
    "default_profit" BOOLEAN NOT NULL DEFAULT false,
    "buy_delay_minutes" INTEGER NOT NULL DEFAULT 0,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FriendSettings_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "Follow" (
    "id" TEXT NOT NULL,
    "follower_id" TEXT NOT NULL,
    "followee_id" TEXT NOT NULL,
    "share_buys" BOOLEAN NOT NULL DEFAULT true,
    "share_sales" BOOLEAN NOT NULL DEFAULT true,
    "share_profit" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Follow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowBlock" (
    "blocker_id" TEXT NOT NULL,
    "blocked_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowBlock_pkey" PRIMARY KEY ("blocker_id","blocked_id")
);

-- CreateTable
CREATE TABLE "FriendInvite" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "consumed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FriendInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Follow_followee_id_idx" ON "Follow"("followee_id");

-- CreateIndex
CREATE UNIQUE INDEX "Follow_follower_id_followee_id_key" ON "Follow"("follower_id", "followee_id");

-- CreateIndex
CREATE INDEX "FollowBlock_blocked_id_idx" ON "FollowBlock"("blocked_id");

-- CreateIndex
CREATE UNIQUE INDEX "FriendInvite_token_hash_key" ON "FriendInvite"("token_hash");

-- CreateIndex
CREATE INDEX "FriendInvite_user_id_idx" ON "FriendInvite"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "User_handle_key" ON "User"("handle");

-- AddForeignKey
ALTER TABLE "FriendSettings" ADD CONSTRAINT "FriendSettings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Follow" ADD CONSTRAINT "Follow_follower_id_fkey" FOREIGN KEY ("follower_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Follow" ADD CONSTRAINT "Follow_followee_id_fkey" FOREIGN KEY ("followee_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowBlock" ADD CONSTRAINT "FollowBlock_blocker_id_fkey" FOREIGN KEY ("blocker_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowBlock" ADD CONSTRAINT "FollowBlock_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FriendInvite" ADD CONSTRAINT "FriendInvite_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FriendInvite" ADD CONSTRAINT "FriendInvite_consumed_by_id_fkey" FOREIGN KEY ("consumed_by_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

