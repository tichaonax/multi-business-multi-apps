-- AlterTable
ALTER TABLE "wifi_token_sales" ADD COLUMN     "orderId" TEXT;

-- AlterTable
ALTER TABLE "r710_token_sales" ADD COLUMN     "orderId" TEXT;

-- CreateIndex
CREATE INDEX "wifi_token_sales_orderId_idx" ON "wifi_token_sales"("orderId");

-- CreateIndex
CREATE INDEX "r710_token_sales_orderId_idx" ON "r710_token_sales"("orderId");

-- AddForeignKey
ALTER TABLE "wifi_token_sales" ADD CONSTRAINT "wifi_token_sales_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "business_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "r710_token_sales" ADD CONSTRAINT "r710_token_sales_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "business_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

