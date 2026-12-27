import { prisma } from './prisma';
import crypto from 'crypto';

export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'DELETE'
  | 'LOGIN'
  | 'LOGOUT'
  | 'LOGIN_FAILED'
  | 'SESSION_CREATED'
  | 'SESSION_DESTROYED'
  | 'PERMISSION_CHANGED'
  | 'ACCOUNT_LOCKED'
  | 'ACCOUNT_UNLOCKED'
  | 'PASSWORD_RESET'
  | 'BUSINESS_CREATED'
  | 'BUSINESS_UPDATED'
  | 'EMPLOYEE_HIRED'
  | 'EMPLOYEE_TERMINATED'
  | 'CONTRACT_SIGNED'
  | 'ROLE_CHANGED'
  | 'DATA_EXPORT'
  | 'DATA_IMPORT'
  | 'BACKUP_CREATED'
  | 'BACKUP_RESTORED'
  | 'PAYMENT_REVERSED_TO_PETTY_CASH'
  | 'PAYMENT_REVERSED'
  | 'EXPENSE_ACCOUNT_TRANSFER'
  | 'EXPENSE_ACCOUNT_BALANCE_ADJUSTED'
  | 'PAYROLL_ACCOUNT_BALANCE_ADJUSTED'
  | 'PAYROLL_BUSINESS_CONTRIBUTION_ADJUSTED'
  | 'BUSINESS_ACCOUNT_BALANCE_ADJUSTED'
  | 'CASH_BOX_BALANCE_ADJUSTED'
  | 'RECEIPT_SUBMITTED'
  | 'RECEIPT_APPROVED'
  | 'RECEIPT_AMENDED'
  | 'RECEIPT_DELETED'
  | 'RECEIPT_OVER_LIMIT_OVERRIDE'
  | 'PRODUCT_PRICE_UPDATED'
  // MBM-351
  | 'USER_SESSIONS_SIGNED_OUT'
  | 'USER_SUSPENDED'
  | 'USER_SUSPENSION_LIFTED'
  | 'PRODUCT_STOCK_ADJUSTED'
  | 'PRODUCT_IMAGE_UPDATED'
  | 'PRODUCT_BULK_PACK_CORRECTED'
  | 'PRODUCT_BULK_STOCK_CONVERTED'
  | 'PRODUCT_ZEROED_OUT'
  | 'USER_CREATED'
  | 'USER_DEACTIVATED'
  | 'USER_REACTIVATED'
  | 'USER_EMPLOYEE_LINKED'
  | 'USER_EMPLOYEE_UNLINKED'
  | 'EMPLOYEE_STATUS_SYNC'
  | 'CONTRACT_APPROVED'
  | 'CONTRACT_TERMINATED'
  | 'CONTRACT_BENEFIT_ADDED'
  | 'CONTRACT_BENEFIT_REMOVED'
  | 'BUSINESS_REACTIVATED'
  | 'BUSINESS_HARD_DELETED'
  | 'BUSINESS_DEACTIVATED'
  | 'BUSINESS_TARGET_ENABLED'
  | 'BUSINESS_TARGET_DISABLED'
  | 'BUSINESS_TARGET_BUFFER_CHANGED'
  | 'BUSINESS_TARGET_COMMITMENT_CHANGED'
  | 'BUSINESS_TARGET_DAY_ADJUSTED'
  | 'BUSINESS_TARGET_LINE_OVERRIDDEN'
  | 'BUSINESS_TARGET_OVERRIDDEN'
  | 'CONTRACTOR_LOGIN_PROVISIONED'
  | 'CONTRACTOR_LOGIN_REACTIVATED'
  | 'CONTRACTOR_LOGIN_PASSWORD_RESET'
  | 'CONTRACTOR_LOGIN_REVOKED'
  | 'VEHICLE_LICENSE_CREATED'
  | 'VEHICLE_LICENSE_UPDATED'
  | 'VEHICLE_LICENSE_DEACTIVATED'
  | 'VEHICLE_STATUS_CHANGED'
  | 'COMBO_ITEM_NO_RECEIPT_MARKED'
  | 'COMBO_ITEM_NO_RECEIPT_CLEARED'
  // MBM-396: back entry (paper sales entered later under their date)
  | 'BACK_ENTRY_DAY_STARTED'
  | 'BACK_ENTRY_DAY_SUBMITTED'
  | 'BACK_ENTRY_DAY_APPROVED'
  // MBM-403: requests when funds are short, borrowing between a business's own accounts
  | 'EXPENSE_REQUEST_FUNDS_SHORT'
  | 'INTERNAL_LOAN_BORROWED'
  | 'INTERNAL_LOAN_REPAID';

