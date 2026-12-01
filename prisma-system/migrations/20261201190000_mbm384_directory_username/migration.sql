-- AlterTable
ALTER TABLE "user_directory" ADD COLUMN     "username" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "user_directory_username_key" ON "user_directory"("username");

