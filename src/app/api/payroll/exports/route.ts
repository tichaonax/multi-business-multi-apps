import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getWorkingDaysInMonth, computeTotalsForEntry } from '@/lib/payroll/helpers'
import { loadBrackets, loadTaxConstants, calculatePaye, calculateAidsLevy, calculateNssa } from '@/lib/payroll/paye-calc'
import { hasPermission } from '@/lib/permission-utils'
import { nanoid } from 'nanoid'
import { generatePayrollExcel } from '@/lib/payroll/excel-generator'
import { generateMultiTabPayrollExcel, getYearToDatePeriods, regeneratePeriodEntries } from '@/lib/payroll/multi-tab-excel-generator'
import { writeFile, mkdir } from 'fs/promises'
import path from 'path'

import { randomBytes } from 'crypto';
import { getServerUser } from '@/lib/get-server-user'
import { payrollExportsDir } from '@/lib/org-files'
// working days helper is imported from shared helpers

// GET /api/payroll/exports
export async function GET(req: NextRequest) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!hasPermission(user, 'canAccessPayroll')) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    const { searchParams } = new URL(req.url)
    const businessId = searchParams.get('businessId')
    const year = searchParams.get('year')

    const where: any = {}

    if (businessId) {
      where.businessId = businessId
    }

    if (year) {
      where.year = parseInt(year)
    }

    const exports = await prisma.payrollExports.findMany({
      where,
      include: {
        businesses: {
          select: { id: true, name: true, type: true }
        },
        users: {
          select: { id: true, name: true, email: true }
        },
        payroll_periods: {
          select: {
            id: true,
            year: true,
            month: true,
            status: true
          }
        }
      },
      orderBy: { exportedAt: 'desc' }
    })

    return NextResponse.json(exports)
  } catch (error) {
    console.error('Payroll exports fetch error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch payroll exports' },
      { status: 500 }
    )
  }
}