export type AuditEntityType =
  | 'User'
  | 'Business'
  | 'Employee'
  | 'BusinessMembership'
  | 'EmployeeContract'
  | 'Session'
  | 'Authentication'
  | 'Permission'
  | 'SystemConfig'
  | 'DataExport'
  | 'DataImport'
  | 'Backup'
  | 'PaymentReversalLog'
  | 'ExpenseAccountTransfer'
  | 'ExpenseAccount'
  | 'PayrollAccount'
  | 'BusinessAccount'
  | 'CashBox'
  | 'ExpensePaymentReceipt'
  | 'Product'
  | 'Order'
  | 'Contract'
  | 'ReferenceData'
  | 'BusinessTargetConfig'
  | 'BusinessTargetCommitment'
  | 'BusinessTargetDayAdjustment'
  | 'VehicleLicense'
  | 'Vehicle'
  | 'ComboPaymentRequestItem'
  | 'BackEntryDay'
  | 'InternalLoan'
  | 'ExpenseAccountPayment'
  | 'PettyCashRequest';

export interface AuditLogEntry {
  userId: string;
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: string;
  oldValues?: Record<string, any>;
  newValues?: Record<string, any>;
  metadata?: Record<string, any>;
  ipAddress?: string;
  userAgent?: string;
  businessId?: string;
}

export interface AuditContext {
  userId: string;
  ipAddress?: string;
  userAgent?: string;
  sessionId?: string;
  businessId?: string;
}

/**
 * Generate a hash for audit log integrity verification
 */
function generateAuditHash(entry: AuditLogEntry, timestamp: Date): string {
  const data = JSON.stringify({
    ...entry,
    timestamp: timestamp.toISOString(),
  });
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Create an audit log entry with integrity verification
 */
export async function createAuditLog(entry: AuditLogEntry): Promise<void> {
  try {
    const timestamp = new Date();
  const hash = generateAuditHash(entry, timestamp);
  // Use the hash as deterministic id for audit entries when not provided
  const id = hash

    await prisma.auditLogs.create({
      data: {
        id,
        userId: entry.userId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        // Prisma JSON fields prefer undefined over null for optional values
        oldValues: entry.oldValues ?? undefined,
        newValues: entry.newValues ?? undefined,
        timestamp,
        metadata: {
          ...entry.metadata,
          ipAddress: entry.ipAddress,
          userAgent: entry.userAgent,
          businessId: entry.businessId,
          hash,
        },
        tableName: getTableNameFromEntityType(entry.entityType),
        recordId: entry.entityId,
        changes: entry.oldValues && entry.newValues ?
          generateChangeLog(entry.oldValues, entry.newValues) : undefined,
        details: {
          action: entry.action,
          entityType: entry.entityType,
          timestamp: timestamp.toISOString(),
        }
      },
    });
  } catch (error) {
    // Log error but don't throw to avoid breaking main operations
    console.error('Failed to create audit log:', error);
  }
}

/**
 * Generate detailed change log between old and new values
 */
function generateChangeLog(oldValues: Record<string, any>, newValues: Record<string, any>): Record<string, any> {
  const changes: Record<string, any> = {};

  // Check for changed values
  for (const [key, newValue] of Object.entries(newValues)) {
    const oldValue = oldValues[key];
    if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
      changes[key] = {
        from: oldValue,
        to: newValue
      };
    }
  }

  // Check for removed values
  for (const [key, oldValue] of Object.entries(oldValues)) {
    if (!(key in newValues)) {
      changes[key] = {
        from: oldValue,
        to: null
      };
    }
  }

  return changes;
}

/**
 * Map entity type to database table name
 */
function getTableNameFromEntityType(entityType: AuditEntityType): string {
  const mapping: Partial<Record<AuditEntityType, string>> = {
    'User': 'users',
    'BackEntryDay': 'back_entry_days',
    'Business': 'businesses',
    'Employee': 'employees',
    'BusinessMembership': 'business_memberships',
    'EmployeeContract': 'employee_contracts',
    'Session': 'sessions',
    'Authentication': 'auth_events',
    'Permission': 'permissions',
    'SystemConfig': 'system_config',
    'DataExport': 'data_exports',
    'DataImport': 'data_imports',
    'Backup': 'backups'
  };

  return mapping[entityType] || 'unknown';
}

/**
 * Audit helper for CREATE operations
 */
export async function auditCreate(
  context: AuditContext,
  entityType: AuditEntityType,
  entityId: string,
  newValues: Record<string, any>,
  metadata?: Record<string, any>
): Promise<void> {
  await createAuditLog({
    userId: context.userId,
    action: 'CREATE',
    entityType,
    entityId,
    newValues,
    metadata,
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
    businessId: context.businessId,
  });
}

/**
 * Audit helper for UPDATE operations
 */
