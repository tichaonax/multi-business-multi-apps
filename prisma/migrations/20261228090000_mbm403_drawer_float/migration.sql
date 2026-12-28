-- MBM-403 Phase 2: cash kept in the drawer when internal loans are repaid at EOD
ALTER TABLE "businesses" ADD COLUMN "drawerFloat" DECIMAL(12,2) NOT NULL DEFAULT 100;
