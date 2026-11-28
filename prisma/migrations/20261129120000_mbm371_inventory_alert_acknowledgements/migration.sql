-- MBM-371: remember acknowledged inventory alerts
CREATE TABLE "inventory_alert_acknowledgements" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "alertKey" TEXT NOT NULL,
    "stockAtAck" INTEGER NOT NULL,
    "acknowledgedBy" TEXT NOT NULL,
    "acknowledgedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_alert_acknowledgements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "inventory_alert_acknowledgements_businessId_alertKey_key" ON "inventory_alert_acknowledgements"("businessId", "alertKey");

ALTER TABLE "inventory_alert_acknowledgements" ADD CONSTRAINT "inventory_alert_acknowledgements_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