export async function auditUpdate(
  context: AuditContext,
  entityType: AuditEntityType,
  entityId: string,
  oldValues: Record<string, any>,
  newValues: Record<string, any>,
  metadata?: Record<string, any>
): Promise<void> {
  await createAuditLog({
    userId: context.userId,
    action: 'UPDATE',
    entityType,
    entityId,
    oldValues,
    newValues,
    metadata,
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
    businessId: context.businessId,
  });
}

/**
 * Audit helper for DELETE operations
 */
export async function auditDelete(
  context: AuditContext,
  entityType: AuditEntityType,
  entityId: string,
  oldValues: Record<string, any>,
  metadata?: Record<string, any>
): Promise<void> {
  await createAuditLog({
    userId: context.userId,
    action: 'DELETE',
    entityType,
    entityId,
    oldValues,
    metadata,
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
    businessId: context.businessId,
  });
}

/**
 * Audit helper for authentication events
 */
export async function auditAuthentication(
  userId: string,
  action: 'LOGIN' | 'LOGOUT' | 'LOGIN_FAILED',
  metadata?: Record<string, any>,
  ipAddress?: string,
  userAgent?: string
): Promise<void> {
  await createAuditLog({
    userId,
    action,
    entityType: 'Authentication',
    entityId: userId,
    metadata,
    ipAddress,
    userAgent,
  });
}

/**
 * Audit helper for data operations
 */
export async function auditDataOperation(
  context: AuditContext,
  action: 'DATA_EXPORT' | 'DATA_IMPORT' | 'BACKUP_CREATED' | 'BACKUP_RESTORED',
  operationId: string,
  metadata?: Record<string, any>
): Promise<void> {
  const entityType = action.startsWith('BACKUP') ? 'Backup' :
                    action.includes('EXPORT') ? 'DataExport' : 'DataImport';

  await createAuditLog({
    userId: context.userId,
    action,
    entityType,
    entityId: operationId,
    metadata,
    ipAddress: context.ipAddress,
    userAgent: context.userAgent,
    businessId: context.businessId,
  });
}

/**
 * Get audit trail for a specific entity
 */
