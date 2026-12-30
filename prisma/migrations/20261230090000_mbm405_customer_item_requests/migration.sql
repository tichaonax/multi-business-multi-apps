-- CreateTable
CREATE TABLE "customer_item_requests" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "details" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "productId" TEXT,
    "mergedIntoId" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastDemandAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "customer_item_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_item_request_demands" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "customerId" TEXT,
    "customerName" TEXT,
    "customerPhone" TEXT,
    "phoneKey" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "expectedBy" TIMESTAMP(3),
    "expectedLabel" TEXT,
    "notes" TEXT,
    "timesAsked" INTEGER NOT NULL DEFAULT 1,
    "lastAskedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_item_request_demands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_item_request_history" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "note" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_item_request_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_item_requests_businessId_status_idx" ON "customer_item_requests"("businessId", "status");

-- CreateIndex
CREATE INDEX "customer_item_request_demands_requestId_idx" ON "customer_item_request_demands"("requestId");

-- CreateIndex
CREATE INDEX "customer_item_request_demands_phoneKey_idx" ON "customer_item_request_demands"("phoneKey");

-- CreateIndex
CREATE INDEX "customer_item_request_history_requestId_idx" ON "customer_item_request_history"("requestId");

-- AddForeignKey
ALTER TABLE "customer_item_requests" ADD CONSTRAINT "customer_item_requests_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_item_requests" ADD CONSTRAINT "customer_item_requests_productId_fkey" FOREIGN KEY ("productId") REFERENCES "business_products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_item_request_demands" ADD CONSTRAINT "customer_item_request_demands_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "customer_item_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_item_request_demands" ADD CONSTRAINT "customer_item_request_demands_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "business_customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_item_request_history" ADD CONSTRAINT "customer_item_request_history_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "customer_item_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