// POST /api/payroll/exports - Generate Excel export
export async function POST(req: NextRequest) {
  try {
    const user = await getServerUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!hasPermission(user, 'canExportPayroll')) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    const data = await req.json()
    const {
      payrollPeriodId,
      businessId,
      generationType,
      includesMonths,
      notes,
      includePastPeriods = false  // NEW: Multi-tab YTD export flag
    } = data

    // Validation
    if (!payrollPeriodId || !businessId) {
      return NextResponse.json(
        { error: 'Missing required fields' },
        { status: 400 }
      )
    }

    // Verify period exists
    const period = await prisma.payrollPeriods.findUnique({
      where: { id: payrollPeriodId },
      include: {
        businesses: {
          select: { name: true, isUmbrellaBusiness: true, umbrellaBusinessName: true }
        },
        payroll_entries: {
          include: {
            employees: {
              select: {
                id: true,
                employeeNumber: true,
                firstName: true,
                lastName: true,
                fullName: true,
                nationalId: true,
                dateOfBirth: true,
                hireDate: true,
                terminationDate: true,
                job_titles: { select: { title: true } },
                primaryBusinessId: true
              }
            },
            payroll_entry_benefits: {
              // Include all persisted payroll entry benefits (including inactive overrides).
              // Previously we filtered to active benefits only which caused a mismatch
              // between `payrollEntryBenefits` and `mergedBenefits` (the latter is
              // computed from persisted + inferred benefits). Returning all persisted
              // benefits keeps the export payload consistent.
              include: {
                benefit_types: {
                  select: { id: true, name: true }
                }
              }
            }
          },
          orderBy: { employeeName: 'asc' }
        }
      }
    })

    if (!period) {
      return NextResponse.json(
        { error: 'Payroll period not found' },
        { status: 404 }
      )
    }

    // Add employee alias for backwards compatibility (employees -> employee)
    period.payroll_entries = period.payroll_entries.map((entry: any) => ({
      ...entry,
      employee: entry.employees // Alias for UI compatibility
    }))

    // Period must be approved before export
    if (period.status !== 'approved') {
      return NextResponse.json(
        { error: 'Only approved payroll periods can be exported' },
        { status: 400 }
      )
    }

    // Calculate totals
    const totalGrossPay = parseFloat(period.totalGrossPay.toString())
    const totalNetPay = parseFloat(period.totalNetPay.toString())
    const employeeCount = period.payroll_entries.length

    // Generate filename
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const monthName = monthNames[period.month - 1]

    // NEW: Multi-tab year-to-date export workflow
    if (includePastPeriods) {
      console.log(`Generating multi-tab YTD export for period ${payrollPeriodId}`)

      // Get all approved periods in the same year up to this month
      const ytdPeriods = await getYearToDatePeriods(businessId, payrollPeriodId)

      if (ytdPeriods.length === 0) {
        return NextResponse.json(
          { error: 'No approved periods found for year-to-date export' },
          { status: 400 }
        )
      }

      console.log(`Found ${ytdPeriods.length} periods for YTD export`)

      // Build tabs for each period
      const tabs = []
      const allMonths = []

      for (const p of ytdPeriods) {
        const isCurrentPeriod = p.id === payrollPeriodId
        allMonths.push(p.month)

        // Regenerate entries for past periods, use current data for current period
        let entries = isCurrentPeriod
          ? period.payroll_entries // Current period uses already-loaded data
          : await regeneratePeriodEntries(p.id) // Past periods use regeneration

        // Attach per diem amounts to entries for this period
        try {
          const tabEmployeeIds = entries.map((e: any) => e.employeeId).filter(Boolean) as string[]
          if (tabEmployeeIds.length > 0) {
            const tabPerDiemRows = await prisma.perDiemEntries.groupBy({
              by: ['employeeId'],
              where: {
                payrollYear: p.year,
                payrollMonth: p.month,
                approvalStatus: { in: ['approved', 'pending'] },
                employeeId: { in: tabEmployeeIds },
              },
              _sum: { amount: true }
            })
            const tabPerDiemMap: Record<string, number> = {}
            for (const row of tabPerDiemRows) {
              if (row.employeeId) tabPerDiemMap[row.employeeId] = Number(row._sum.amount ?? 0)
            }
            entries = entries.map((e: any) => ({
              ...e,
              perDiem: e.employeeId ? (tabPerDiemMap[e.employeeId] || 0) : 0
            }))
          }
        } catch { /* non-fatal */ }

        tabs.push({
          period: p,
          entries,
          isRegenerated: !isCurrentPeriod
        })

        console.log(`  - ${monthNames[p.month - 1]} ${p.year}: ${entries.length} entries ${isCurrentPeriod ? '(current)' : '(regenerated)'}`)
      }

      // Generate multi-tab Excel
      const exportBusinessName = period.businesses.isUmbrellaBusiness && period.businesses.umbrellaBusinessName
        ? period.businesses.umbrellaBusinessName
        : period.businesses.name

      const excelBuffer = await generateMultiTabPayrollExcel(tabs, exportBusinessName)

      // Save file
      const fileName = `Payroll_YTD_${period.year}_${monthName}_${Date.now()}.xlsx`
      const exportsDir = await payrollExportsDir() // MBM-384: the organization's folder
      await mkdir(exportsDir, { recursive: true })

      const filePath = path.join(exportsDir, fileName)
      await writeFile(filePath, excelBuffer)

      const fileUrl = `/api/payroll/exports/download?file=${fileName}`
      const fileSize = excelBuffer.length

      // Create export record
      const exportRecord = await prisma.$transaction(async (tx) => {
        const newExport = await tx.payrollExports.create({
          data: {
            id: `EX-${nanoid(12)}`,
            payrollPeriodId,
            businessId,
            year: period.year,
            month: period.month,
            fileName,
            fileUrl,
            fileSize,
            format: 'excel',
            includesMonths: allMonths,
            employeeCount,
            totalGrossPay,
            totalNetPay,
            exportedBy: user.id,
            generationType: 'year_to_date',
            notes: notes || `Year-to-date export with ${ytdPeriods.length} tabs`,
            exportedAt: new Date()
          },
          include: {
            businesses: {
              select: { id: true, name: true, type: true }
            },
            users: {
              select: { id: true, name: true, email: true }
            }
          }
        })

        // Update period status to exported
        await tx.payrollPeriods.update({
          where: { id: payrollPeriodId },
          data: {
            status: 'exported',
            exportedAt: new Date(),
            updatedAt: new Date()
          }
        })

        return newExport
      })

      console.log(`Multi-tab export complete: ${fileName} (${ytdPeriods.length} tabs, ${fileSize} bytes)`)
      return NextResponse.json(exportRecord, { status: 201 })
    }

    // Standard single-month export (existing workflow)
    const fileName = `Payroll_${period.year}_${monthName}_${Date.now()}.xlsx`

    // Prepare entries with mergedBenefits and totals (match period route merging logic)
    const enrichedEntries = []

    // Fetch contracts for employees in this period to merge contract benefits
    const employeeIds = Array.from(new Set(period.payroll_entries.map(e => (e as any).employeeId).filter(Boolean)))
    // Fetch employee primaryBusinessId mapping so we can attach business info to exported rows
    const employeesForBusiness = await prisma.employees.findMany({
      where: { id: { in: employeeIds } },
      select: { id: true, primaryBusinessId: true }
    })
    const employeePrimaryBusinessIdMap: Record<string, string | null> = {}
    for (const e of employeesForBusiness) employeePrimaryBusinessIdMap[e.id] = e.primaryBusinessId || null
    const primaryBusinessIds = Array.from(new Set(Object.values(employeePrimaryBusinessIdMap).filter(Boolean))) as string[]
    const businesses = primaryBusinessIds.length > 0 ? await prisma.businesses.findMany({ where: { id: { in: primaryBusinessIds } }, select: { id: true, name: true, type: true } }) : []
    const businessById: Record<string, any> = {}
    for (const b of businesses) businessById[b.id] = b
    // Compute canonical shortName for export consistency
    const computeShortName = (name?: string) => {
      if (!name) return undefined
      const parts = String(name).split(/\s+/).filter(Boolean)
      if (parts.length === 1) return parts[0].slice(0, 4).toUpperCase()
      const acronym = parts.map(p => p[0]).join('').slice(0, 4).toUpperCase()
      return acronym
    }
    for (const id of Object.keys(businessById)) {
      try {
        if (!businessById[id].shortName) businessById[id].shortName = computeShortName(businessById[id].name)
      } catch (err) {
        // ignore
      }
    }
    const contracts = await prisma.employeeContracts.findMany({
      where: { employeeId: { in: employeeIds } },
      orderBy: { startDate: 'desc' },
      select: {
        id: true,
        employeeId: true,
        pdfGenerationData: true,
        primaryBusinessId: true,
        startDate: true,
        endDate: true,
        job_titles: { select: { title: true } },
        contract_benefits: { include: { benefit_types: { select: { id: true, name: true, type: true, defaultAmount: true } } } }
      }
    })

    const latestContractByEmployee: Record<string, any> = {}
    for (const c of contracts) {
      if (!latestContractByEmployee[c.employeeId]) latestContractByEmployee[c.employeeId] = c
    }

    // Load employee time tracking for this payroll's month/year so we can derive workDays when missing
    const timeTrackings = await prisma.employeeTimeTracking.findMany({
      where: {
        employeeId: { in: employeeIds },
        year: period.year,
        month: period.month
      }
    })

    const timeTrackingByEmployee: Record<string, any> = {}
    for (const t of timeTrackings) {
      timeTrackingByEmployee[t.employeeId] = t
    }

    const monthRequiredWorkDays = getWorkingDaysInMonth(period.year, period.month)

    // Fetch per diem for this period, grouped by employee
    // Include approved AND pending (pending at export time should still count for accuracy)
    const perDiemRows = await prisma.perDiemEntries.groupBy({
      by: ['employeeId'],
      where: {
        payrollYear: period.year,
        payrollMonth: period.month,
        approvalStatus: { in: ['approved', 'pending'] },
        ...(employeeIds.length > 0 ? { employeeId: { in: employeeIds as string[] } } : {}),
      },
      _sum: { amount: true }
    })
const perDiemByEmployee: Record<string, number> = {}
    for (const row of perDiemRows) {
      if (row.employeeId) perDiemByEmployee[row.employeeId] = Number(row._sum.amount ?? 0)
    }

    // Compute cumulative totals (sick/leave/absence) from prior payroll entries for each employee
    let priorPeriodIds: string[] = []
    if (period.periodStart) {
      const priorPeriods = await prisma.payrollPeriods.findMany({
        where: {
          businessId: period.businessId,
          periodStart: { lt: period.periodStart }
        },
        select: { id: true }
      })
      priorPeriodIds = priorPeriods.map(p => p.id)
    }

    // Pre-load tax brackets and constants once for the whole period (avoid per-entry DB calls)
    const taxYear = period.year
    const [monthlyBrackets, taxConstants] = await Promise.all([
      loadBrackets(taxYear, 'MONTHLY'),
      loadTaxConstants(taxYear),
    ])

    let cumulativeByEmployee: Record<string, any> = {}
    if (priorPeriodIds.length > 0) {
      const grouped = await prisma.payrollEntries.groupBy({
        by: ['employeeId'],
        where: { payrollPeriodId: { in: priorPeriodIds } },
        _sum: { sickDays: true, leaveDays: true, absenceDays: true }
      })

      for (const g of grouped) {
        if (!g.employeeId) continue
        cumulativeByEmployee[g.employeeId] = {
          cumulativeSickDays: Number(g._sum.sickDays ?? 0),
          cumulativeLeaveDays: Number(g._sum.leaveDays ?? 0),
          cumulativeAbsenceDays: Number(g._sum.absenceDays ?? 0)
        }
      }
    }

    // Batch-fetch approved clock-in OT adjustments for all entries so they can be
    // added to the OT columns instead of the Adjustments column in the export
    const allEntryIds = period.payroll_entries.map((e: any) => e.id)
    const clockInOTRows = allEntryIds.length > 0 ? await prisma.payrollAdjustments.findMany({
      where: {
        payrollEntryId: { in: allEntryIds },
        isClockInAdjustment: true,
        status: 'approved',
      } as any,
      select: { payrollEntryId: true, adjustmentType: true, amount: true }
    }) : []
    const clockInOTByEntry: Record<string, number> = {}
    for (const a of clockInOTRows) {
      const t = String((a as any).adjustmentType || '').toLowerCase()
      if ((t === 'overtime_credit' || t === 'overtime') && a.payrollEntryId) {
        clockInOTByEntry[a.payrollEntryId] = (clockInOTByEntry[a.payrollEntryId] || 0) + Math.abs(Number(a.amount || 0))
      }
    }

    for (const entry of period.payroll_entries) {
      const empId = (entry as any).employeeId
      const contract = empId ? latestContractByEmployee[empId] : null

      // derive workDays similar to period route
      const timeTracking = empId ? timeTrackingByEmployee[empId] : null
      // Resolve effective termination date: prefer payroll entry field, fall back to employee record
      const employeeTermDate = (entry as any).employees?.terminationDate
      const entryTermDate = (entry as any).terminationDate ?? employeeTermDate ?? null
      const periodStart = new Date(period.year, period.month - 1, 1)
      const periodEnd = new Date(period.year, period.month, 0, 23, 59, 59)

      // Skip employees whose termination date is before this payroll period — they have no earnings here
      if (entryTermDate && new Date(entryTermDate) < periodStart) continue

      // Prorate workDays when employee was terminated mid-period and no manual workDays set
      let derivedWorkDays: number
      if (!entry.workDays && entryTermDate) {
        const termDate = new Date(entryTermDate)
        if (termDate >= periodStart && termDate <= periodEnd) {
          // Count Mon-Sat working days from period start through termination date
          let count = 0
          for (let d = new Date(periodStart); d <= termDate; d.setDate(d.getDate() + 1)) {
            if (d.getDay() !== 0) count++
          }
          derivedWorkDays = count
        } else {
          derivedWorkDays = entry.workDays > 0 ? entry.workDays : monthRequiredWorkDays
        }
      } else {
        derivedWorkDays = (entry.workDays && entry.workDays > 0)
          ? entry.workDays
          : (timeTracking
            ? ((timeTracking.workDays && timeTracking.workDays > 0) ? timeTracking.workDays : monthRequiredWorkDays)
            : monthRequiredWorkDays)
      }

      const cumulative = empId ? (cumulativeByEmployee[empId] || { cumulativeSickDays: 0, cumulativeLeaveDays: 0, cumulativeAbsenceDays: 0 }) : { cumulativeSickDays: 0, cumulativeLeaveDays: 0, cumulativeAbsenceDays: 0 }

      // Use helper to compute merged benefits and totals (pass period month for month-restriction filtering)
      const totals = await computeTotalsForEntry((entry as any).id, period.month)

      const _pbId = empId ? employeePrimaryBusinessIdMap[empId] : null
      let _pb = _pbId ? businessById[_pbId] : null

      // Check if contract has explicit company name - if so, override primaryBusiness
      const contractCompanyName = contract?.pdfGenerationData?.companyName || contract?.companyName
      if (contractCompanyName) {
        _pb = _pb || {}
        _pb.name = contractCompanyName
        _pb.shortName = computeShortName(contractCompanyName)
      } else if (_pb && !_pb.shortName) {
        _pb.shortName = computeShortName(_pb.name)
      }

      // Normalize deductions/adjustments like regenerate export so they match
      const advances = Number(entry.advanceDeductions || 0)
      const loans = Number(entry.loanDeductions || 0)
      const misc = Number(entry.miscDeductions || 0)
      const adjustmentsAsDeductions = Number(totals.adjustmentsAsDeductions || 0)
      const derivedTotalDeductions = advances + loans + misc + adjustmentsAsDeductions
      const serverTotalDeductionsVal = (entry.totalDeductions !== undefined && entry.totalDeductions !== null) ? Number(entry.totalDeductions) : null
      // Always prefer derived value when it differs from server (matches preview logic in period detail route)
      const totalDeductions = serverTotalDeductionsVal !== derivedTotalDeductions ? derivedTotalDeductions : (serverTotalDeductionsVal ?? derivedTotalDeductions)

      const additionsTotal = Number(totals.additionsTotal || 0)
      const absenceDeduction = Number(totals.absenceDeduction || 0)

      // Clock-in approved OT belongs in the OT column, not the Adjustments column
      const clockInOTAmount = clockInOTByEntry[(entry as any).id] || 0
      const additionsTotalForExport = Math.max(0, additionsTotal - clockInOTAmount)

      const perDiemForEntry = empId ? (perDiemByEmployee[empId] || 0) : 0
      const grossFromTotals = Number(totals.grossPay ?? Number(entry.grossPay || 0))
      // Include per diem in gross for display — but per diem is non-taxable so PAYE is calculated without it
      const grossRaw = grossFromTotals + perDiemForEntry
      const netComputed = grossRaw // Net = Gross (doesn't subtract deductions)

      // Contractual basic salary (pre-proration) — used for NSSA calculation
      // Prefer contract pdfGenerationData.basicSalary (same fallback chain as UI table)
      const contractualBasicSalary = Number(
        contract?.pdfGenerationData?.basicSalary
        ?? contract?.baseSalary
        ?? Number(entry.baseSalary || 0)
      )
      // PAYE is calculated on taxable gross only — per diem is a non-taxable reimbursement
      // Use ZIMRA override values when present; fall back to system calculation otherwise
      const calcPaye = calculatePaye(grossFromTotals, monthlyBrackets)
      const payeAmt      = (entry as any).zimraPaye      != null ? Number((entry as any).zimraPaye)      : calcPaye
      const nssaEmployeeAmt = (entry as any).zimraNssa   != null ? Number((entry as any).zimraNssa)      : calculateNssa(contractualBasicSalary, taxConstants.nssaEmployeeRate)
      const aidsLevyAmt  = (entry as any).zimraAidsLevy  != null ? Number((entry as any).zimraAidsLevy)  : calculateAidsLevy(payeAmt, taxConstants.aidsLevyRate)
      const nssaEmployerAmt = calculateNssa(contractualBasicSalary, taxConstants.nssaEmployerRate)

      enrichedEntries.push({
        ...entry,
        payrollEntryBenefits: entry.payroll_entry_benefits || [],
        contract: contract || null,
        employee: (entry as any).employee || null,
        mergedBenefits: totals.combined || [],
        totalBenefitsAmount: Number(totals.benefitsTotal || 0),
        workDays: derivedWorkDays,
        // Include current entry's day counts into the cumulative totals so Excel sees actual values (matches period API)
        cumulativeSickDays: Number(cumulative.cumulativeSickDays || 0) + Number(entry.sickDays || 0),
        cumulativeLeaveDays: Number(cumulative.cumulativeLeaveDays || 0) + Number(entry.leaveDays || 0),
        cumulativeAbsenceDays: Number(cumulative.cumulativeAbsenceDays || 0) + Number(entry.absenceDays || 0),
        // Pass raw grossPay (pre-absence) to generator. The generator will compute Net Gross = gross - absence.
        grossPay: grossRaw,
        absenceDeduction: absenceDeduction,
        netPay: Number(totals.netPay ?? netComputed),
        // expose adjustments and derived deduction fields so excelRows picks them up
        adjustmentsTotal: additionsTotalForExport,
        adjustmentsAsDeductions: adjustmentsAsDeductions,
        totalDeductions: totalDeductions,
        // copy employee name parts if available (these come from included employee select)
        employeeFirstName: (entry as any).employee?.firstName ?? null,
        employeeLastName: (entry as any).employee?.lastName ?? null,
        employeeFullName: (entry as any).employee?.fullName ?? entry.employeeName,
        employeeDateOfBirth: (entry as any).dateOfBirth,
        employeeHireDate: (entry as any).hireDate,
        primaryBusiness: _pb ? { ..._pb, shortName: _pb.shortName } : null,
        // Attach job title from employee or contract fallback for generator
        jobTitle: (entry as any).employee?.job_titles?.title || contract?.pdfGenerationData?.jobTitle || (entry as any).jobTitle || (entry as any).employeeJobTitle || '',
        // Per diem: approved amount for this employee in this period
        perDiem: empId ? (perDiemByEmployee[empId] || 0) : 0,
        // Effective termination date: payroll entry field or employee record
        terminationDate: entryTermDate,
        // Statutory deductions
        contractualBasicSalary,
        standardOvertimePay: Number(totals.standardOvertimePay || 0) + clockInOTAmount,
        doubleOvertimePay: Number(totals.doubleOvertimePay || 0),
        payeAmount: payeAmt,
        aidsLevy: aidsLevyAmt,
        nssaEmployee: nssaEmployeeAmt,
        nssaEmployer: nssaEmployerAmt,
        cashInLieu: Number((entry as any).cashInLieu || 0),
      })
    }

    // Persist statutory deductions (nssaEmployer, nssaEmployee, payeAmount, aidsLevy) per entry to DB
    await Promise.allSettled(enrichedEntries.map(async (e: any) => {
      try {
        await prisma.payrollEntries.update({
          where: { id: e.id },
          data: {
            nssaEmployer: e.nssaEmployer ?? 0,
            nssaEmployee: e.nssaEmployee ?? 0,
            payeAmount: e.payeAmount ?? 0,
            aidsLevy: e.aidsLevy ?? 0,
          }
        })
      } catch { /* non-fatal */ }
    }))

    // Auto-populate payroll_slips from computed values on every export.
    // PENDING slips are created or refreshed; CAPTURED/DISTRIBUTED slips are left untouched.
    await Promise.allSettled(enrichedEntries.map(async (e: any) => {
      if (!e.employeeId) return
      try {
        const grossPay = Number(e.grossPay || 0)
        const payeAmount = Number(e.payeAmount || 0)
        const aidsLevy = Number(e.aidsLevy || 0)
        const nssaEmployee = Number(e.nssaEmployee || 0)
        const loanDeductions = Number(e.loanDeductions || 0)
        const advanceDeductions = Number(e.advanceDeductions || 0)
        const miscDeductions = Number(e.miscDeductions || 0)
        const absenceDeduction = Number(e.absenceDeduction || 0)
        const totalDeductions = payeAmount + aidsLevy + nssaEmployee + absenceDeduction + loanDeductions + advanceDeductions + miscDeductions
        const nettPay = Math.round(Math.max(0, grossPay - totalDeductions))

        const existing = await prisma.payrollSlips.findUnique({
          where: { payrollEntryId: e.id },
          select: { id: true, status: true },
        })

        if (existing && ['CAPTURED', 'DISTRIBUTED'].includes(existing.status)) return

        const slipData = {
          payrollPeriodId: e.payrollPeriodId,
          employeeId: e.employeeId,
          totalEarnings: grossPay,
          payeTax: payeAmount,
          aidsLevy: aidsLevy,
          nssaEmployee: nssaEmployee,
          loanDeductions: loanDeductions,
          advanceDeductions: advanceDeductions,
          miscDeductions: miscDeductions,
          totalDeductions: totalDeductions,
          nettPay: nettPay,
          status: 'CAPTURED' as const,
          capturedAt: new Date(),
          capturedBy: user.id,
        }

        if (existing) {
          await prisma.payrollSlips.update({ where: { id: existing.id }, data: slipData })
        } else {
          await prisma.payrollSlips.create({ data: { payrollEntryId: e.id, ...slipData } })
        }
      } catch { /* non-fatal */ }
    }))

    // Generate Excel file using enriched entries; include benefits in gross/net
    const excelRows = enrichedEntries.map(entry => ({
      employeeNumber: entry.employeeNumber,
      employeeName: entry.employeeFullName || entry.employeeName,
      employeeFirstName: (entry as any).employeeFirstName || null,
      employeeLastName: (entry as any).employeeLastName || null,
      employeeDateOfBirth: (entry as any).employeeDateOfBirth || null,
      employeeHireDate: (entry as any).employeeHireDate || null,
      jobTitle: (entry as any).jobTitle || '',
      // include primaryBusiness info per entry so generator can pick correct shortName
      primaryBusiness: ((entry as any).primaryBusiness && { name: (entry as any).primaryBusiness.name, shortName: (entry as any).primaryBusiness.shortName }) || ((entry as any).contract?.pdfGenerationData?.businessName ? { name: (entry as any).contract.pdfGenerationData.businessName, shortName: undefined } : undefined),
      employee: (entry as any).employee || null,
      contract: (entry as any).contract || null,
      nationalId: entry.nationalId,
      dateOfBirth: entry.dateOfBirth,
      hireDate: entry.hireDate,
      terminationDate: entry.terminationDate,
      workDays: entry.workDays,
      cumulativeSickDays: (entry as any).cumulativeSickDays || 0,
      cumulativeLeaveDays: (entry as any).cumulativeLeaveDays || 0,
      cumulativeAbsenceDays: (entry as any).cumulativeAbsenceDays || 0,
      baseSalary: parseFloat(entry.baseSalary.toString()),
      commission: parseFloat((entry as any).commission?.toString?.() || '0'),
      livingAllowance: parseFloat(((entry as any).livingAllowance || 0).toString()),
      vehicleAllowance: parseFloat(((entry as any).vehicleAllowance || 0).toString()),
      travelAllowance: parseFloat(((entry as any).travelAllowance || 0).toString()),
      overtimePay: parseFloat(entry.overtimePay.toString()),
      perDiem: Number((entry as any).perDiem || 0),
      advanceDeductions: parseFloat(entry.advanceDeductions.toString()),
      loanDeductions: parseFloat(entry.loanDeductions.toString()),
      miscDeductions: parseFloat(entry.miscDeductions.toString()),
      adjustmentsTotal: Number((entry as any).adjustmentsTotal || 0),
      adjustmentsAsDeductions: Number((entry as any).adjustmentsAsDeductions || 0),
      absenceDeduction: Number((entry as any).absenceDeduction ?? (entry as any).absenceAmount ?? 0),
      grossPay: parseFloat(entry.grossPay.toString()),
      totalDeductions: parseFloat(entry.totalDeductions.toString()),
      netPay: parseFloat(entry.netPay.toString()),
      // Statutory deductions and split overtime
      contractualBasicSalary: Number((entry as any).contractualBasicSalary || 0),
      standardOvertimePay: Number((entry as any).standardOvertimePay || 0),
      doubleOvertimePay: Number((entry as any).doubleOvertimePay || 0),
      payeAmount: Number((entry as any).payeAmount || 0),
      aidsLevy: Number((entry as any).aidsLevy || 0),
      nssaEmployee: Number((entry as any).nssaEmployee || 0),
      nssaEmployer: Number((entry as any).nssaEmployer || 0),
      cashInLieu: Number((entry as any).cashInLieu || 0),
      roundedNetPay: (entry as any).roundedNetPay != null ? Number((entry as any).roundedNetPay) : null,
      // include merged benefits and totals for excel generator
      mergedBenefits: entry.mergedBenefits || [],
      totalBenefitsAmount: entry.totalBenefitsAmount || 0,
      payrollEntryBenefits: (entry.payroll_entry_benefits || []).map(benefit => ({
        id: benefit.id,
        benefitTypeId: benefit.benefitTypeId,
        benefitName: benefit.benefitName,
        amount: parseFloat(benefit.amount.toString()),
        isActive: benefit.isActive
      }))
    }))

    // Group and sort entries by company, then by last name within each company
    try {
      const rowsByCompany: Map<string, { displayName: string; rows: any[] }> = new Map()
      for (const r of excelRows) {
        const companyDisplay = (r.primaryBusiness && (r.primaryBusiness.shortName || r.primaryBusiness.name)) || ''
        const key = String(companyDisplay || '').trim() || 'ZZZ'
        const normalized = key.toUpperCase()
        if (!rowsByCompany.has(normalized)) rowsByCompany.set(normalized, { displayName: companyDisplay, rows: [] })
        rowsByCompany.get(normalized)!.rows.push(r)
      }

      const sortedCompanyKeys = Array.from(rowsByCompany.keys()).sort()
      const sortedRows: any[] = []
      for (const k of sortedCompanyKeys) {
        const group = rowsByCompany.get(k)!.rows
        group.sort((a, b) => {
          const aLast = (a.employee && a.employee.lastName) || a.employeeLastName || ''
          const bLast = (b.employee && b.employee.lastName) || b.employeeLastName || ''
          const cmp = String(aLast).localeCompare(String(bLast))
          if (cmp !== 0) return cmp
          // If last names are the same, sort by first name
          const aFirst = (a.employee && a.employee.firstName) || a.employeeFirstName || ''
          const bFirst = (b.employee && b.employee.firstName) || b.employeeFirstName || ''
          return String(aFirst).localeCompare(String(bFirst))
        })
        sortedRows.push(...group)
      }

      // Replace excelRows with sorted rows
      excelRows.splice(0, excelRows.length, ...sortedRows)
    } catch (sortErr) {
      console.warn('Failed to group/sort excel rows by company/lastName for original export:', sortErr)
    }

    // Use umbrella business name for umbrella payrolls, otherwise use regular business name
    const exportBusinessName = period.businesses.isUmbrellaBusiness && period.businesses.umbrellaBusinessName
      ? period.businesses.umbrellaBusinessName
      : period.businesses.name

    const excelBuffer = await generatePayrollExcel(
      {
        year: period.year,
        month: period.month,
        periodStart: period.periodStart || new Date(),
        periodEnd: period.periodEnd || new Date(),
        status: period.status
      },
      excelRows as any,
      exportBusinessName
    )

    // Save file to public/exports directory
    const exportId = nanoid(12)
    const exportsDir = await payrollExportsDir() // MBM-384: the organization's folder

    // Ensure directory exists
    await mkdir(exportsDir, { recursive: true })

    const filePath = path.join(exportsDir, fileName)
    await writeFile(filePath, excelBuffer)

    const fileUrl = `/api/payroll/exports/download?file=${fileName}`
    const fileSize = excelBuffer.length

    // Create export record
    const exportRecord = await prisma.$transaction(async (tx) => {
      const newExport = await tx.payrollExports.create({
        data: {
          id: `EX-${nanoid(12)}`,
          payrollPeriodId,
          businessId,
          year: period.year,
          month: period.month,
          fileName,
          fileUrl,
          fileSize,
          format: 'excel',
          includesMonths: includesMonths || [period.month],
          employeeCount,
          totalGrossPay,
          totalNetPay,
          exportedBy: user.id,
          generationType: generationType || 'single_month',
          notes: notes || null,
          exportedAt: new Date()
        },
        include: {
          businesses: {
            select: { id: true, name: true, type: true }
          },
          users: {
            select: { id: true, name: true, email: true }
          }
        }
      })

      // Update period status to exported
      await tx.payrollPeriods.update({
        where: { id: payrollPeriodId },
        data: {
          status: 'exported',
          exportedAt: new Date(),
          updatedAt: new Date()
        }
      })

      // Attach computed shortName to business for API consumers
      if (newExport?.businesses && !(newExport.businesses as any).shortName) {
        ; (newExport.businesses as any).shortName = computeShortName(newExport.businesses.name)
      }

      return newExport
    })

    return NextResponse.json(exportRecord, { status: 201 })
  } catch (error) {
    console.error('Payroll export creation error:', error)
    return NextResponse.json(
      { error: 'Failed to create payroll export' },
      { status: 500 }
    )
  }
}
