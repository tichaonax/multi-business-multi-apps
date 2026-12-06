-- MBM-393: each organization seals its backups with its own key (random,
-- 244 random bits from two UUIDs). A volatile default gives every existing row its
-- own value.
ALTER TABLE "organizations" ADD COLUMN "backupSealKey" TEXT NOT NULL DEFAULT replace((gen_random_uuid())::text || (gen_random_uuid())::text, '-'::text, ''::text);