export async function getEntityAuditTrail(
  entityType: AuditEntityType,
  entityId: string,
  limit: number = 50
) {
  return await prisma.auditLogs.findMany({
    where: {
      entityType,
      entityId,
    },
    include: {
      users: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
    orderBy: {
      timestamp: 'desc',
    },
    take: limit,
  });
}

/**
 * Detect suspicious audit patterns
 */
export async function detectSuspiciousActivity(timeWindowHours: number = 24): Promise<{
  multipleFailedLogins: any[];
  bulkOperations: any[];
  unusualPermissionChanges: any[];
  rapidDataOperations: any[];
}> {
  const timeThreshold = new Date(Date.now() - timeWindowHours * 60 * 60 * 1000);

  // Multiple failed logins from same IP
  const multipleFailedLogins = (await prisma.$queryRaw`
    SELECT
      JSON_EXTRACT(metadata, '$.ipAddress') as ipAddress,
      COUNT(*) as failedAttempts,
      MAX(timestamp) as lastAttempt,
      GROUP_CONCAT(DISTINCT user_id) as userIds
    FROM audit_logs
    WHERE action = 'LOGIN_FAILED'
      AND timestamp > ${timeThreshold}
      AND JSON_EXTRACT(metadata, '$.ipAddress') IS NOT NULL
    GROUP BY JSON_EXTRACT(metadata, '$.ipAddress')
    HAVING COUNT(*) >= 5
    ORDER BY failedAttempts DESC
  `) as any[];

  // Bulk operations (many actions by same user in short time)
  const bulkOperations = (await prisma.$queryRaw`
    SELECT
      user_id as userId,
      action,
      entity_type as entityType,
      COUNT(*) as actionCount,
      MIN(timestamp) as firstAction,
      MAX(timestamp) as lastAction,
      JSON_EXTRACT(metadata, '$.businessId') as businessId
    FROM audit_logs
    WHERE timestamp > ${timeThreshold}
      AND action IN ('CREATE', 'UPDATE', 'DELETE', 'DATA_EXPORT', 'DATA_IMPORT')
    GROUP BY userId, action, entity_type
    HAVING COUNT(*) >= 10
    ORDER BY actionCount DESC
  `) as any[];

  // Unusual permission changes
  const unusualPermissionChanges = await prisma.auditLogs.findMany({
    where: {
      action: 'PERMISSION_CHANGED',
      timestamp: {
        gt: timeThreshold,
      },
    },
    include: {
      users: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
    orderBy: {
      timestamp: 'desc',
    },
  });

  // Rapid data operations (exports, imports, backups)
  const rapidDataOperations = await prisma.auditLogs.findMany({
    where: {
      action: {
        in: ['DATA_EXPORT', 'DATA_IMPORT', 'BACKUP_CREATED', 'BACKUP_RESTORED']
      },
      timestamp: {
        gt: timeThreshold,
      },
    },
    include: {
      users: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
    orderBy: {
      timestamp: 'desc',
    },
  });

  return {
    multipleFailedLogins,
    bulkOperations,
    unusualPermissionChanges,
    rapidDataOperations,
  };
}

/**
 * Get audit statistics for dashboard
 */
export async function getAuditStatistics(days: number = 30) {
  const timeThreshold = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const stats = await prisma.auditLogs.groupBy({
    by: ['action'],
    where: {
      timestamp: {
        gt: timeThreshold,
      },
    },
    _count: {
      action: true,
    },
    orderBy: {
      _count: {
        action: 'desc',
      },
    },
  });

  const totalLogs = await prisma.auditLogs.count({
    where: {
      timestamp: {
        gt: timeThreshold,
      },
    },
  });

  const uniqueUsers = await prisma.auditLogs.groupBy({
    by: ['userId'],
    where: {
      timestamp: {
        gt: timeThreshold,
      },
    },
    _count: {
      userId: true,
    },
  });

  const businessActivity = await prisma.auditLogs.groupBy({
    by: ['entityType'],
    where: {
      timestamp: {
        gt: timeThreshold,
      },
      entityType: {
        in: ['Business', 'Employee', 'BusinessMembership'],
      },
    },
    _count: {
      entityType: true,
    },
  });

  return {
    totalLogs,
    uniqueUsers: uniqueUsers.length,
    actionBreakdown: stats,
    businessActivity,
  };
}

/**
 * Get audit logs with filtering and pagination
 */
export async function getAuditLogs(options: {
  userId?: string;
  businessId?: string;
  entityType?: AuditEntityType;
  action?: AuditAction;
  startDate?: Date;
  endDate?: Date;
  page?: number;
  limit?: number;
  search?: string;
  // Seed/demo-data scripts tag their entries with metadata.seedGenerated —
  // hidden by default so real activity isn't drowned out, shown via an
  // explicit opt-in (the audit-logs page's "Include seed/demo activity" toggle).
  includeSeedGenerated?: boolean;
}) {
  const {
    userId,
    businessId,
    entityType,
    action,
    startDate,
    endDate,
    page = 1,
    limit = 50,
    search,
    includeSeedGenerated = false,
  } = options;

  const skip = (page - 1) * limit;

  const where: any = {};
  // Accumulate metadata-path conditions here rather than writing `where.metadata`
  // directly more than once — businessId and the seed-generated exclusion below
  // both filter on metadata, and a second direct assignment would silently
  // clobber the first instead of combining with it.
  const metadataConditions: any[] = [];

  if (userId) where.userId = userId;
  if (entityType) where.entityType = entityType;
  if (action) where.action = action;

  if (businessId) {
    // Only matches entries written via createAuditLog()/auditCreate()/etc.,
    // which always fold businessId into `metadata`. A handful of older call
    // sites (e.g. the Business Targets routes, pre-audit-overhaul) wrote a
    // raw prisma.auditLogs.create() with businessId inside `details`
    // instead — those rows won't match this filter until migrated onto the
    // typed helpers. Not a bug in this filter; a gap in those call sites.
    metadataConditions.push({ metadata: { path: ['businessId'], equals: businessId } });
  }

  if (!includeSeedGenerated) {
    metadataConditions.push({
      NOT: { metadata: { path: ['seedGenerated'], equals: true } },
    });
  }

  if (metadataConditions.length === 1) {
    Object.assign(where, metadataConditions[0]);
  } else if (metadataConditions.length > 1) {
    where.AND = [...(where.AND ?? []), ...metadataConditions];
  }

  if (startDate || endDate) {
    where.timestamp = {};
    if (startDate) where.timestamp.gte = startDate;
    if (endDate) where.timestamp.lte = endDate;
  }

  if (search) {
    where.OR = [
      {
        users: {
          name: {
            contains: search,
            mode: 'insensitive'
          }
        }
      },
      {
        users: {
          email: {
            contains: search,
            mode: 'insensitive'
          }
        }
      },
      {
        action: {
          contains: search,
          mode: 'insensitive'
        }
      },
      {
        entityType: {
          contains: search,
          mode: 'insensitive'
        }
      }
    ];
  }

  const [logs, total] = await Promise.all([
    prisma.auditLogs.findMany({
      where,
      include: {
        users: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
      orderBy: {
        timestamp: 'desc',
      },
      skip,
      take: limit,
    }),
    prisma.auditLogs.count({ where })
  ]);

  return {
    logs,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  };
}