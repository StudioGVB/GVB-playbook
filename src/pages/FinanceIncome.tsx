import { useMemo, useState } from 'react';
import { format, startOfMonth, endOfMonth, addMonths } from 'date-fns';
import { ChevronLeft, ChevronRight, TrendingUp, DollarSign, Tag, X, Briefcase, HelpCircle, Home, Download, CheckCircle2, Clock, FileText, Check, ArrowRightLeft, PieChart, Award, Sparkles, MapPin, BarChart3, Globe, UserCheck, Handshake } from 'lucide-react';
import { PieChart as RePieChart, Pie, Cell, Tooltip, ResponsiveContainer } from 'recharts';
import { useFinanceData } from '@/hooks/useFinanceData';
import { useFixedExpenses } from '@/hooks/useFixedExpenses';
import { baseAmt, formatCurrency, formatUkDate, parseUkDate, getEffectiveTxMonthDate } from '@/lib/financeUtils';
import { deduplicateTransactions } from '@/lib/deduplication';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import PaybackLinkDialog from '@/components/finance/PaybackLinkDialog';
import { toast } from 'sonner';

// Candy-jar tokens (match Accounts & Settings)
const PINK = '#FF2EB8';
const PINK_SOFT = '#FF7AD1';
const PINK_WASH = '#FFF5FA';
const GREEN = '#22C55E';
const GREEN_DEEP = '#166534';

// Fallback palette for income sources without a category color set
const FALLBACK_PALETTE = ['#2563EB', '#EA580C', '#7C3AED', '#0891B2', '#DB2777', '#65A30D', '#DC2626', '#F59E0B'];

type Bucket = {
  key: string;                 // category id, or 'reimbursement' / 'other'
  label: string;
  bg: string;
  border: string;
  accent: string;
  text: string;
  icon: any;
  categoryId?: string;
  matchers: string[];          // legacy name-based fallback matchers
};

// Legacy matchers to keep prior data flowing into the seeded sources.
const LEGACY_MATCHERS: Record<string, string[]> = {
  'batchbase': ['batchbase', 'batch base', 'batch'],
  'gamma salary': ['gamma salary', 'gamma'],
  'gamma': ['gamma salary', 'gamma'],
  'venture advisory': ['venture advisory', 'venture', 'proposal', 'batchbase', 'batch base', 'batch'],
  'etsy': ['etsy'],
  'back pocket games': ['back pocket', 'bpg', 'back pocket games'],
  'elevenlabs': ['elevenlabs', 'eleven labs', '11labs', 'eleven'],
};

function isInternalTransfer(tx: any): boolean {
  const text = `${tx.merchant || ''} ${tx.description || ''} ${tx.raw?.message || ''}`.toLowerCase();
  // Batchbase / Venture Advisory or Gabriella external paycheck is earned income, never an internal transfer
  if (text.includes('batchbase') || text.includes('batch base')) return false;
  if (text.includes('venture') || text.includes('advisory')) return false;

  if (tx.is_transfer) return true;
  if (tx.transfer_status === 'confirmed' || tx.transfer_status === 'auto_confirmed') return true;

  return (
    text.includes('transfer from savings') ||
    text.includes('transfer to savings') ||
    text.includes('savings transfer') ||
    text.includes('internal transfer')
  );
}

