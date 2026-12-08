-- AlterEnum
ALTER TYPE "WpPostKind" ADD VALUE 'BIRTHDAY';
ALTER TYPE "WpPostKind" ADD VALUE 'ANNIVERSARY';

-- AlterTable
ALTER TABLE "Post" ADD COLUMN "celebrationEmployeeId" TEXT,
ADD COLUMN "celebrationKey" TEXT,
ADD COLUMN "celebrationYears" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "Post_celebrationKey_key" ON "Post"("celebrationKey");
