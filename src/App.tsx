import { lazy, Suspense } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AuthProvider } from "./contexts/AuthContext";
import ProtectedRoute from "./components/ProtectedRoute";
import Layout from "./components/Layout";
import Home from "./pages/Home";
import Auth from "./pages/Auth";
import { AppDataProvider } from "./contexts/AppDataContext";
import { FinanceProvider } from "./contexts/FinanceContext";
import ErrorBoundary from "./components/ErrorBoundary";

// Lazy-load secondary pages so Home's initial bundle stays small and fast
const Projects = lazy(() => import("./pages/Projects"));
const ProjectDetail = lazy(() => import("./pages/ProjectDetail"));
const DataMigration = lazy(() => import("./pages/DataMigration"));
const Settings = lazy(() => import("./pages/Settings"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const CoverLetters = lazy(() => import("./pages/CoverLetters"));
const NotFound = lazy(() => import("./pages/NotFound"));
const FinanceSalarySnapshot = lazy(() => import("./pages/FinanceSalarySnapshot"));
const FinanceBudget = lazy(() => import("./pages/FinanceBudget"));
const FinancePoolsPage = lazy(() => import("./pages/FinancePools"));
const FinanceTransactionsPage = lazy(() => import("./pages/FinanceTransactions"));
const FinanceTransfersPage = lazy(() => import("./pages/FinanceTransfers"));
const FinanceAccountsPage = lazy(() => import("./pages/FinanceAccounts"));
const FinanceMonthlyPage = lazy(() => import("./pages/FinanceMonthly"));
const FinanceYearlyPage = lazy(() => import("./pages/FinanceYearly"));
const FinanceTravelPage = lazy(() => import("./pages/FinanceTravel"));
const TravelOverview = lazy(() => import("./pages/TravelOverview"));
const FinanceIncomePage = lazy(() => import("./pages/FinanceIncome"));
const FinanceBalanceSheetPage = lazy(() => import("./pages/FinanceBalanceSheet"));
const Meals = lazy(() => import("./pages/Meals"));

const queryClient = new QueryClient();

function PageFallback() {
  return (
    <div className="max-w-5xl mx-auto py-8 px-4 space-y-4 animate-pulse">
      <div className="h-7 w-44 rounded-xl bg-slate-200/70" />
      <div className="h-32 rounded-2xl bg-slate-200/60" />
      <div className="grid grid-cols-2 gap-4">
        <div className="h-28 rounded-2xl bg-slate-200/60" />
        <div className="h-28 rounded-2xl bg-slate-200/60" />
      </div>
    </div>
  );
}

function RedirectWithSearch({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <ErrorBoundary>
      <AuthProvider>
        <AppDataProvider>
          <FinanceProvider>
            <TooltipProvider>
              <Toaster />
              <Sonner position="top-center" />
              <BrowserRouter>
                <Suspense fallback={<PageFallback />}>
                  <Routes>
                    <Route path="/auth" element={<Auth />} />
                    <Route path="/reset-password" element={<ResetPassword />} />
                    <Route element={<ProtectedRoute><Layout /></ProtectedRoute>}>
                      <Route path="/" element={<Home />} />
                      <Route path="/tasks" element={<Navigate to="/" replace />} />
                      <Route path="/projects" element={<Projects />} />
                      <Route path="/projects/:slug" element={<ProjectDetail />} />
                      <Route path="/costs" element={<Navigate to="/" replace />} />
                      <Route path="/finance" element={<Navigate to="/finance/budget" replace />} />
                      <Route path="/finance/budget" element={<FinanceBudget />} />
                      <Route path="/finance/monthly" element={<FinanceMonthlyPage />} />
                      <Route path="/finance/yearly" element={<FinanceYearlyPage />} />
                      <Route path="/finance/income" element={<FinanceIncomePage />} />
                      <Route path="/finance/balance-sheet" element={<FinanceBalanceSheetPage />} />
                      <Route path="/finance/travel" element={<RedirectWithSearch to="/travel/trips" />} />
                      <Route path="/travel" element={<TravelOverview />} />
                      <Route path="/travel/trips" element={<FinanceTravelPage />} />
                      <Route path="/finance/cost-of-living" element={<FinanceAccountsPage defaultTab="cost-of-living" />} />
                      <Route path="/finance/dashboards" element={<FinanceSalarySnapshot />} />
                      <Route path="/finance/pools" element={<FinancePoolsPage />} />
                      <Route path="/finance/can-i-buy" element={<Navigate to="/finance/pools?tab=can-i-buy" replace />} />
                      <Route path="/finance/can-i-afford" element={<Navigate to="/finance/pools?tab=can-i-buy" replace />} />
                      <Route path="/finance/transactions" element={<FinanceTransactionsPage />} />
                      <Route path="/finance/transfers" element={<FinanceTransfersPage />} />
                      <Route path="/finance/accounts" element={<FinanceAccountsPage defaultTab="accounts" />} />
                      <Route path="/finance/goals" element={<Navigate to="/finance/budget" replace />} />
                      <Route path="/finance/settings" element={<FinanceAccountsPage defaultTab="settings" />} />
                      <Route path="/finance/history" element={<FinanceAccountsPage defaultTab="history" />} />
                      <Route path="/afford" element={<Navigate to="/finance/pools?tab=can-i-buy" replace />} />
                      <Route path="/can-i-buy" element={<Navigate to="/finance/pools?tab=can-i-buy" replace />} />
                      <Route path="/can-i-buy-this" element={<Navigate to="/finance/pools?tab=can-i-buy" replace />} />

                      <Route path="/brain-dump" element={<Navigate to="/" replace />} />
                      <Route path="/meals" element={<Meals />} />
                      <Route path="/cover-letters" element={<CoverLetters />} />
                      <Route path="/migrate" element={<DataMigration />} />
                      <Route path="/settings" element={<Settings />} />
                    </Route>
                    <Route path="*" element={<NotFound />} />
                  </Routes>
                </Suspense>
              </BrowserRouter>
            </TooltipProvider>
          </FinanceProvider>
        </AppDataProvider>
      </AuthProvider>
    </ErrorBoundary>
  </QueryClientProvider>
);

export default App;