// Hex → transparent-ish tile bg / border
function tint(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// UK, Manchester & Australia Income Benchmarks (ONS / ASHE & ABS statistics for FULL-TIME WORKING INDIVIDUALS, excluding students)
const AGE_BENCHMARKS = [
  {
    id: 'manchester_avg',
    label: 'Manchester 23yo Full-Time',
    monthlyNet: 1950,
    annualGross: 29000,
    description: 'Average net monthly earnings for full-time working 23yo young professionals in Manchester',
  },
  {
    id: 'uk_22_29_median',
    label: 'UK 22–29 Full-Time Median',
    monthlyNet: 2100,
    annualGross: 31500,
    description: 'UK national median net monthly earnings for full-time workers aged 22–29',
  },
  {
    id: 'australia_23yo_ft',
    label: 'Australia 23yo FT ($72k AUD)',
    monthlyNet: 2400,
    annualGross: 36000,
    description: 'ABS median net monthly earnings for 23yo full-time working graduates in Australia (~$72,000 AUD/yr)',
  },
  {
    id: 'uk_top_10',
    label: 'UK Top 10% (Age 22–29)',
    monthlyNet: 2850,
    annualGross: 43000,
    description: '90th percentile income for full-time working young adults (22–29) in the UK',
  },
];

export default function FinanceIncome() {
  const finance = useFinanceData();
  const { transactions, categories, settings, updateTransaction, addCategory, refetch } = finance;
  const { reimbursementsOn } = useFixedExpenses();
  const baseCurrency = settings?.base_currency || 'GBP';

  const [activeTab, setActiveTab] = useState<'income' | 'reimbursements'>('income');
  const [monthOffset, setMonthOffset] = useState(0);
  const [assigningTxId, setAssigningTxId] = useState<string | null>(null);
  const [reimbursementFilter, setReimbursementFilter] = useState<'all' | 'pending' | 'reimbursed'>('all');
  const [matchingTxId, setMatchingTxId] = useState<string | null>(null);
  const [newSourceName, setNewSourceName] = useState('');
  const [isAddingSource, setIsAddingSource] = useState(false);
  const [selectedBenchmarkId, setSelectedBenchmarkId] = useState<string>('manchester_avg');

  const monthStart = useMemo(() => startOfMonth(addMonths(new Date(), monthOffset)), [monthOffset]);
  const monthEnd = useMemo(() => endOfMonth(monthStart), [monthStart]);
  const monthLabel = format(monthStart, 'MMMM yyyy');

  // Dynamic income sources: active categories always shown; archived shown only if month has transactions
  const incomeCats = useMemo(() => {
    const seen = new Set<string>();
    const catById = new Map(categories.map(c => [c.id, c]));
    const monthTxCategoryIds = new Set(
      transactions
        .filter(t => {
          const d = getEffectiveTxMonthDate(t, catById);
          return d >= monthStart && d <= monthEnd;
        })
        .map(t => t.category_id)
    );

    return categories
      .filter(c => c.type === 'income')
      .filter(c => {
        if (c.is_archived && !monthTxCategoryIds.has(c.id)) {
          return false;
        }
        const k = c.name.trim().toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
  }, [categories, transactions, monthStart, monthEnd]);

  const BUCKETS: Bucket[] = useMemo(() => {
    const sourceBuckets: Bucket[] = incomeCats.map((c, i) => {
      const color = c.color || FALLBACK_PALETTE[i % FALLBACK_PALETTE.length];
      const key = c.name.trim().toLowerCase();
      return {
        key: c.id,
        label: c.name,
        bg: tint(color, 0.18),
        border: color,
        accent: color,
        text: color,
        icon: Briefcase,
        categoryId: c.id,
        matchers: LEGACY_MATCHERS[key] || [],
      };
    });
    sourceBuckets.push({
      key: 'reimbursement',
      label: 'Reimbursements',
      bg: '#E0F2FE',
      border: '#38BDF8',
      accent: '#0284C7',
      text: '#075985',
      icon: Home,
      matchers: [],
    });
    sourceBuckets.push({
      key: 'other',
      label: 'Other',
      bg: PINK_WASH,
      border: PINK_SOFT,
      accent: PINK,
      text: '#831843',
      icon: HelpCircle,
      matchers: [],
    });
    return sourceBuckets;
  }, [incomeCats]);

  function classifyTx(tx: any): string {
    if (tx.category_id) {
      const hit = BUCKETS.find(b => b.categoryId === tx.category_id);
      if (hit) return hit.key;
    }
    const hay = `${(tx.merchant || '').toLowerCase()} ${(tx.description || '').toLowerCase()}`;
    const numAmt = Math.abs(tx.amount || 0);
    const isWeeklyPaycheck = (
      (numAmt >= 60 && numAmt <= 90) ||
      (numAmt >= 120 && numAmt <= 180) ||
      Math.abs(numAmt - 72.8) < 0.5 ||
      Math.abs(numAmt - 140) < 1.0
    );
    if (hay.includes('batchbase')) {
      const ventureBucket = BUCKETS.find(b => b.key.includes('venture') || b.key.includes('batchbase') || b.label.toLowerCase().includes('venture'));
      if (ventureBucket) return ventureBucket.key;
    }
    void isWeeklyPaycheck;
    for (const b of BUCKETS) {
      if (b.key === 'other' || b.key === 'reimbursement') continue;
      if (b.matchers.some(m => hay.includes(m))) return b.key;
    }
    return 'other';
  }

  const incomeTxs = useMemo(() => {
    const { cleaned: deduped } = deduplicateTransactions(transactions);
    let gammaCounted = false;
    return deduped.filter(tx => {
      if (tx.amount <= 0) return false;
      if (tx.is_reimbursable) return false; // Exclude employer work payback deposits from earned personal income
      if ((tx as any).is_refund || (tx as any).is_kiri_payback) return false; // Exclude refunds and non-excess paybacks

      // If explicitly assigned to an income category (or has excess payback over a paired purchase), bypass transfer filter
      const cat = categories.find(c => c.id === tx.category_id);
      const isExplicitIncome = cat?.type === 'income' || Boolean((tx as any).has_payback_excess_income);
      if (!isExplicitIncome && isInternalTransfer(tx)) return false;

      const d = getEffectiveTxMonthDate(tx, categories);
      if (d < monthStart || d > monthEnd) return false;

      const amt = baseAmt(tx);
      const rawText = `${tx.merchant || ''} ${tx.description || ''} ${cat?.name || ''}`.toLowerCase();
      const isSalary = amt >= 1000 && (rawText.includes('gamma') || rawText.includes('salary') || rawText.includes('payroll'));
      if (isSalary) {
        if (gammaCounted) return false;
        gammaCounted = true;
      }

      return true;
    });
  }, [transactions, categories, monthStart, monthEnd]);

  const grandTotal = useMemo(() => incomeTxs.reduce((s, tx) => s + baseAmt(tx), 0), [incomeTxs]);

  const reimbursementTotal = useMemo(() => {
    const monthIso = format(monthStart, 'yyyy-MM-dd');
    return reimbursementsOn(monthIso).reduce((s, r) => s + r.amount, 0);
  }, [monthStart, reimbursementsOn]);
  const grandTotalWithReimbursements = grandTotal + reimbursementTotal;

  const bucketed = useMemo(() => {
    const map: Record<string, { total: number; count: number; txs: any[] }> = {};
    for (const b of BUCKETS) map[b.key] = { total: 0, count: 0, txs: [] };
    for (const tx of incomeTxs) {
      const k = classifyTx(tx);
      if (!map[k]) map[k] = { total: 0, count: 0, txs: [] };
      map[k].total += baseAmt(tx);
      map[k].count += 1;
      map[k].txs.push(tx);
    }
    const monthIso = format(monthStart, 'yyyy-MM-dd');
    for (const r of reimbursementsOn(monthIso)) {
      map.reimbursement.total += r.amount;
      map.reimbursement.count += 1;
      map.reimbursement.txs.push({ id: `phantom-${r.id}`, description: r.name, amount: r.amount, currency: baseCurrency, posted_at: monthIso, phantom: true });
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomeTxs, BUCKETS, monthStart, reimbursementsOn]);

  const pieData = useMemo(() => {
    return BUCKETS.map(b => {
      const amount = bucketed[b.key]?.total || 0;
      return {
        key: b.key,
        name: b.label,
        value: amount,
        color: b.accent,
        count: bucketed[b.key]?.count || 0,
        percentage: grandTotalWithReimbursements > 0 ? (amount / grandTotalWithReimbursements) * 100 : 0,
      };
    })
      .filter(item => item.value > 0)
      .sort((a, b) => b.value - a.value);
  }, [BUCKETS, bucketed, grandTotalWithReimbursements]);

  const sortedBuckets = useMemo(() => {
    return [...BUCKETS].sort((a, b) => {
      const totalA = bucketed[a.key]?.total || 0;
      const totalB = bucketed[b.key]?.total || 0;
      if (totalB !== totalA) {
        return totalB - totalA;
      }
      const countA = bucketed[a.key]?.count || 0;
      const countB = bucketed[b.key]?.count || 0;
      if (countB !== countA) return countB - countA;
      return a.label.localeCompare(b.label);
    });
  }, [BUCKETS, bucketed]);

  const selectedBenchmark = useMemo(() => (
    AGE_BENCHMARKS.find(b => b.id === selectedBenchmarkId) || AGE_BENCHMARKS[0]
  ), [selectedBenchmarkId]);

  const diffMonthly = grandTotalWithReimbursements - selectedBenchmark.monthlyNet;
  const percentDiff = selectedBenchmark.monthlyNet > 0 ? (diffMonthly / selectedBenchmark.monthlyNet) * 100 : 0;
  const annualizedUser = grandTotalWithReimbursements * 12;

  const { percentileLabel, percentileRank } = useMemo(() => {
    const inc = grandTotalWithReimbursements;
    if (inc >= 4000) return { percentileLabel: 'Top 2%', percentileRank: 98 };
    if (inc >= 3200) return { percentileLabel: 'Top 5%', percentileRank: 95 };
    if (inc >= 2750) return { percentileLabel: 'Top 10%', percentileRank: 90 };
    if (inc >= 2400) return { percentileLabel: 'Top 20%', percentileRank: 80 };
    if (inc >= 2100) return { percentileLabel: 'Top 35%', percentileRank: 65 };
    if (inc >= 1750) return { percentileLabel: 'Top 50%', percentileRank: 50 };
    return { percentileLabel: 'Top 70%', percentileRank: 30 };
  }, [grandTotalWithReimbursements]);

  const handleAssignTx = async (txId: string, categoryId: string | null) => {
    const updateData: any = { category_id: categoryId };
    if (categoryId) {
      const cat = categories.find(c => c.id === categoryId);
      if (cat?.type === 'income') {
        updateData.is_transfer = false;
        updateData.transfer_status = null;
        updateData.transfer_side = null;
      }
    }
    await updateTransaction(txId, updateData);
    setAssigningTxId(null);
    toast.success(categoryId ? 'Moved to source' : 'Moved to Other');
  };

  const handleCreateAndAssignSource = async (txId: string) => {
    if (!newSourceName.trim()) return;
    const newCat = await addCategory({ name: newSourceName.trim(), type: 'income', color: '#db2777' });
    if (newCat) {
      await handleAssignTx(txId, newCat.id);
      setNewSourceName('');
      setIsAddingSource(false);
    }
  };

  const topBucket = [...BUCKETS].sort((a, b) => (bucketed[b.key]?.total || 0) - (bucketed[a.key]?.total || 0))[0];
  const topShare = grandTotal > 0 && topBucket ? ((bucketed[topBucket.key]?.total || 0) / grandTotal) * 100 : 0;

  // --- Expected Monthly Income (Actual Landed + Remaining Certain Weekly VA Payments) ---
  const vaProjection = useMemo(() => {
    const vaBucket = BUCKETS.find(b => {
      const l = b.label.trim().toLowerCase();
      return l.includes('venture') || l.includes('batchbase') || l === 'va';
    });
    const vaData = vaBucket ? (bucketed[vaBucket.key] || { total: 0, count: 0, txs: [] }) : { total: 0, count: 0, txs: [] };

    // Count how many weekly payment equivalents have already landed this month
    // (e.g. if a double £140+ payment landed, that covers 2 Thursdays)
    const effectiveWeeksLanded = vaData.txs.reduce((acc, tx) => {
      const amt = baseAmt(tx);
      if (amt >= 120) return acc + Math.round(amt / 72.8);
      return acc + 1;
    }, 0);

    // Use this month's actual weekly VA payment rate if landed (e.g. £218.40 / 3 = £72.80), otherwise fallback to £72.80
    const typicalVaWeekly = effectiveWeeksLanded > 0
      ? vaData.total / effectiveWeeksLanded
      : 72.80;

    // Count actual Thursdays (day 4) in the selected month
    let thursdaysInMonth = 0;
    const cursor = new Date(monthStart.getFullYear(), monthStart.getMonth(), 1);
    const lastDay = monthEnd.getDate();
    for (let d = 1; d <= lastDay; d++) {
      cursor.setDate(d);
      if (cursor.getDay() === 4) {
        thursdaysInMonth += 1;
      }
    }

    const totalExpectedWeeks = Math.max(thursdaysInMonth, effectiveWeeksLanded);
    const isPastMonth = monthOffset < 0;
    const remainingWeeks = isPastMonth ? 0 : Math.max(0, totalExpectedWeeks - effectiveWeeksLanded);
    const remainingVaAmount = remainingWeeks * typicalVaWeekly;
    const fullMonthVaExpected = vaData.total + remainingVaAmount;
    const expectedMonthlyTotal = grandTotalWithReimbursements + remainingVaAmount;

    return {
      vaBucketLabel: vaBucket?.label || 'Venture Advisory (VA)',
      vaLandedTotal: vaData.total,
      vaLandedCount: effectiveWeeksLanded,
      totalExpectedWeeks,
      remainingWeeks,
      typicalVaWeekly,
      remainingVaAmount,
      fullMonthVaExpected,
      expectedMonthlyTotal,
    };
  }, [BUCKETS, bucketed, monthStart, monthEnd, monthOffset, grandTotalWithReimbursements]);

  // --- Work Travel Reimbursements Logic ---
  const allReimbursements = useMemo(() => (
    transactions.filter(tx => tx.is_reimbursable && tx.amount < 0)
  ), [transactions]);

  const pendingReimbursements = useMemo(() => (
    allReimbursements.filter(tx => tx.reimbursement_status !== 'reimbursed')
  ), [allReimbursements]);

  const clearedReimbursements = useMemo(() => (
    allReimbursements.filter(tx => tx.reimbursement_status === 'reimbursed')
  ), [allReimbursements]);

  const totalPendingAmount = useMemo(() => (
    pendingReimbursements.reduce((s, tx) => s + Math.abs(baseAmt(tx)), 0)
  ), [pendingReimbursements]);

  const totalClearedAmount = useMemo(() => (
    clearedReimbursements.reduce((s, tx) => s + Math.abs(baseAmt(tx)), 0)
  ), [clearedReimbursements]);

  const displayedReimbursements = useMemo(() => {
    if (reimbursementFilter === 'pending') return pendingReimbursements;
    if (reimbursementFilter === 'reimbursed') return clearedReimbursements;
    return allReimbursements;
  }, [reimbursementFilter, pendingReimbursements, clearedReimbursements, allReimbursements]);

  const positiveDeposits = useMemo(() => (
    transactions.filter(tx => tx.amount > 0 && !tx.is_transfer)
  ), [transactions]);

  const handleToggleReimbursementStatus = async (txId: string, currentStatus?: string | null) => {
    const newStatus = currentStatus === 'reimbursed' ? 'pending' : 'reimbursed';
    await updateTransaction(txId, {
      reimbursement_status: newStatus,
      reimbursed_at: newStatus === 'reimbursed' ? new Date().toISOString() : null,
    } as any);
    toast.success(newStatus === 'reimbursed' ? 'Marked as Reimbursed & Settled' : 'Reopened as Pending Claim');
  };

  const handleMatchPayoutDeposit = async (claimId: string, payoutTxId: string) => {
    // 1) Mark claim settled
    await updateTransaction(claimId, {
      reimbursement_status: 'reimbursed',
      reimbursement_payout_id: payoutTxId,
      reimbursed_at: new Date().toISOString(),
    } as any);
    // 2) Flag payout transaction as reimbursable so it doesn't inflate personal income
    await updateTransaction(payoutTxId, {
      is_reimbursable: true,
      reimbursement_status: 'reimbursed',
    } as any);
    setMatchingTxId(null);
    toast.success('Matched payout deposit! Payback excluded from earned income.');
  };

  const [paybackDialogOpen, setPaybackDialogOpen] = useState(false);
  const [sourceTxForPayback, setSourceTxForPayback] = useState<any | null>(null);

  const handleLinkPayback = async (expenseTx: any, incomeTx: any) => {
    if (!expenseTx || !incomeTx) return;
    try {
      const origExpAmt = expenseTx.original_amount !== undefined ? Number(expenseTx.original_amount) : Number(expenseTx.amount) || 0;
      const origExpBase = expenseTx.original_base_amount !== undefined ? Number(expenseTx.original_base_amount) : Number(expenseTx.base_amount ?? expenseTx.amount) || 0;
      const origIncAmt = incomeTx.original_amount !== undefined ? Number(incomeTx.original_amount) : Number(incomeTx.amount) || 0;
      const origIncBase = incomeTx.original_base_amount !== undefined ? Number(incomeTx.original_base_amount) : Number(incomeTx.base_amount ?? incomeTx.amount) || 0;

      const expenseBaseAbs = Math.abs(origExpBase);
      const paybackAbs = Math.abs(origIncAmt);
      const paybackBaseAbs = Math.abs(origIncBase);

      const existingExpMeta = (expenseTx.raw as any)?.payback_meta || {};
      const prevLinkedIds: string[] = Array.isArray(existingExpMeta.linked_income_ids)
        ? existingExpMeta.linked_income_ids
        : existingExpMeta.linked_income_id
        ? [existingExpMeta.linked_income_id]
        : [];
      const nextLinkedIncomeIds = Array.from(new Set([...prevLinkedIds, incomeTx.id]));

      const totalPaybackBase = nextLinkedIncomeIds.reduce((sum, id) => {
        if (id === incomeTx.id) return sum + paybackBaseAbs;
        const found = transactions.find(t => t.id === id);
        if (!found) return sum;
        const fOrigBase = (found as any).original_base_amount !== undefined ? Number((found as any).original_base_amount) : Number(found.base_amount ?? found.amount) || 0;
        return sum + Math.abs(fOrigBase);
      }, 0);

      const netSpendBase = Math.max(0, Math.round((expenseBaseAbs - totalPaybackBase) * 100) / 100);
      const netExcessIncomeBase = Math.max(0, Math.round((totalPaybackBase - expenseBaseAbs) * 100) / 100);

      const existingIncMeta = (incomeTx.raw as any)?.payback_meta || {};
      const prevExpIds: string[] = Array.isArray(existingIncMeta.linked_expense_ids)
        ? existingIncMeta.linked_expense_ids
        : existingIncMeta.linked_expense_id
        ? [existingIncMeta.linked_expense_id]
        : [];
      const nextLinkedExpenseIds = Array.from(new Set([...prevExpIds, expenseTx.id]));

      const incomeRaw = typeof incomeTx.raw === 'object' && incomeTx.raw !== null ? { ...incomeTx.raw } : {};
      const expenseRaw = typeof expenseTx.raw === 'object' && expenseTx.raw !== null ? { ...expenseTx.raw } : {};

      await updateTransaction(incomeTx.id, {
        is_refund: netExcessIncomeBase <= 0.01,
        matched_transaction_id: expenseTx.id,
        is_transfer: false,
        transfer_status: null,
        transfer_side: null,
        raw: {
          ...incomeRaw,
          payback_meta: {
            is_payback: true,
            linked_expense_id: expenseTx.id,
            linked_expense_ids: nextLinkedExpenseIds,
            expense_description: expenseTx.description,
            expense_amount: origExpAmt,
            expense_base_amount: origExpBase,
            payback_amount: paybackAbs,
            payback_base_amount: paybackBaseAbs,
          },
        },
      } as any);

      await updateTransaction(expenseTx.id, {
        matched_transaction_id: incomeTx.id,
        raw: {
          ...expenseRaw,
          payback_meta: {
            has_payback: true,
            linked_income_id: incomeTx.id,
            linked_income_ids: nextLinkedIncomeIds,
            income_description: incomeTx.description,
            payback_amount: totalPaybackBase,
            payback_base_amount: totalPaybackBase,
            net_amount: netSpendBase,
          },
        },
      } as any);

      if (netSpendBase <= 0.01 && netExcessIncomeBase <= 0.01) {
        toast.success(`Paired payback! Both "${expenseTx.description}" and the payback are now neutral (£0 spend · £0 income).`);
      } else if (netSpendBase > 0.01) {
        toast.success(`Paired payback! Only the remaining −${formatCurrency(netSpendBase, baseCurrency)} is deducted from spending (£0 added to income).`);
      } else {
        toast.success(`Paired payback! "${expenseTx.description}" is neutral (£0 spend) and only the extra +${formatCurrency(netExcessIncomeBase, baseCurrency)} is added to income.`);
      }
      await refetch();
    } catch (err) {
      console.error('Error linking payback:', err);
      toast.error('Failed to link payback');
    }
  };

  const handleUnlinkPayback = async (tx: any) => {
    if (!tx) return;
    try {
      const meta = (tx.raw as any)?.payback_meta;
      const updatedRaw = typeof tx.raw === 'object' && tx.raw !== null ? { ...tx.raw } : {};
      delete updatedRaw.payback_meta;

      await updateTransaction(tx.id, {
        is_refund: false,
        matched_transaction_id: null,
        raw: updatedRaw,
      } as any);

      if (meta?.is_payback) {
        const expIds: string[] = Array.isArray(meta.linked_expense_ids)
          ? meta.linked_expense_ids
          : meta.linked_expense_id
          ? [meta.linked_expense_id]
          : tx.matched_transaction_id
          ? [tx.matched_transaction_id]
          : [];

        for (const eid of expIds) {
          const expenseTx = transactions.find(t => t.id === eid);
          if (expenseTx) {
            const updatedExpenseRaw = typeof expenseTx.raw === 'object' && expenseTx.raw !== null ? { ...expenseTx.raw } : {};
            delete updatedExpenseRaw.payback_meta;
            await updateTransaction(expenseTx.id, {
              matched_transaction_id: null,
              raw: updatedExpenseRaw,
            } as any);
          }
        }
      } else if (meta?.has_payback) {
        const incIds: string[] = Array.isArray(meta.linked_income_ids)
          ? meta.linked_income_ids
          : meta.linked_income_id
          ? [meta.linked_income_id]
          : tx.matched_transaction_id
          ? [tx.matched_transaction_id]
          : [];

        for (const iid of incIds) {
          const incTx = transactions.find(t => t.id === iid);
          if (incTx) {
            const updatedIncRaw = typeof incTx.raw === 'object' && incTx.raw !== null ? { ...incTx.raw } : {};
            delete updatedIncRaw.payback_meta;
            await updateTransaction(incTx.id, {
              is_refund: false,
              matched_transaction_id: null,
              raw: updatedIncRaw,
            } as any);
          }
        }
      }
      toast.success('Payback link removed.');
      await refetch();
    } catch (err) {
      console.error(err);
      toast.error('Failed to unlink payback');
    }
  };

  const handleToggleStandalonePayback = async (tx: any) => {
    if (!tx) return;
    try {
      const isCurrentlyRefund = Boolean((tx as any).is_refund || (tx.raw as any)?.payback_meta?.is_payback);
      const newIsRefund = !isCurrentlyRefund;
      const rawObj = typeof tx.raw === 'object' && tx.raw !== null ? { ...tx.raw } : {};
      if (newIsRefund) {
        rawObj.payback_meta = { is_payback: true, is_standalone: true };
      } else {
        delete rawObj.payback_meta;
      }
      await updateTransaction(tx.id, {
        is_refund: newIsRefund,
        matched_transaction_id: null,
        is_transfer: false,
        transfer_status: null,
        transfer_side: null,
        raw: rawObj,
      } as any);
      toast.success(
        newIsRefund
          ? 'Marked as Friend Payback — added back to this week\'s Fun Money!'
          : 'Friend Payback flag removed.'
      );
      await refetch();
    } catch (err) {
      console.error('Error toggling friend payback:', err);
      toast.error('Failed to update friend payback');
    }
  };

  const handleUnflagReimbursement = async (txId: string) => {
    await updateTransaction(txId, {
      is_reimbursable: false,
      reimbursement_status: null,
      reimbursement_payout_id: null,
      reimbursed_at: null,
    } as any);
    toast('Removed from Work Reimbursements — returned to personal expenses');
  };

  const exportClaimsCSV = () => {
    if (allReimbursements.length === 0) {
      toast.info('No work claims to export');
      return;
    }
    const headers = ['Date', 'Merchant', 'Description', 'Category', 'Amount', 'Currency', 'Status'];
    const rows = allReimbursements.map(tx => {
      const cat = categories.find(c => c.id === tx.category_id);
      return [
        formatUkDate(tx.posted_at, 'yyyy-MM-dd'),
        `"${(tx.merchant || '').replace(/"/g, '""')}"`,
        `"${(tx.description || '').replace(/"/g, '""')}"`,
        `"${(cat?.name || 'Uncategorised').replace(/"/g, '""')}"`,
        Math.abs(baseAmt(tx)).toFixed(2),
        tx.currency || baseCurrency,
        tx.reimbursement_status || 'pending',
      ].join(',');
    });
    const content = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `work_travel_expense_claims_${format(new Date(), 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Downloaded expense claim CSV');
  };

  const copyClaimsSummary = () => {
    if (pendingReimbursements.length === 0) {
      toast.info('No pending claims to copy');
      return;
    }
    const lines = pendingReimbursements.map(tx => {
      const cat = categories.find(c => c.id === tx.category_id);
      return `• ${formatUkDate(tx.posted_at, 'dd MMM yyyy')} - ${tx.merchant || tx.description} (${cat?.name || 'Work Expense'}): ${formatCurrency(Math.abs(baseAmt(tx)), baseCurrency)}`;
    });
    const total = pendingReimbursements.reduce((s, tx) => s + Math.abs(baseAmt(tx)), 0);
    const text = `💼 Work Travel Expense Claim Summary:\n\n${lines.join('\n')}\n\nTotal Pending Claim: ${formatCurrency(total, baseCurrency)}`;
    navigator.clipboard.writeText(text);
    toast.success('Copied expense claim summary to clipboard!');
  };

  return (
    <div className="w-full font-body">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header & Sub-Page Tabs */}
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-4xl font-display font-bold text-slate-900 tracking-tight">
              Income &amp; Reimbursements
            </h1>
            <p className="text-slate-500 mt-1">Track earned cash and double-check out-of-pocket work travel claims.</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Month Switcher (Income tab) */}
            {activeTab === 'income' && (
              <div className="flex items-center gap-1 bg-white/80 backdrop-blur-md rounded-2xl p-1.5 shadow-sm border border-[#FF7AD1]/30">
                <Button size="sm" variant="ghost" onClick={() => setMonthOffset(m => m - 1)} className="h-9 w-9 p-0 rounded-xl text-[#FF2EB8] hover:bg-[#FFF5FA]">
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <div className="px-3 font-display font-bold text-sm text-[#FF2EB8] min-w-[120px] text-center">{monthLabel}</div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setMonthOffset(m => Math.min(0, m + 1))}
                  disabled={monthOffset >= 0}
                  className="h-9 w-9 p-0 rounded-xl text-[#FF2EB8] hover:bg-[#FFF5FA]"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            )}

            {/* Work Reimbursements Link */}
            <button
              onClick={() => setActiveTab(activeTab === 'reimbursements' ? 'income' : 'reimbursements')}
              className={`px-4 py-2.5 rounded-2xl text-xs font-display font-bold transition-all flex items-center gap-1.5 shadow-sm border ${
                activeTab === 'reimbursements'
                  ? 'bg-[#0284C7] text-white border-[#0284C7]'
                  : 'bg-white/80 backdrop-blur-md text-slate-700 hover:text-slate-900 border-[#FF7AD1]/30 hover:bg-white'
              }`}
            >
              <Briefcase className={`w-3.5 h-3.5 ${activeTab === 'reimbursements' ? 'text-white' : 'text-[#0284C7]'}`} />
              {activeTab === 'reimbursements' ? '← Back to Earned Income' : 'Work Reimbursements'}
              {pendingReimbursements.length > 0 && activeTab !== 'reimbursements' && (
                <span className="ml-1 bg-[#0284C7] text-white px-1.5 py-0.5 rounded-full text-[10px]">
                  {pendingReimbursements.length}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* --- VIEW: EARNED INCOME --- */}
        {activeTab === 'income' && (
          <div className="space-y-6">
          {/* Bento hero (Condensed Single-Row Grid) */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            {/* Total earned hero */}
            <div
              className="md:col-span-2 bg-white rounded-2xl sm:rounded-[2rem] p-4 sm:p-6 border-2 border-[#FF2EB8] relative overflow-hidden flex flex-col justify-between min-h-[135px] sm:min-h-[140px] shadow-[4px_4px_0px_0px_#FF2EB8] sm:shadow-[6px_6px_0px_0px_#FF2EB8]"
            >
              <div className="relative z-10">
                <p className="text-[#FF2EB8] font-display font-bold uppercase tracking-widest text-[11px] sm:text-xs mb-1">
                  Total earned · {monthLabel}
                </p>
                <h2 className="text-2xl sm:text-4xl font-display font-black text-slate-900 tabular-nums leading-none">
                  {formatCurrency(grandTotalWithReimbursements, baseCurrency)}
                </h2>
                <div className="mt-3 flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <div className="inline-flex items-center gap-1.5 bg-[#86EFAC] px-2.5 sm:px-3 py-1 rounded-full text-[#166534] text-[11px] sm:text-xs font-bold">
                    <TrendingUp className="w-3.5 h-3.5" />
                    {incomeTxs.length} payment{incomeTxs.length === 1 ? '' : 's'} · {BUCKETS.length} sources
                    {reimbursementTotal > 0 && <span className="ml-1 opacity-80">· incl. {formatCurrency(reimbursementTotal, baseCurrency)} reimb.</span>}
                  </div>
                  {(bucketed.other?.count || 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => document.getElementById('bucket-other')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                      className="inline-flex items-center gap-1 bg-[#FF7AD1] text-white px-2.5 sm:px-3 py-1 rounded-full text-[11px] sm:text-xs font-bold hover:bg-[#FF2EB8] transition-colors"
                    >
                      <HelpCircle className="w-3.5 h-3.5" />
                      {bucketed.other?.count} in Other · Tap to tag
                    </button>
                  )}
                </div>
              </div>
              <div className="absolute -top-12 -right-12 w-32 h-32 bg-[#FF7AD1]/15 rounded-full" />
              <div className="absolute -bottom-8 -left-8 w-20 h-20 bg-[#86EFAC]/20 rounded-full" />
            </div>

            {/* Top source tile */}
            <div className="md:col-span-2 bg-[#86EFAC] rounded-2xl sm:rounded-[2rem] p-4 sm:p-6 border-2 border-[#22C55E] flex flex-col justify-between min-h-[135px] sm:min-h-[140px]">
              <div className="flex justify-between items-start">
                <div className="bg-white/50 p-2 sm:p-2.5 rounded-xl">
                  <TrendingUp className="w-4 h-4 sm:w-5 sm:h-5 text-[#166534]" />
                </div>
                <span className="bg-white px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-full text-[#166534] text-[11px] sm:text-xs font-bold uppercase font-display tracking-wide">
                  Top source
                </span>
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-display font-bold text-[#166534]">{topBucket?.label || '—'}</h3>
                <div className="mt-1.5 sm:mt-2 w-full bg-white/50 rounded-full h-2.5 overflow-hidden">
                  <div
                    className="h-full transition-all duration-500"
                    style={{ width: `${topShare}%`, backgroundColor: GREEN }}
                  />
                </div>
                <p className="mt-1 sm:mt-1.5 text-xs text-[#166534]/90 font-semibold tabular-nums">
                  {formatCurrency(topBucket ? bucketed[topBucket.key]?.total || 0 : 0, baseCurrency)} · {topShare.toFixed(0)}% of month
                </p>
              </div>
            </div>
          </div>

            {/* Income Breakdown Pie Chart Card */}
            <div className="bg-white rounded-2xl sm:rounded-[2rem] p-4 sm:p-7 border-2 border-[#FF7AD1]/30 shadow-sm relative overflow-hidden">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-[#FFF5FA] flex items-center justify-center text-[#FF2EB8] border border-[#FF7AD1]/30 shrink-0">
                    <PieChart className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-display font-bold text-xl text-slate-900">Income Breakdown</h3>
                    <p className="text-xs text-slate-500">Percentage share of each income stream for {monthLabel}</p>
                  </div>
                </div>
                {pieData.length > 0 && (
                  <Badge variant="outline" className="w-fit bg-[#FFF5FA] border-[#FF7AD1]/40 text-[#FF2EB8] font-display font-bold px-3 py-1 rounded-full text-xs">
                    {pieData.length} active source{pieData.length === 1 ? '' : 's'}
                  </Badge>
                )}
              </div>

              {pieData.length === 0 ? (
                <div className="py-12 text-center text-slate-400 font-medium">
                  <PieChart className="w-12 h-12 mx-auto mb-3 text-slate-300 opacity-60" />
                  <p>No income transactions recorded for {monthLabel}</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
                  {/* Interactive Donut Pie Chart */}
                  <div className="lg:col-span-5 h-[240px] relative flex items-center justify-center">
                    <ResponsiveContainer width="100%" height="100%">
                      <RePieChart>
                        <Pie
                          data={pieData}
                          cx="50%"
                          cy="50%"
                          innerRadius={65}
                          outerRadius={95}
                          paddingAngle={3}
                          dataKey="value"
                          animationDuration={800}
                        >
                          {pieData.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={entry.color} stroke="none" />
                          ))}
                        </Pie>
                        <Tooltip
                          content={({ active, payload }: any) => {
                            if (active && payload && payload.length) {
                              const data = payload[0].payload;
                              return (
                                <div className="bg-white/95 backdrop-blur-md px-4 py-2.5 rounded-2xl shadow-xl border border-slate-200 text-xs font-body">
                                  <div className="flex items-center gap-2 mb-1">
                                    <div className="w-3.5 h-3.5 rounded-full shadow-sm" style={{ backgroundColor: data.color }} />
                                    <span className="font-display font-bold text-slate-900">{data.name}</span>
                                  </div>
                                  <div className="text-slate-600 font-medium space-y-0.5">
                                    <p className="text-sm font-bold text-slate-900 tabular-nums">
                                      {formatCurrency(data.value, baseCurrency)}
                                    </p>
                                    <p className="text-slate-500">
                                      {data.percentage.toFixed(1)}% of income ({data.count} payment{data.count === 1 ? '' : 's'})
                                    </p>
                                  </div>
                                </div>
                              );
                            }
                            return null;
                          }}
                        />
                      </RePieChart>
                    </ResponsiveContainer>
                    {/* Donut Center Label */}
                    <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center px-4">
                      <span className="text-slate-400 text-[10px] font-display font-bold uppercase tracking-wider">Total</span>
                      <span className="text-lg sm:text-xl font-display font-black text-slate-900 tabular-nums leading-tight">
                        {formatCurrency(grandTotalWithReimbursements, baseCurrency)}
                      </span>
                    </div>
                  </div>

                  {/* Sources List / Legend */}
                  <div className="lg:col-span-7 space-y-2.5">
                    {pieData.map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50/80 hover:bg-[#FFF5FA]/80 transition-colors border border-slate-100"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className="w-3.5 h-3.5 rounded-full shrink-0 shadow-sm"
                            style={{ backgroundColor: item.color }}
                          />
                          <div className="min-w-0">
                            <span className="font-display font-bold text-sm text-slate-900 block truncate">
                              {item.name}
                            </span>
                            <span className="text-xs text-slate-500 font-medium">
                              {item.count} payment{item.count === 1 ? '' : 's'}
                            </span>
                          </div>
                        </div>

                        <div className="text-right shrink-0 flex items-center gap-3">
                          <div>
                            <span className="font-display font-bold text-sm text-slate-900 block tabular-nums">
                              {formatCurrency(item.value, baseCurrency)}
                            </span>
                            <span className="text-xs font-bold text-[#FF2EB8] tabular-nums block">
                              {item.percentage.toFixed(1)}%
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Source widgets — sorted from most received to least received */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-start">
              {sortedBuckets.map(b => {
                const data = bucketed[b.key] || { total: 0, count: 0, txs: [] };
                const pct = grandTotalWithReimbursements > 0 ? (data.total / grandTotalWithReimbursements) * 100 : 0;
                const Icon = b.icon;
                const isQuarter = data.total < 20;

                return (
                  <Collapsible
                    key={b.key}
                    className={isQuarter ? "col-span-1 sm:col-span-1 lg:col-span-1" : "col-span-1 sm:col-span-2 lg:col-span-2"}
                  >
                    <div
                      id={`bucket-${b.key}`}
                      className={`rounded-[2rem] border-2 shadow-sm flex flex-col justify-between transition-all ${
                        isQuarter ? 'p-4 sm:p-5 min-h-[140px]' : 'p-6 min-h-[160px]'
                      }`}
                      style={{ background: b.bg, borderColor: b.border }}
                    >
                      {isQuarter ? (
                        /* --- QUARTER PILL CARD (£0) --- */
                        <div className="flex flex-col justify-between h-full space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div
                                className="w-9 h-9 rounded-xl bg-white/60 flex items-center justify-center shrink-0"
                                style={{ color: b.text }}
                              >
                                <Icon className="w-4.5 h-4.5" strokeWidth={2.4} />
                              </div>
                              <h3 className="font-display font-bold text-sm truncate" style={{ color: b.text }} title={b.label}>
                                {b.label}
                              </h3>
                            </div>
                            {b.key === 'other' && data.count > 0 && (
                              <Badge variant="outline" className="text-[9px] font-display font-bold px-1.5 py-0.2 rounded-full border-white/70 bg-white/60 shrink-0" style={{ color: b.text }}>
                                Tag
                              </Badge>
                            )}
                          </div>

                          <div>
                            <p className="text-xl sm:text-2xl font-display font-black tabular-nums leading-none" style={{ color: b.text }}>
                              {formatCurrency(data.total, baseCurrency)}
                            </p>
                            <p className="text-[11px] font-medium mt-1" style={{ color: b.text, opacity: 0.75 }}>
                              {data.count} {data.count === 1 ? 'payment' : 'payments'} · {pct.toFixed(0)}%
                            </p>
                          </div>

                          {/* Progress bar */}
                          <div className="h-1.5 rounded-full bg-white/60 overflow-hidden w-full">
                            <div
                              className="h-full rounded-full transition-all"
                              style={{ width: `${Math.max(pct > 0 ? pct : 0, pct > 0 ? 4 : 0)}%`, backgroundColor: b.accent }}
                            />
                          </div>

                          {data.count > 0 && (
                            <>
                              <CollapsibleTrigger asChild>
                                <button className="text-[11px] font-display font-bold hover:underline transition-colors text-left pt-0.5" style={{ color: b.text }}>
                                  View {data.count} transaction{data.count === 1 ? '' : 's'} ↓
                                </button>
                              </CollapsibleTrigger>

                              <CollapsibleContent>
                                <div className="mt-2 pt-2 border-t border-white/70 space-y-1.5">
                                  {data.txs.map(tx => (
                                    <div key={tx.id} className="flex items-center gap-2 text-xs bg-white/60 rounded-xl px-2.5 py-1.5">
                                      <div className="flex-1 min-w-0">
                                        <p className="truncate font-semibold text-slate-800 text-[11px]">{tx.description}</p>
                                        <p className="text-slate-500 text-[9px]">
                                          {formatUkDate(tx.posted_at, 'd MMM')}
                                          {tx.merchant && ` · ${tx.merchant}`}
                                        </p>
                                      </div>
                                      <span className="font-display font-bold text-[11px] tabular-nums shrink-0" style={{ color: GREEN_DEEP }}>
                                        +{formatCurrency(tx.base_amount !== undefined && tx.base_amount !== null ? tx.base_amount : tx.amount, baseCurrency)}
                                      </span>
                                      {!tx.phantom && (
                                        <Popover open={assigningTxId === tx.id} onOpenChange={o => setAssigningTxId(o ? tx.id : null)}>
                                          <PopoverTrigger asChild>
                                            <button className="p-1 rounded-lg hover:bg-white transition-colors text-slate-500 hover:text-slate-900 shrink-0" title="Move to source">
                                              <Tag className="h-3 w-3" />
                                            </button>
                                          </PopoverTrigger>
                                          <PopoverContent align="end" className="w-52 p-2 rounded-2xl border-2 border-[#FF7AD1]/30">
                                            <p className="text-[10px] font-display font-bold uppercase tracking-widest text-slate-400 mb-1.5 px-1">Move to source</p>
                                            <div className="space-y-0.5 max-h-48 overflow-y-auto pr-0.5">
                                              {incomeCats.map(c => (
                                                <button
                                                  key={c.id}
                                                  onClick={() => handleAssignTx(tx.id, c.id)}
                                                  className={`w-full text-left text-xs px-2 py-1.5 rounded-lg hover:bg-[#FFF5FA] flex items-center gap-2 ${
                                                    tx.category_id === c.id ? 'bg-[#FFF5FA] font-bold' : 'font-medium'
                                                  }`}
                                                >
                                                  {c.color && <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: c.color }} />}
                                                  <span className="truncate">{c.name}</span>
                                                </button>
                                              ))}
                                            </div>

                                            <div className="border-t border-slate-100 my-1" />

                                            {isAddingSource ? (
                                              <div className="flex items-center gap-1 p-1">
                                                <input
                                                  type="text"
                                                  placeholder="New source name..."
                                                  value={newSourceName}
                                                  onChange={e => setNewSourceName(e.target.value)}
                                                  className="w-full text-xs px-2 py-1 border rounded-lg focus:outline-none focus:border-[#FF2EB8]"
                                                  autoFocus
                                                  onKeyDown={e => {
                                                    if (e.key === 'Enter') handleCreateAndAssignSource(tx.id);
                                                  }}
                                                />
                                                <button
                                                  onClick={() => handleCreateAndAssignSource(tx.id)}
                                                  className="px-2 py-1 bg-[#FF2EB8] text-white text-xs font-bold rounded-lg hover:bg-[#db2777] shrink-0"
                                                >
                                                  Add
                                                </button>
                                              </div>
                                            ) : (
                                              <button
                                                onClick={() => setIsAddingSource(true)}
                                                className="w-full text-left text-xs px-2 py-1.5 rounded-lg hover:bg-[#FFF5FA] text-slate-600 hover:text-slate-900 flex items-center gap-1.5 font-medium"
                                              >
                                                + Add New Source
                                              </button>
                                            )}

                                            {tx.category_id && (
                                              <>
                                                <div className="border-t border-slate-100 my-1" />
                                                <button
                                                  onClick={() => handleAssignTx(tx.id, null)}
                                                  className="w-full text-left text-xs px-2 py-1.5 rounded-lg hover:bg-[#FFF5FA] text-[#FF2EB8] flex items-center gap-1.5 font-semibold"
                                                >
                                                  <X className="h-3 w-3" /> Move to Other
                                                </button>
                                              </>
                                            )}

                                            <div className="border-t border-slate-100 my-1" />
                                            <button
                                              onClick={() => {
                                                setAssigningTxId(null);
                                                setSourceTxForPayback(tx);
                                                setPaybackDialogOpen(true);
                                              }}
                                              className="w-full text-left text-xs px-2 py-1.5 rounded-lg hover:bg-emerald-50 text-emerald-700 flex items-center gap-1.5 font-semibold"
                                            >
                                              <Handshake className="h-3.5 w-3.5 text-emerald-600" /> Pair as Payback for Expense
                                            </button>
                                          </PopoverContent>
                                        </Popover>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </CollapsibleContent>
                            </>
                          )}
                        </div>
                      ) : (
                        /* --- HALF PILL CARD (>= 20) --- */
                        <div>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-3 flex-wrap">
                                <div className="w-11 h-11 rounded-2xl bg-white/60 flex items-center justify-center shrink-0" style={{ color: b.text }}>
                                  <Icon className="w-5 h-5" strokeWidth={2.4} />
                                </div>
                                <div className="min-w-0">
                                  <h3 className="font-display font-bold text-lg truncate" style={{ color: b.text }}>{b.label}</h3>
                                  <p className="text-xs font-medium mt-0.5" style={{ color: b.text, opacity: 0.75 }}>
                                    {data.count} {data.count === 1 ? 'payment' : 'payments'} · {pct.toFixed(0)}% of month
                                  </p>
                                </div>
                                {b.key === 'other' && data.count > 0 && (
                                  <Badge variant="outline" className="text-[10px] font-display font-bold px-2 py-0.5 rounded-full border-white/70 bg-white/60" style={{ color: b.text }}>
                                    Needs tagging
                                  </Badge>
                                )}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="text-2xl md:text-3xl font-display font-black tabular-nums leading-none" style={{ color: b.text }}>
                                {formatCurrency(data.total, baseCurrency)}
                              </p>
                            </div>
                          </div>

                          {/* Progress bar */}
                          <div className="mt-4 h-2 rounded-full bg-white/60 overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all"
                              style={{ width: `${pct}%`, backgroundColor: b.accent }}
                            />
                          </div>

                          {data.count > 0 && (
                            <>
                              <CollapsibleTrigger asChild>
                                <button className="mt-3 text-xs font-display font-bold hover:underline transition-colors" style={{ color: b.text }}>
                                  View {data.count} transaction{data.count === 1 ? '' : 's'} ↓
                                </button>
                              </CollapsibleTrigger>

                              <CollapsibleContent>
                                <div className="mt-3 pt-3 border-t border-white/70 space-y-1.5">
                                  {data.txs.map(tx => (
                                    <div key={tx.id} className="flex items-center gap-2 text-xs bg-white/60 rounded-xl px-3 py-2">
                                      <div className="flex-1 min-w-0">
                                        <p className="truncate font-semibold text-slate-800">{tx.description}</p>
                                        <p className="text-slate-500 text-[10px]">
                                          {formatUkDate(tx.posted_at, 'd MMM')}
                                          {tx.merchant && ` · ${tx.merchant}`}
                                        </p>
                                      </div>
                                      <span className="font-display font-bold tabular-nums" style={{ color: GREEN_DEEP }}>
                                        +{formatCurrency(tx.base_amount !== undefined && tx.base_amount !== null ? tx.base_amount : tx.amount, baseCurrency)}
                                      </span>
                                      {!tx.phantom && (
                                        <Popover open={assigningTxId === tx.id} onOpenChange={o => setAssigningTxId(o ? tx.id : null)}>
                                          <PopoverTrigger asChild>
                                            <button className="p-1 rounded-lg hover:bg-white transition-colors text-slate-500 hover:text-slate-900" title="Move to source">
                                              <Tag className="h-3.5 w-3.5" />
                                            </button>
                                          </PopoverTrigger>
                                          <PopoverContent align="end" className="w-52 p-2 rounded-2xl border-2 border-[#FF7AD1]/30">
                                            <p className="text-[10px] font-display font-bold uppercase tracking-widest text-slate-400 mb-1.5 px-1">Move to source</p>
                                            <div className="space-y-0.5 max-h-48 overflow-y-auto pr-0.5">
                                              {incomeCats.map(c => (
                                                <button
                                                  key={c.id}
                                                  onClick={() => handleAssignTx(tx.id, c.id)}
                                                  className={`w-full text-left text-xs px-2 py-1.5 rounded-lg hover:bg-[#FFF5FA] flex items-center gap-2 ${
                                                    tx.category_id === c.id ? 'bg-[#FFF5FA] font-bold' : 'font-medium'
                                                  }`}
                                                >
                                                  {c.color && <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: c.color }} />}
                                                  <span className="truncate">{c.name}</span>
                                                </button>
                                              ))}
                                            </div>

                                            <div className="border-t border-slate-100 my-1" />

                                            {isAddingSource ? (
                                              <div className="flex items-center gap-1 p-1">
                                                <input
                                                  type="text"
                                                  placeholder="New source name..."
                                                  value={newSourceName}
                                                  onChange={e => setNewSourceName(e.target.value)}
                                                  className="w-full text-xs px-2 py-1 border rounded-lg focus:outline-none focus:border-[#FF2EB8]"
                                                  autoFocus
                                                  onKeyDown={e => {
                                                    if (e.key === 'Enter') handleCreateAndAssignSource(tx.id);
                                                  }}
                                                />
                                                <button
                                                  onClick={() => handleCreateAndAssignSource(tx.id)}
                                                  className="px-2 py-1 bg-[#FF2EB8] text-white text-xs font-bold rounded-lg hover:bg-[#db2777] shrink-0"
                                                >
                                                  Add
                                                </button>
                                              </div>
                                            ) : (
                                              <button
                                                onClick={() => setIsAddingSource(true)}
                                                className="w-full text-left text-xs px-2 py-1.5 rounded-lg hover:bg-[#FFF5FA] text-slate-600 hover:text-slate-900 flex items-center gap-1.5 font-medium"
                                              >
                                                + Add New Source
                                              </button>
                                            )}

                                            {tx.category_id && (
                                              <>
                                                <div className="border-t border-slate-100 my-1" />
                                                <button
                                                  onClick={() => handleAssignTx(tx.id, null)}
                                                  className="w-full text-left text-xs px-2 py-1.5 rounded-lg hover:bg-[#FFF5FA] text-[#FF2EB8] flex items-center gap-1.5 font-semibold"
                                                >
                                                  <X className="h-3 w-3" /> Move to Other
                                                </button>
                                              </>
                                            )}

                                            <div className="border-t border-slate-100 my-1" />
                                            <button
                                              onClick={() => {
                                                setAssigningTxId(null);
                                                setSourceTxForPayback(tx);
                                                setPaybackDialogOpen(true);
                                              }}
                                              className="w-full text-left text-xs px-2 py-1.5 rounded-lg hover:bg-emerald-50 text-emerald-700 flex items-center gap-1.5 font-semibold"
                                            >
                                              <Handshake className="h-3.5 w-3.5 text-emerald-600" /> Pair as Payback for Expense
                                            </button>
                                          </PopoverContent>
                                        </Popover>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </CollapsibleContent>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </Collapsible>
                );
              })}
            </div>

            {/* Peer Income Benchmark Model Widget */}
            <div className="bg-white rounded-[2rem] p-6 sm:p-7 border-2 border-[#FF7AD1]/40 shadow-sm relative overflow-hidden space-y-6">
              {/* Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-5">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#FF2EB8] to-[#FF7AD1] flex items-center justify-center text-white shadow-md shrink-0">
                    <Award className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-display font-black text-xl text-slate-900">23yo Peer Benchmark Model</h3>
                      <Badge variant="outline" className="bg-[#FFF5FA] border-[#FF7AD1]/40 text-[#FF2EB8] font-display font-bold px-2.5 py-0.5 rounded-full text-[11px] flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-[#FF2EB8]" /> Manchester, UK · 🦘 Full-Time Workers (Excl. Students)
                      </Badge>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Comparing your monthly income ({formatCurrency(grandTotalWithReimbursements, baseCurrency)}) against UK &amp; local Manchester full-time employed benchmarks.
                    </p>
                  </div>
                </div>

                {/* Benchmark selector pill tabs */}
                <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-2xl shrink-0 overflow-x-auto">
                  {AGE_BENCHMARKS.map(b => (
                    <button
                      key={b.id}
                      onClick={() => setSelectedBenchmarkId(b.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-display font-bold whitespace-nowrap transition-all ${
                        selectedBenchmarkId === b.id
                          ? 'bg-[#FF2EB8] text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Peer Standing Percentage Scorecard */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-slate-50/80 rounded-2xl border border-slate-200/80">
                {/* Income Status */}
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 bg-white rounded-xl border border-emerald-100 shadow-xs">
                  <div className="w-8 h-8 rounded-lg bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold shrink-0">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-[10px] font-display font-bold uppercase tracking-wider text-slate-400">Income Status</p>
                    <p className="text-xs font-display font-extrabold text-emerald-700">
                      {percentDiff >= 0 ? `+${percentDiff.toFixed(0)}% Above Average` : `${Math.abs(percentDiff).toFixed(0)}% Below Average`}
                    </p>
                  </div>
                </div>

                {/* Overall Peer Standing */}
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 bg-white rounded-xl border border-pink-100 shadow-xs">
                  <div className="w-8 h-8 rounded-lg bg-pink-100 flex items-center justify-center text-[#FF2EB8] font-bold shrink-0">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-[10px] font-display font-bold uppercase tracking-wider text-slate-400">Overall Peer Standing</p>
                    <p className="text-xs font-display font-extrabold text-[#FF2EB8]">
                      {percentileLabel} (Top {100 - percentileRank}% UK FT Workers)
                    </p>
                  </div>
                </div>
              </div>

              {/* Stat Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {/* Card 1: Percentile Ranking */}
                <div className="bg-gradient-to-br from-[#FFF5FA] to-white rounded-2xl p-5 border border-[#FF7AD1]/30 flex flex-col justify-between">
                  <div className="flex items-center justify-between text-[#FF2EB8] text-xs font-display font-bold uppercase tracking-wider mb-2">
                    <span>UK FT Worker Percentile</span>
                    <Sparkles className="w-4 h-4 text-[#FF2EB8]" />
                  </div>
                  <div>
                    <div className="text-3xl sm:text-4xl font-display font-black text-slate-900 tabular-nums">
                      {percentileLabel}
                    </div>
                    <p className="text-xs text-slate-500 mt-1 font-medium">
                      Outperforming ~{percentileRank}% of full-time working 23yo adults in the UK
                    </p>
                  </div>
                </div>

                {/* Card 2: Monthly Comparison Surplus */}
                <div className="bg-emerald-50/60 rounded-2xl p-5 border border-emerald-200/80 flex flex-col justify-between">
                  <div className="flex items-center justify-between text-[#166534] text-xs font-display font-bold uppercase tracking-wider mb-2">
                    <span>vs {selectedBenchmark.label}</span>
                    <TrendingUp className="w-4 h-4 text-[#22C55E]" />
                  </div>
                  <div>
                    <div className="text-3xl sm:text-4xl font-display font-black text-[#166534] tabular-nums">
                      {diffMonthly >= 0 ? '+' : ''}{formatCurrency(diffMonthly, baseCurrency)}
                    </div>
                    <p className="text-xs text-[#166534]/80 mt-1 font-semibold">
                      {percentDiff >= 0 ? `${percentDiff.toFixed(0)}% ahead of` : `${Math.abs(percentDiff).toFixed(0)}% below`} benchmark ({formatCurrency(selectedBenchmark.monthlyNet, baseCurrency)}/mo net)
                    </p>
                  </div>
                </div>

                {/* Card 3: Annualized Pacing */}
                <div className="bg-sky-50/60 rounded-2xl p-5 border border-sky-200/80 flex flex-col justify-between">
                  <div className="flex items-center justify-between text-sky-800 text-xs font-display font-bold uppercase tracking-wider mb-2">
                    <span>Annualized Pacing</span>
                    <BarChart3 className="w-4 h-4 text-[#0284C7]" />
                  </div>
                  <div>
                    <div className="text-3xl sm:text-4xl font-display font-black text-slate-900 tabular-nums">
                      {formatCurrency(annualizedUser, baseCurrency)}<span className="text-sm font-normal text-slate-500">/yr</span>
                    </div>
                    <p className="text-xs text-sky-900/80 mt-1 font-semibold">
                      vs {formatCurrency(selectedBenchmark.annualGross, baseCurrency)} full-time average peer gross
                    </p>
                  </div>
                </div>
              </div>

              {/* Visual Progress Scale */}
              <div className="bg-slate-50 rounded-2xl p-5 border border-slate-200/70 space-y-3">
                <div className="flex justify-between items-center text-xs font-display font-bold text-slate-700">
                  <span>Full-Time Youth Income Spectrum (Monthly Net, Excl. Students)</span>
                  <span className="text-[#FF2EB8]">★ You: {formatCurrency(grandTotalWithReimbursements, baseCurrency)}/mo</span>
                </div>
                {/* Progress bar line */}
                <div className="relative w-full bg-slate-200 rounded-full h-4 overflow-hidden flex items-center">
                  <div
                    className="h-full bg-gradient-to-r from-[#FF7AD1] to-[#FF2EB8] transition-all duration-500 rounded-full"
                    style={{ width: `${Math.min(100, Math.max(10, (grandTotalWithReimbursements / 3600) * 100))}%` }}
                  />
                </div>
                {/* Milestone ticks below scale */}
                <div className="grid grid-cols-4 gap-2 pt-1 text-[11px] font-semibold text-slate-500 text-center">
                  <div className="border-r border-slate-200 pr-1">
                    <p className="text-slate-400 font-normal text-[10px]">Manchester 23yo FT</p>
                    <p className="font-bold text-slate-700">£1,950/mo</p>
                  </div>
                  <div className="border-r border-slate-200 pr-1">
                    <p className="text-slate-400 font-normal text-[10px]">UK 22-29 FT Median</p>
                    <p className="font-bold text-slate-700">£2,100/mo</p>
                  </div>
                  <div className="border-r border-slate-200 pr-1">
                    <p className="text-slate-400 font-normal text-[10px]">Australia 23yo FT</p>
                    <p className="font-bold text-slate-700">£2,400/mo <span className="text-[9px] font-normal text-slate-400">($72k AUD)</span></p>
                  </div>
                  <div>
                    <p className="text-slate-400 font-normal text-[10px]">UK Top 10% FT</p>
                    <p className="font-bold text-[#FF2EB8]">£2,850/mo</p>
                  </div>
                </div>
              </div>

              {/* Personalized Motivational Insight */}
              <div className="bg-[#FFF5FA] border border-[#FF7AD1]/40 rounded-2xl p-4 flex items-center justify-between text-xs text-slate-700 font-medium">
                <div className="flex items-center gap-2.5">
                  <span className="text-xl">🦘</span>
                  <p>
                    <strong className="font-bold text-[#FF2EB8]">Income Position Summary:</strong> As a 23yo working full-time, your income is <strong className="text-slate-900">{percentDiff >= 0 ? `+${percentDiff.toFixed(0)}% above average` : `${Math.abs(percentDiff).toFixed(0)}% below average`}</strong> compared to the {selectedBenchmark.label} peer benchmark ({formatCurrency(selectedBenchmark.monthlyNet, baseCurrency)}/mo net), placing your financial position at <strong className="text-slate-900">{percentileLabel}</strong>.
                  </p>
                </div>
              </div>
            </div>

            {/* Expected Monthly Income Widget (Landed Income + Certain VA Payments) */}
            <div className="bg-white rounded-[2rem] p-6 sm:p-7 border-2 border-sky-200/90 shadow-sm space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-sky-50 border border-sky-200 flex items-center justify-center text-sky-600 shrink-0">
                    <Clock className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-display font-black text-lg sm:text-xl text-slate-900">
                        Expected Monthly Income · {monthLabel}
                      </h3>
                      <Badge variant="outline" className="bg-amber-50 border-amber-200 text-amber-800 font-display font-bold px-2.5 py-0.5 rounded-full text-[10px]">
                        Preview Only · Not counted until in account
                      </Badge>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Your actual landed income so far plus remaining weekly {vaProjection.vaBucketLabel} payments for {monthLabel}.
                    </p>
                  </div>
                </div>

                <div className="text-left sm:text-right shrink-0">
                  <span className="text-[10px] font-display font-bold uppercase tracking-wider text-slate-400 block">
                    Expected Full Month
                  </span>
                  <span className="text-2xl sm:text-3xl font-display font-black text-slate-900 tabular-nums">
                    {formatCurrency(vaProjection.expectedMonthlyTotal, baseCurrency)}
                  </span>
                </div>
              </div>

              {/* 3 Breakdown Tiles */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                {/* 1. Landed in Account So Far */}
                <div className="rounded-2xl bg-emerald-50/60 border border-emerald-200/80 p-4 flex flex-col justify-between">
                  <div className="flex items-center justify-between text-emerald-800 text-[11px] font-display font-bold uppercase tracking-wider mb-1">
                    <span>In Account So Far</span>
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  </div>
                  <p className="text-2xl font-display font-black text-slate-900 tabular-nums">
                    {formatCurrency(grandTotalWithReimbursements, baseCurrency)}
                  </p>
                  <p className="text-[11px] text-emerald-800/80 font-medium mt-1">
                    Incl. {formatCurrency(vaProjection.vaLandedTotal, baseCurrency)} VA landed ({vaProjection.vaLandedCount}/{vaProjection.totalExpectedWeeks} Thursdays)
                  </p>
                </div>

                {/* 2. Remaining Certain VA Payments */}
                <div className="rounded-2xl bg-sky-50/70 border border-sky-200/80 p-4 flex flex-col justify-between">
                  <div className="flex items-center justify-between text-sky-800 text-[11px] font-display font-bold uppercase tracking-wider mb-1">
                    <span>Remaining VA (Certain)</span>
                    <Clock className="w-4 h-4 text-sky-600" />
                  </div>
                  <p className="text-2xl font-display font-black text-sky-700 tabular-nums">
                    +{formatCurrency(vaProjection.remainingVaAmount, baseCurrency)}
                  </p>
                  <p className="text-[11px] text-sky-800/80 font-medium mt-1">
                    {vaProjection.remainingWeeks > 0
                      ? `${vaProjection.remainingWeeks} Thursday payment${vaProjection.remainingWeeks === 1 ? '' : 's'} left (~${formatCurrency(vaProjection.typicalVaWeekly, baseCurrency)}/wk)`
                      : 'All expected Thursday VA payments have landed ✓'}
                  </p>
                </div>

                {/* 3. Full Month Expected Total */}
                <div className="rounded-2xl bg-[#FFF5FA] border border-[#FF7AD1]/40 p-4 flex flex-col justify-between">
                  <div className="flex items-center justify-between text-[#FF2EB8] text-[11px] font-display font-bold uppercase tracking-wider mb-1">
                    <span>Expected Month Total</span>
                    <Sparkles className="w-4 h-4 text-[#FF2EB8]" />
                  </div>
                  <p className="text-2xl font-display font-black text-slate-900 tabular-nums">
                    {formatCurrency(vaProjection.expectedMonthlyTotal, baseCurrency)}
                  </p>
                  <p className="text-[11px] text-slate-500 font-medium mt-1">
                    Total VA for month: {formatCurrency(vaProjection.fullMonthVaExpected, baseCurrency)} ({vaProjection.totalExpectedWeeks} Thursdays)
                  </p>
                </div>
              </div>

              {/* Visual Progress Bar: Landed vs Upcoming VA */}
              <div className="space-y-1.5">
                <div className="h-3 w-full rounded-full bg-slate-100 overflow-hidden flex">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{
                      width: `${
                        vaProjection.expectedMonthlyTotal > 0
                          ? (grandTotalWithReimbursements / vaProjection.expectedMonthlyTotal) * 100
                          : 100
                      }%`,
                    }}
                    title={`Landed in Account: ${formatCurrency(grandTotalWithReimbursements, baseCurrency)}`}
                  />
                  {vaProjection.remainingVaAmount > 0 && (
                    <div
                      className="h-full bg-sky-400 transition-all"
                      style={{
                        width: `${
                          vaProjection.expectedMonthlyTotal > 0
                            ? (vaProjection.remainingVaAmount / vaProjection.expectedMonthlyTotal) * 100
                            : 0
                        }%`,
                      }}
                      title={`Remaining Certain VA Payments: +${formatCurrency(vaProjection.remainingVaAmount, baseCurrency)}`}
                    />
                  )}
                </div>
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                    Counted Now (In Account): {formatCurrency(grandTotalWithReimbursements, baseCurrency)}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-sky-400" />
                    Upcoming VA (Counted once deposited): +{formatCurrency(vaProjection.remainingVaAmount, baseCurrency)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* --- VIEW TAB 2: WORK TRAVEL REIMBURSEMENTS --- */}
        {activeTab === 'reimbursements' && (
          <div className="space-y-6">
            {/* Reimbursable Bento Hero */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Card 1: Pending Claims */}
              <div
                className="bg-white rounded-[2rem] p-7 border-2 border-[#0284C7] relative overflow-hidden flex flex-col justify-between min-h-[180px]"
                style={{ boxShadow: '6px 6px 0px 0px #0284C7' }}
              >
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[#0284C7] font-display font-bold uppercase tracking-widest text-xs">
                      Pending Payback
                    </span>
                    <Clock className="w-5 h-5 text-[#0284C7]" />
                  </div>
                  <h2 className="text-3xl sm:text-4xl font-display font-black text-slate-900 tabular-nums leading-none">
                    {formatCurrency(totalPendingAmount, baseCurrency)}
                  </h2>
                  <p className="text-xs font-medium text-slate-500 mt-2">
                    {pendingReimbursements.length} out-of-pocket claim{pendingReimbursements.length === 1 ? '' : 's'} owed by work
                  </p>
                </div>
                <div className="mt-4 pt-3 border-t border-sky-100 flex items-center justify-between text-xs text-sky-800 font-semibold">
                  <span>Pass-through receivable</span>
                  <span className="bg-sky-100 px-2 py-0.5 rounded-full text-[10px]">Excluded from spend</span>
                </div>
              </div>

              {/* Card 2: Cleared & Settled YTD */}
              <div className="bg-white rounded-[2rem] p-7 border-2 border-[#22C55E] flex flex-col justify-between min-h-[180px]">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[#166534] font-display font-bold uppercase tracking-widest text-xs">
                      Reimbursed YTD
                    </span>
                    <CheckCircle2 className="w-5 h-5 text-[#22C55E]" />
                  </div>
                  <h2 className="text-3xl sm:text-4xl font-display font-black text-slate-900 tabular-nums leading-none">
                    {formatCurrency(totalClearedAmount, baseCurrency)}
                  </h2>
                  <p className="text-xs font-medium text-slate-500 mt-2">
                    {clearedReimbursements.length} claim{clearedReimbursements.length === 1 ? '' : 's'} paid back &amp; settled
                  </p>
                </div>
                <div className="mt-4 pt-3 border-t border-emerald-100 flex items-center justify-between text-xs text-emerald-800 font-semibold">
                  <span>Employer Payback Deposits</span>
                  <span className="bg-emerald-100 px-2 py-0.5 rounded-full text-[10px]">Zero tax/income inflation</span>
                </div>
              </div>

              {/* Card 3: Claim Actions & Exporter */}
              <div className="bg-[#E0F2FE] rounded-[2rem] p-7 border-2 border-[#38BDF8] flex flex-col justify-between min-h-[180px]">
                <div>
                  <h3 className="font-display font-bold text-slate-900 text-lg">Expense Report Exporter</h3>
                  <p className="text-xs text-sky-800 mt-1">Export itemized out-of-pocket claims to file with company finance or HR.</p>
                </div>
                <div className="flex flex-col gap-2 mt-4">
                  <Button
                    onClick={exportClaimsCSV}
                    size="sm"
                    className="w-full bg-[#0284C7] hover:bg-[#075985] text-white font-display font-bold text-xs rounded-xl shadow-sm flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-4 h-4" /> Download Claims CSV
                  </Button>
                  <Button
                    onClick={copyClaimsSummary}
                    variant="outline"
                    size="sm"
                    className="w-full border-sky-300 bg-white text-sky-900 hover:bg-sky-50 font-display font-bold text-xs rounded-xl flex items-center justify-center gap-1.5"
                  >
                    <FileText className="w-4 h-4" /> Copy Claim Summary Text
                  </Button>
                </div>
              </div>
            </div>

            {/* Claims Table Container */}
            <div className="bg-white rounded-[2rem] p-6 border-2 border-slate-200 shadow-sm space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h3 className="font-display font-bold text-slate-900 text-xl">Work Expense Claims</h3>
                  <p className="text-xs text-slate-500">Toggle claims, match incoming payback deposits, or unflag expenses.</p>
                </div>

                <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
                  {(['all', 'pending', 'reimbursed'] as const).map(f => (
                    <button
                      key={f}
                      onClick={() => setReimbursementFilter(f)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-display font-bold capitalize transition-all ${
                        reimbursementFilter === f
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-500 hover:text-slate-900'
                      }`}
                    >
                      {f === 'all' ? `All (${allReimbursements.length})` : f === 'pending' ? `Pending (${pendingReimbursements.length})` : `Cleared (${clearedReimbursements.length})`}
                    </button>
                  ))}
                </div>
              </div>

              {displayedReimbursements.length === 0 ? (
                <div className="py-12 text-center text-slate-500 space-y-3">
                  <Briefcase className="w-10 h-10 mx-auto text-slate-300" />
                  <p className="font-display font-semibold text-base text-slate-700">No work reimbursement claims found</p>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    To mark an expense as a work reimbursement, go to the <span className="font-bold text-[#FF2EB8]">Transactions</span> page and tap the briefcase button <Briefcase className="w-3.5 h-3.5 inline mx-1 text-sky-600" /> on any work travel or transport expense.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {displayedReimbursements.map(tx => {
                    const cat = categories.find(c => c.id === tx.category_id);
                    const isSettled = tx.reimbursement_status === 'reimbursed';
                    const payoutTx = tx.reimbursement_payout_id ? transactions.find(t => t.id === tx.reimbursement_payout_id) : null;

                    return (
                      <div
                        key={tx.id}
                        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl border transition-all ${
                          isSettled
                            ? 'bg-slate-50/70 border-slate-200 opacity-80'
                            : 'bg-sky-50/30 border-sky-200/80 hover:border-sky-300'
                        }`}
                      >
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                            isSettled ? 'bg-emerald-100 text-emerald-700' : 'bg-sky-100 text-sky-700'
                          }`}>
                            <Briefcase className="w-5 h-5" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="font-display font-bold text-slate-900 text-sm truncate">{tx.description}</p>
                              <Badge variant="outline" className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                isSettled
                                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                                  : 'border-sky-300 bg-sky-50 text-sky-700'
                              }`}>
                                {isSettled ? '✓ Reimbursed' : '⏳ Claim Pending'}
                              </Badge>
                            </div>
                            <p className="text-xs text-slate-500 mt-0.5">
                              {formatUkDate(tx.posted_at, 'dd MMM yyyy')}
                              {tx.merchant && ` · ${tx.merchant}`}
                              {cat && ` · ${cat.name}`}
                            </p>
                            {payoutTx && (
                              <p className="text-[11px] text-emerald-700 font-medium mt-1 flex items-center gap-1">
                                <ArrowRightLeft className="w-3 h-3" /> Matched Payout Deposit: +{formatCurrency(baseAmt(payoutTx), baseCurrency)} ({formatUkDate(payoutTx.posted_at, 'd MMM')})
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pt-2 sm:pt-0 border-t sm:border-0 border-slate-100">
                          <span className="font-display font-black text-slate-900 text-lg tabular-nums">
                            {formatCurrency(Math.abs(baseAmt(tx)), baseCurrency)}
                          </span>

                          <div className="flex items-center gap-1.5">
                            {/* Toggle Reimbursed Status */}
                            <Button
                              onClick={() => handleToggleReimbursementStatus(tx.id, tx.reimbursement_status)}
                              size="sm"
                              variant={isSettled ? 'outline' : 'default'}
                              className={`h-8 text-xs font-display font-bold rounded-xl ${
                                isSettled
                                  ? 'border-slate-300 text-slate-700 hover:bg-slate-100'
                                  : 'bg-[#0284C7] hover:bg-[#075985] text-white shadow-sm'
                              }`}
                            >
                              {isSettled ? 'Reopen Claim' : 'Mark Reimbursed'}
                            </Button>

                            {/* Match Payout Deposit Popover */}
                            {!isSettled && (
                              <Popover open={matchingTxId === tx.id} onOpenChange={o => setMatchingTxId(o ? tx.id : null)}>
                                <PopoverTrigger asChild>
                                  <Button size="sm" variant="outline" className="h-8 text-xs font-display font-bold rounded-xl border-sky-300 text-sky-800 hover:bg-sky-50">
                                    <ArrowRightLeft className="w-3.5 h-3.5 mr-1" /> Match Deposit
                                  </Button>
                                </PopoverTrigger>
                                <PopoverContent align="end" className="w-72 p-3 rounded-2xl border-2 border-sky-200 shadow-lg">
                                  <p className="text-xs font-display font-bold text-slate-900 mb-1">Match Employer Payback Deposit</p>
                                  <p className="text-[11px] text-slate-500 mb-2">Select the incoming bank deposit that settled this £{Math.abs(baseAmt(tx)).toFixed(2)} claim:</p>
                                  <div className="space-y-1 max-h-56 overflow-y-auto">
                                    {positiveDeposits.slice(0, 10).map(dep => (
                                      <button
                                        key={dep.id}
                                        onClick={() => handleMatchPayoutDeposit(tx.id, dep.id)}
                                        className="w-full text-left p-2 rounded-xl hover:bg-sky-50 border border-slate-100 hover:border-sky-200 transition-colors flex items-center justify-between text-xs"
                                      >
                                        <div className="min-w-0 flex-1 pr-2">
                                          <p className="font-semibold text-slate-800 truncate">{dep.merchant || dep.description}</p>
                                          <p className="text-[10px] text-slate-400">{formatUkDate(dep.posted_at, 'dd MMM yyyy')}</p>
                                        </div>
                                        <span className="font-display font-bold text-emerald-600 shrink-0">
                                          +{formatCurrency(baseAmt(dep), baseCurrency)}
                                        </span>
                                      </button>
                                    ))}
                                    {positiveDeposits.length === 0 && (
                                      <p className="text-xs text-slate-400 py-2 text-center">No incoming bank deposits found.</p>
                                    )}
                                  </div>
                                </PopoverContent>
                              </Popover>
                            )}

                            {/* Unflag / remove claim */}
                            <Button
                              onClick={() => handleUnflagReimbursement(tx.id)}
                              size="sm"
                              variant="ghost"
                              className="h-8 w-8 p-0 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                              title="Unflag as work reimbursement"
                            >
                              <X className="w-4 h-4" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {incomeCats.length === 0 && activeTab === 'income' && (
          <div className="bg-white/70 rounded-2xl p-5 border-2 border-dashed border-[#FF7AD1]/50 text-center">
            <p className="text-sm text-slate-600">
              No income sources yet. Add them in <span className="font-bold text-[#FF2EB8]">Accounts &amp; Settings → Settings → Income Sources</span>.
            </p>
          </div>
        )}
      </div>

      <PaybackLinkDialog
        open={paybackDialogOpen}
        onOpenChange={setPaybackDialogOpen}
        sourceTransaction={sourceTxForPayback}
        allTransactions={transactions}
        baseCurrency={baseCurrency}
        onLinkPayback={handleLinkPayback}
        onUnlinkPayback={handleUnlinkPayback}
        onToggleStandalonePayback={handleToggleStandalonePayback}
      />
    </div>
  );
}
