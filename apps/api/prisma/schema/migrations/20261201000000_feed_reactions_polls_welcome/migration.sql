-- Company feed: emoji reactions, polls and new-joiner welcome posts. Additive only:
-- existing posts, likes and comments are untouched.

-- AlterEnum
ALTER TYPE "WpPostKind" ADD VALUE 'POLL';
ALTER TYPE "WpPostKind" ADD VALUE 'WELCOME';

-- AlterTable
ALTER TABLE "Post" ADD COLUMN "welcomeEmployeeId" TEXT,
ADD COLUMN "pollClosesAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PostReaction" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "reaction" VARCHAR(16) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostReaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostPollOption" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "label" VARCHAR(100) NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "PostPollOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostPollVote" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "optionId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PostPollVote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Post_welcomeEmployeeId_key" ON "Post"("welcomeEmployeeId");

-- CreateIndex
CREATE UNIQUE INDEX "PostReaction_postId_employeeId_reaction_key" ON "PostReaction"("postId", "employeeId", "reaction");

-- CreateIndex
CREATE INDEX "PostReaction_tenantId_postId_idx" ON "PostReaction"("tenantId", "postId");

-- CreateIndex
CREATE INDEX "PostPollOption_tenantId_postId_idx" ON "PostPollOption"("tenantId", "postId");

-- CreateIndex
CREATE UNIQUE INDEX "PostPollVote_postId_employeeId_key" ON "PostPollVote"("postId", "employeeId");

-- CreateIndex
CREATE INDEX "PostPollVote_tenantId_optionId_idx" ON "PostPollVote"("tenantId", "optionId");

-- AddForeignKey
ALTER TABLE "PostReaction" ADD CONSTRAINT "PostReaction_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostPollOption" ADD CONSTRAINT "PostPollOption_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostPollVote" ADD CONSTRAINT "PostPollVote_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostPollVote" ADD CONSTRAINT "PostPollVote_optionId_fkey" FOREIGN KEY ("optionId") REFERENCES "PostPollOption"("id") ON DELETE CASCADE ON UPDATE CASCADE;
