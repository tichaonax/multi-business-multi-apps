/**
 * Create a business with its business account and default expense account,
 * in one transaction. Used by Admin → Businesses (POST /api/admin/businesses)
 * and, since MBM-384, by the system administrator registering a business for
 * an organization (run inside that organization).
 */
import { prisma } from '@/lib/prisma'
import { generateUniqueShortName } from '@/lib/business-shortname'
import { generateAccountNumber } from '@/lib/expense-account-utils'

export interface CreateBusinessInput {
  name: string
  type: string
  description?: string | null
  address?: string | null
  phone?: string | null
  ecocashEnabled?: boolean
  ecocashFeeType?: string
  ecocashFeeValue?: number | string
  wifiIntegrationEnabled?: boolean
  couponsEnabled?: boolean
  promosEnabled?: boolean
  receiptReturnPolicy?: string | null
  taxEnabled?: boolean
  taxIncludedInPrice?: boolean
  taxRate?: number | string | null
  taxLabel?: string | null
  defaultPage?: string | null
  slogan?: string | null
  showSlogan?: boolean
  displayColor?: string | null
}

export class CreateBusinessError extends Error {}

export async function createBusinessWithAccounts(input: CreateBusinessInput, creatorId: string) {
  const {
    name, type, description, address, phone,
    ecocashEnabled = false, ecocashFeeType = 'FIXED', ecocashFeeValue,
    wifiIntegrationEnabled = false, couponsEnabled = false, promosEnabled = false,
    receiptReturnPolicy, taxEnabled = false, taxIncludedInPrice, taxRate, taxLabel,
    defaultPage, slogan, showSlogan, displayColor,
  } = input

  if (!name?.trim() || !type?.trim()) throw new CreateBusinessError('Business name and type are required')
  const normalizedDisplayColor = displayColor || null
  if (normalizedDisplayColor !== null && !/^#[0-9A-Fa-f]{6}$/.test(normalizedDisplayColor)) {
    throw new CreateBusinessError('displayColor must be a hex colour like #2563eb, or null')
  }

  const shortName = await generateUniqueShortName(prisma as any, name.trim())

  return prisma.$transaction(async (tx) => {
    // Re-check presence of user inside transaction to avoid a TOCTOU race
    const creatorExists = await tx.users.findUnique({ where: { id: creatorId } })
    if (!creatorExists) throw new CreateBusinessError('Session user not found during business creation (deleted)')

    const business = await tx.businesses.create({
      data: ({
        name: name.trim(),
        type: type.trim(),
        description: description?.trim() || null,
        address: address?.trim() || null,
        phone: phone?.trim() || null,
        shortName,
        isActive: true,
        ecocashEnabled,
        ecocashFeeType: ecocashEnabled ? (ecocashFeeType || 'FIXED') : null,
        ecocashFeeValue: ecocashEnabled && ecocashFeeValue !== undefined ? parseFloat(String(ecocashFeeValue)) : null,
        wifiIntegrationEnabled,
        couponsEnabled,
        promosEnabled,
        receiptReturnPolicy: receiptReturnPolicy?.trim() || 'All sales are final, returns not accepted',
        taxEnabled: !!taxEnabled,
        taxIncludedInPrice: taxIncludedInPrice !== undefined ? taxIncludedInPrice : true,
        taxRate: taxRate ? parseFloat(String(taxRate)) : null,
        taxLabel: taxLabel?.trim() || null,
        defaultPage: defaultPage?.trim() || null,
        slogan: slogan?.trim() || 'Where Customer Is King',
        showSlogan: showSlogan !== undefined ? showSlogan : true,
        displayColor: normalizedDisplayColor,
        settings: {},
        createdBy: creatorId,
      } as any),
    })

    // Create business account
    await tx.businessAccounts.create({
      data: { businessId: business.id, balance: 0, updatedAt: new Date(), createdBy: creatorId },
    })

    // Create default expense account
    const accountNumber = await generateAccountNumber()
    await tx.expenseAccounts.create({
      data: {
        accountNumber,
        accountName: `${name.trim()} Expense Account`,
        description: `Default expense account for ${name.trim()}`,
        balance: 0,
        lowBalanceThreshold: 500,
        isActive: true,
        businessId: business.id,
        accountType: 'GENERAL',
        createdBy: creatorId,
      },
    })

    // Create audit log
    await tx.auditLogs.create({
      data: ({
        action: 'BUSINESS_CREATED',
        entityType: 'Business',
        entityId: business.id,
        userId: creatorId,
        details: { businessName: business.name, businessType: business.type },
      } as any),
    }).catch(error => {
      console.error('Failed to create audit log:', error)
    })

    return business
  })
}
