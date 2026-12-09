/**
 * R710 Auto-Generation Service
 *
 * Background service that automatically generates tokens when inventory falls below threshold
 *
 * CRITICAL: Only generates tokens for accessible devices
 */

import { prisma } from '@/lib/prisma';
import { decrypt } from '@/lib/encryption';
import { getR710Executor } from '@/lib/r710/executors';
import { resolveR710Duration } from '@/lib/r710/duration-unit-map';

interface AutoGenerationResult {
  success: boolean;
  businessesProcessed: number;
  tokensGenerated: number;
  errors: string[];
  timestamp: Date;
}

/**
 * Check all businesses and auto-generate tokens where inventory is low
 *
 * This should be called periodically (e.g., every 10 minutes) by a background job
 */
export async function runAutoGenerationCheck(): Promise<AutoGenerationResult> {
  const startTime = Date.now();
  const result: AutoGenerationResult = {
    success: true,
    businessesProcessed: 0,
    tokensGenerated: 0,
    errors: [],
    timestamp: new Date()
  };

  console.log('[R710 Auto-Gen] Starting auto-generation check...');

  try {
    // Get all active R710 integrations
    const integrations = await prisma.r710BusinessIntegrations.findMany({
      where: { isActive: true },
      include: {
        device_registry: true,
        businesses: {
          select: {
            id: true,
            name: true
          }
        }
      }
    });

    console.log(`[R710 Auto-Gen] Found ${integrations.length} active integration(s)`);

    // Process each business
    for (const integration of integrations) {
      try {
        await processBusinessAutoGeneration(integration, result);
        result.businessesProcessed++;
      } catch (error) {
        const errorMsg = `Business ${integration.businesses.name}: ${error instanceof Error ? error.message : 'Unknown error'}`;
        console.error(`[R710 Auto-Gen] ${errorMsg}`);
        result.errors.push(errorMsg);
      }
    }

    const duration = Date.now() - startTime;
    console.log(
      `[R710 Auto-Gen] Check complete in ${duration}ms: ` +
      `processed=${result.businessesProcessed}, ` +
      `generated=${result.tokensGenerated}, ` +
      `errors=${result.errors.length}`
    );

    result.success = result.errors.length === 0;

  } catch (error) {
    console.error('[R710 Auto-Gen] Fatal error:', error);
    result.success = false;
    result.errors.push(`Fatal error: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }

  return result;
}

/** MBM-395: R710 sync logs are kept this long (nothing reads more than the last 24 hours) */
export const SYNC_LOG_KEEP_DAYS = 30

/** MBM-395: delete R710 sync logs older than SYNC_LOG_KEEP_DAYS; returns how many */
export async function trimR710SyncLogs(): Promise<number> {
  const before = new Date(Date.now() - SYNC_LOG_KEEP_DAYS * 24 * 60 * 60 * 1000)
  const { count } = await prisma.r710SyncLogs.deleteMany({ where: { syncedAt: { lt: before } } })
  return count
}

/**
 * Process auto-generation for a single business
 */
async function processBusinessAutoGeneration(
  integration: any,
  result: AutoGenerationResult
): Promise<void> {
  const businessId = integration.businessId;
  const businessName = integration.businesses.name;
  const device = integration.device_registry;
  const genStartTime = Date.now();

  // CRITICAL: Check if device is accessible
  const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
  const isAccessible =
    device.connectionStatus === 'CONNECTED' &&
    device.lastHealthCheck &&
    device.lastHealthCheck >= fiveMinutesAgo;

  if (!isAccessible) {
    console.log(
      `[R710 Auto-Gen] Skipping ${businessName} - Device ${device.ipAddress} not accessible ` +
      `(status: ${device.connectionStatus}, last check: ${device.lastHealthCheck})`
    );

    // MBM-395: log a skip at most once a day per business and device (it used
    // to be every 10 minutes: ~1,700 rows a day). The R710 alerts and stats
    // look at the last 24 hours, so they still see it.
    const loggedToday = await prisma.r710SyncLogs.findFirst({
      where: {
        businessId,
        deviceRegistryId: integration.deviceRegistryId,
        status: 'DEVICE_UNREACHABLE',
        syncedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
      },
      select: { id: true }
    }).catch(() => null);
    if (loggedToday) return;

    // Log skipped generation
    await prisma.r710SyncLogs.create({
      data: {
        businessId,
        deviceRegistryId: integration.deviceRegistryId,
        syncType: 'AUTO_GENERATION',
        status: 'DEVICE_UNREACHABLE',
        tokensChecked: 0,
        tokensUpdated: 0,
        syncDurationMs: Date.now() - genStartTime
      }
    }).catch(err => {
      console.error('[R710 Auto-Gen] Failed to log skip:', err);
    });

    return;
  }

  // Get WLAN for this business
  const wlan = await prisma.r710Wlans.findFirst({
    where: {
      businessId,
      deviceRegistryId: integration.deviceRegistryId
    }
  });

  if (!wlan) {
    console.log(`[R710 Auto-Gen] Skipping ${businessName} - No WLAN found`);
    return;
  }

  // Get this business's active token configurations. Missing the businessId
  // filter here (as this previously-dormant code did before it was ever
  // wired to a real scheduler) would check every OTHER business's configs
  // against THIS business's token pool too — always reading as "0
  // available" for those and generating tokens under the wrong
  // business/WLAN/config combination.
  const configs = await prisma.r710TokenConfigs.findMany({
    where: { isActive: true, businessId }
  });

  // Check inventory for each config
  let totalGenerated = 0;
  let hasError = false;
  let errorMessage = '';

  for (const config of configs) {
    const availableCount = await prisma.r710Tokens.count({
      where: {
        businessId,
        tokenConfigId: config.id,
        status: 'AVAILABLE'
      }
    });

    // Per-package config, not a hardcoded default — each package can have
    // its own threshold/quantity (both already default to 5/20 in the
    // schema, which is why this bug was invisible until an admin actually
    // customized a package's values).
    const threshold = config.autoGenerateThreshold;
    const quantityToGenerate = config.autoGenerateQuantity;

    if (availableCount < threshold) {
      console.log(
        `[R710 Auto-Gen] ${businessName} - Config "${config.name}" has ${availableCount} tokens (< ${threshold}). Generating ${quantityToGenerate}...`
      );

      try {
        const generated = await generateTokensForConfig(
          businessId,
          config,
          wlan,
          device,
          quantityToGenerate
        );

        result.tokensGenerated += generated;
        totalGenerated += generated;

        console.log(
          `[R710 Auto-Gen] ${businessName} - Successfully generated ${generated} tokens for "${config.name}"`
        );
      } catch (error) {
        const errorMsg = `Failed to generate tokens for ${businessName} / ${config.name}: ${error instanceof Error ? error.message : 'Unknown error'}`;
        console.error(`[R710 Auto-Gen] ${errorMsg}`);
        result.errors.push(errorMsg);
        hasError = true;
        errorMessage = errorMsg;
      }
    }
  }

  // Log generation result
  await prisma.r710SyncLogs.create({
    data: {
      businessId,
      deviceRegistryId: integration.deviceRegistryId,
      syncType: 'AUTO_GENERATION',
      status: hasError ? 'ERROR' : 'SUCCESS',
      tokensChecked: configs.length,
      tokensUpdated: totalGenerated,
      errorMessage: hasError ? errorMessage : null,
      syncDurationMs: Date.now() - genStartTime
    }
  }).catch(err => {
    console.error('[R710 Auto-Gen] Failed to log generation:', err);
  });
}

/**
 * Generate tokens for a specific configuration
 */
async function generateTokensForConfig(
  businessId: string,
  config: any,
  wlan: any,
  device: any,
  quantity: number
): Promise<number> {
  const executor = getR710Executor(device.connectionMode);
  const adminPassword = decrypt(device.encryptedAdminPassword);
  const { duration: apiDuration, durationUnit: apiDurationUnit } = resolveR710Duration(config.durationValue, config.durationUnit);

  const result = await executor.generateTokens(
    {
      deviceRegistryId: device.id,
      ipAddress: device.ipAddress,
      adminUsername: device.adminUsername,
      adminPassword
    },
    {
      wlanName: wlan.ssid,
      count: quantity,
      duration: apiDuration,
      durationUnit: apiDurationUnit,
      deviceLimit: config.deviceLimit || 2
    }
  );

  if (!result.success || !result.tokens || result.tokens.length === 0) {
    throw new Error(result.error || 'No tokens were generated by R710 device');
  }

  // Store tokens in database — convert to seconds for validTimeSeconds and to
  // ms for the expiry calc. Uses apiDuration/apiDurationUnit (already
  // week-to-day converted above), not the config's raw stored value, so this
  // stays in sync with what was actually sent to the device.
  const durationSeconds = apiDurationUnit === 'day'
    ? apiDuration * 86400
    : apiDuration * 3600; // 'hour'

  const now = new Date();
  const expiresAt = new Date(now.getTime() + durationSeconds * 1000);

  const tokensToCreate = result.tokens.map(token => ({
    businessId,
    wlanId: wlan.id,
    tokenConfigId: config.id,
    username: token.username,
    password: token.password,
    status: 'AVAILABLE' as const,
    validTimeSeconds: durationSeconds,
    expiresAtR710: expiresAt,
    createdAtR710: now,
    lastSyncedAt: now
  }));

  const createdTokens = await prisma.r710Tokens.createMany({
    data: tokensToCreate
  });

  return createdTokens.count;
}

/**
 * Get auto-generation statistics for monitoring
 */
export async function getAutoGenerationStats() {
  // Get businesses with low token inventory
  const configs = await prisma.r710TokenConfigs.findMany({
    where: { isActive: true },
    select: { id: true, name: true }
  });

  const integrations = await prisma.r710BusinessIntegrations.findMany({
    where: { isActive: true },
    select: {
      businessId: true,
      businesses: {
        select: {
          name: true
        }
      }
    }
  });

  const lowStockBusinesses = [];

  for (const integration of integrations) {
    for (const config of configs) {
      const availableCount = await prisma.r710Tokens.count({
        where: {
          businessId: integration.businessId,
          tokenConfigId: config.id,
          status: 'AVAILABLE'
        }
      });

      if (availableCount < 5) {
        lowStockBusinesses.push({
          businessId: integration.businessId,
          businessName: integration.businesses.name,
          configId: config.id,
          configName: config.name,
          availableCount
        });
      }
    }
  }

  return {
    totalBusinesses: integrations.length,
    totalConfigs: configs.length,
    lowStockBusinesses
  };
}
