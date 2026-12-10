import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar as CalendarIcon, Plus, Receipt } from 'lucide-react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { useFinanceData, type FinanceCategory } from '@/hooks/useFinanceData';
import { formatCurrency } from '@/lib/financeUtils';
import { toast } from 'sonner';

const TRIP_CURRENCIES = [
  { code: 'GBP', label: 'GBP (£)' },
  { code: 'EUR', label: 'EUR (€)' },
  { code: 'AUD', label: 'AUD ($)' },
  { code: 'USD', label: 'USD ($)' },
  { code: 'CHF', label: 'CHF' },
  { code: 'CZK', label: 'CZK' },
  { code: 'PLN', label: 'PLN' },
  { code: 'SEK', label: 'SEK' },
  { code: 'NOK', label: 'NOK' },
  { code: 'DKK', label: 'DKK' },
  { code: 'JPY', label: 'JPY (¥)' },
  { code: 'THB', label: 'THB (฿)' },
  { code: 'CAD', label: 'CAD ($)' },
  { code: 'NZD', label: 'NZD ($)' },
];

interface LogTripExpenseDialogProps {
  tripId: string;
  tripName: string;
  categories: FinanceCategory[];
  trigger?: React.ReactNode;
}

export function LogTripExpenseDialog({ tripId, tripName, categories, trigger }: LogTripExpenseDialogProps) {
  const { getOrCreateExternalAccount, addManualTransaction, convertToBase, settings } = useFinanceData();
  const baseCurrency = (settings?.base_currency || 'GBP').toUpperCase();

  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<string>(baseCurrency);
  const [description, setDescription] = useState('');
  const [date, setDate] = useState<Date>(new Date());
  const [categoryId, setCategoryId] = useState<string>('__none__');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setCurrency(baseCurrency);
    }
  }, [open, baseCurrency]);

  const reset = () => {
    setAmount('');
    setCurrency(baseCurrency);
    setDescription('');
    setDate(new Date());
    setCategoryId('__none__');
  };

  const parsedValue = parseFloat(amount);
  const hasValidAmount = Number.isFinite(parsedValue) && parsedValue > 0;
  const convertedBase = hasValidAmount ? convertToBase(parsedValue, currency) : 0;

  const handleSave = async () => {
    if (!hasValidAmount) { toast.error('Enter an amount'); return; }
    setSaving(true);
    try {
      const accountId = await getOrCreateExternalAccount();
      if (!accountId) return;
      const created = await addManualTransaction({
        account_id: accountId,
        amount: -Math.abs(parsedValue), // expense = negative
        currency,
        description: description.trim() || `Trip expense — ${tripName}`,
        // Noon UTC avoids local-midnight shifting back 1 day in BST / positive UTC offsets
        posted_at: `${format(date, 'yyyy-MM-dd')}T12:00:00.000Z`,
        trip_id: tripId,
        is_travel_spend: true,
        is_fixed: false,
        category_id: categoryId === '__none__' ? null : categoryId,
        raw: {
          source: 'manual_external',
          logged_via: 'trip_expense_dialog',
          ...(currency !== baseCurrency ? { foreign_currency: currency, foreign_amount: Math.abs(parsedValue) } : {}),
        },
      } as any);
      if (!created) return;
      toast.success(
        currency !== baseCurrency
          ? `Logged ${formatCurrency(parsedValue, currency)} (${formatCurrency(convertedBase, baseCurrency)}) to ${tripName}`
          : `Logged ${formatCurrency(parsedValue, baseCurrency)} to ${tripName}`,
      );
      reset();
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const variableCats = categories.filter(c => c.type !== 'income' && c.type !== 'transfer' && c.type !== 'savings' && !c.is_archived);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button size="sm" variant="outline" className="gap-1.5">
            <Plus className="w-3.5 h-3.5" /> Log trip expense
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Receipt className="w-5 h-5" /> Log trip expense
          </DialogTitle>
          <DialogDescription>
            For cash or split expenses paid outside your tracked bank accounts. Deducts from your trip pool (and only taps weekly backup if your pool runs out), without changing bank balances.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div className="grid grid-cols-3 gap-2.5">
            <div className="col-span-2 space-y-2">
              <Label htmlFor="amt">Amount</Label>
              <Input
                id="amt"
                type="number"
                inputMode="decimal"
                step="0.01"
                placeholder="0.00"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                autoFocus
              />
            </div>
            <div className="space-y-2">
              <Label>Currency</Label>
              <Select value={currency} onValueChange={setCurrency}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TRIP_CURRENCIES.map(c => (
                    <SelectItem key={c.code} value={c.code}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {hasValidAmount && currency !== baseCurrency && (
            <p className="text-xs text-sky-700 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/30 border border-sky-200/80 rounded-lg px-2.5 py-1.5 tabular-nums font-medium">
              ≈ {formatCurrency(convertedBase, baseCurrency)} in {baseCurrency} (converted automatically)
            </p>
          )}

          <div className="space-y-2">
            <Label htmlFor="desc">What was it for?</Label>
            <Input
              id="desc"
              placeholder={`e.g. Cash dinner or split taxi`}
              value={description}
              onChange={e => setDescription(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>Date</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className={cn('justify-start text-left font-normal w-full', !date && 'text-muted-foreground')}>
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {date ? format(date, 'LLL d, y') : 'Pick a date'}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar mode="single" selected={date} onSelect={(d) => d && setDate(d)} initialFocus className="p-3 pointer-events-auto" />
                </PopoverContent>
              </Popover>
            </div>
            <div className="space-y-2">
              <Label>Category</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Uncategorised</SelectItem>
                  {variableCats.map(c => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <Button onClick={handleSave} className="w-full" disabled={saving || !hasValidAmount}>
            {saving ? 'Saving…' : 'Log expense'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
